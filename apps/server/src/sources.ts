import { createHash } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Dataset, SourceConfig, SourceHealth, SourceState, SourceStatus } from '@solari/core';
import type { Bus } from './bus.ts';
import { expireItems } from './providers/custom.ts';
import type { Host, Provider, ProviderContext, WebhookRequest } from './providers/provider.ts';
import { WebhookError } from './providers/provider.ts';
import { resolveSecrets } from './secrets.ts';
import { type Logger, writeAtomic } from './store.ts';

const MOCK_REFRESH_SEC = 5;
const POLL_TIMEOUT_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;

/** Quick first retries, because most outages are short, then slower. Spread so sources do not retry in step. */
export function backoffMs(failures: number, refreshMs: number, random = Math.random()): number {
  const base = Math.min(2000 * 2 ** Math.min(failures - 1, 12), MAX_BACKOFF_MS, Math.max(refreshMs, 5000));
  return Math.round(base * (0.8 + random * 0.4));
}

interface Saved {
  key: string;
  updatedAt: number;
  data: Dataset;
}

export interface SourceDeps {
  bus: Bus;
  log: Logger;
  host: Host;
  providers: ReadonlyMap<string, Provider>;
  cacheDir: string;
  secretsDir: string;
  now?: () => number;
}

/** Providers that never contact anything have nothing to simulate, and simply run. */
const isSimulated = (provider: Provider, config: SourceConfig): boolean =>
  config.mock && provider.mock !== undefined;

/** Settings with secrets filled in. A simulated source does not need them, so it may lack them. */
function readSettings(provider: Provider, config: SourceConfig, secretsDir: string): unknown {
  const raw = isSimulated(provider, config) ? config.config : resolveSecrets(config.config, secretsDir);
  const parsed = provider.config.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; '));
}

/** Keeps one source supplied with data, and knows how much to trust what it has. */
class RunningSource {
  readonly config: SourceConfig;
  readonly provider: Provider;
  private deps: SourceDeps;
  private data: Dataset | undefined;
  private updatedAt: number | undefined;
  /** Until when the data is known to have been current. Moves on by itself while a stream is connected. */
  private confirmedAt: number | undefined;
  private online = false;
  private failures = 0;
  private error: string | undefined;
  private nextAttemptAt: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private abort = new AbortController();
  private mock: boolean;
  private busy = false;
  private again = false;
  private lastHealth: SourceHealth = 'starting';
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private cacheKey: string;

  constructor(config: SourceConfig, provider: Provider, deps: SourceDeps) {
    this.config = config;
    this.provider = provider;
    this.deps = deps;
    this.mock = isSimulated(provider, config);
    // Data fetched with other settings is not this source's data.
    this.cacheKey = createHash('sha256')
      .update(JSON.stringify([config.type, config.mock, config.config]))
      .digest('hex');
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get refreshMs(): number {
    const own = this.config.refreshSec ?? (this.mock ? MOCK_REFRESH_SEC : this.provider.defaults?.refreshSec);
    return (own ?? 60) * 1000;
  }

  /** Sources that only receive webhooks are as fresh as the last call, however long ago that was. */
  private get passive(): boolean {
    return !this.mock && !this.provider.poll && !this.provider.stream;
  }

  private get staleMs(): number {
    if (this.config.staleAfterSec) return this.config.staleAfterSec * 1000;
    if (this.passive) return Number.POSITIVE_INFINITY;
    const fallback = this.provider.poll ? (this.refreshMs * 3) / 1000 + 30 : 120;
    return Math.max(this.provider.defaults?.staleAfterSec ?? 0, fallback) * 1000;
  }

  private get expireMs(): number {
    if (this.config.expireAfterSec) return this.config.expireAfterSec * 1000;
    if (this.passive) return Number.POSITIVE_INFINITY;
    return Math.max((this.provider.defaults?.expireAfterSec ?? 900) * 1000, this.staleMs * 3);
  }

  health(): SourceHealth {
    if (!this.config.enabled) return 'disabled';
    if (this.data === undefined || this.confirmedAt === undefined) {
      // Give a new source a moment before the boards say there is nothing.
      return this.failures > 0 ? 'expired' : 'starting';
    }
    if (this.online) return 'live';
    const age = this.now() - this.confirmedAt;
    if (age >= this.expireMs) return 'expired';
    return age >= this.staleMs ? 'stale' : 'live';
  }

  state(): SourceState {
    const ttl = this.config.type === 'webhook' ? Number(this.config.config.ttlSec ?? 0) : 0;
    const data =
      this.data && ttl > 0
        ? { ...this.data, items: expireItems(this.data.items, ttl, this.now()) }
        : this.data;
    return { health: this.health(), data, updatedAt: this.updatedAt, error: this.error };
  }

  status(): SourceStatus {
    const { id, name, type } = this.config;
    return {
      id,
      name,
      type,
      mock: this.mock,
      health: this.health(),
      updatedAt: this.updatedAt,
      nextAttemptAt: this.nextAttemptAt,
      failures: this.failures,
      error: this.error,
      itemCount: this.data?.items.length ?? 0,
    };
  }

  private context(): ProviderContext<any> {
    // Read secrets on every attempt, so a rotated file or a late mount is picked up without a restart.
    return {
      config: readSettings(this.provider, this.config, this.deps.secretsDir),
      signal: this.abort.signal,
      now: () => this.now(),
      log: this.deps.log,
      host: this.deps.host,
    };
  }

  async start(): Promise<void> {
    if (!this.config.enabled) return;
    await this.restore();
    if (this.abort.signal.aborted) return;
    if (this.passive && this.data === undefined) this.accept({ items: [] }, false);
    this.run();
  }

  private run(): void {
    if (this.abort.signal.aborted) return;
    this.nextAttemptAt = undefined;
    if (this.mock) void this.pollOnce();
    else if (this.provider.stream) void this.streamOnce();
    else if (this.provider.poll) void this.pollOnce();
  }

  private schedule(ms: number): void {
    if (this.abort.signal.aborted) return;
    clearTimeout(this.timer);
    this.nextAttemptAt = this.now() + ms;
    this.timer = setTimeout(() => this.run(), ms);
  }

  async pollOnce(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    clearTimeout(this.timer);
    try {
      const ctx = this.context();
      const deadline = AbortSignal.timeout(POLL_TIMEOUT_MS);
      const signal = AbortSignal.any([this.abort.signal, deadline]);
      const work = this.mock ? this.provider.mock?.(ctx) : this.provider.poll?.({ ...ctx, signal });
      if (!work) throw new Error(`${this.provider.name} cannot be fetched`);
      const data = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          deadline.addEventListener('abort', () => reject(new Error('Took too long')), { once: true });
        }),
      ]);
      if (this.abort.signal.aborted) return;
      this.succeed();
      this.accept(data);
      this.schedule(this.refreshMs);
    } catch (error) {
      this.fail(error);
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        void this.pollOnce();
      }
    }
  }

  private async streamOnce(): Promise<void> {
    // Late events from a connection that has already ended must not touch the state of the next one.
    let current = true;
    try {
      const ctx = this.context();
      await this.provider.stream!({
        ...ctx,
        emit: (data) => {
          if (current && !this.abort.signal.aborted) this.accept(data);
        },
        online: (up) => {
          if (!current || this.abort.signal.aborted) return;
          if (up) this.succeed();
          if (this.online || up) this.confirmedAt = this.now();
          this.online = up;
          this.announce();
        },
      });
      current = false;
      if (!this.abort.signal.aborted) this.fail(new Error('The connection ended'));
    } catch (error) {
      current = false;
      this.fail(error);
    }
  }

  private succeed(): void {
    if (this.failures > 0)
      this.deps.log.info({ source: this.config.id, failures: this.failures }, 'Source recovered');
    this.failures = 0;
    this.error = undefined;
  }

  private fail(error: unknown): void {
    if (this.abort.signal.aborted) return;
    if (this.online) this.confirmedAt = this.now();
    this.online = false;
    this.failures++;
    this.error = error instanceof Error ? error.message : String(error);
    // Once is news. Every retry of a long outage is noise.
    const level = this.failures === 1 ? 'warn' : 'debug';
    this.deps.log[level](
      { source: this.config.id, failures: this.failures, error: this.error },
      'Source failed',
    );
    this.schedule(backoffMs(this.failures, this.provider.stream ? MAX_BACKOFF_MS : this.refreshMs));
    this.announce(true);
  }

  /** Takes new data. Boards are only told if it differs from what they have. */
  private accept(data: Dataset, save = true): void {
    if (!data || !Array.isArray(data.items)) {
      this.fail(new Error('The provider returned something that is not a list of items'));
      return;
    }
    const changed = JSON.stringify(data) !== JSON.stringify(this.data);
    this.data = data;
    this.updatedAt = this.now();
    this.confirmedAt = this.updatedAt;
    this.announce(changed);
    if (changed && save && !this.mock) this.saveSoon();
  }

  private announce(changed = false): void {
    const health = this.health();
    if (!changed && health === this.lastHealth) return;
    this.lastHealth = health;
    this.deps.bus.emit('source', this.config.id);
  }

  /** Called every second. Notices data going stale while nothing else is happening. */
  tick(): void {
    this.announce();
  }

  webhook(request: WebhookRequest): void {
    if (!this.config.enabled || !this.provider.webhook)
      throw new WebhookError(404, 'This source does not take webhooks');
    let ctx: ProviderContext<any>;
    try {
      ctx = this.context();
    } catch {
      throw new WebhookError(503, 'This source is not configured correctly');
    }
    const result = this.provider.webhook(ctx, request, this.data);
    if (this.mock) return;
    if (result === 'refresh') void this.pollOnce();
    else {
      this.succeed();
      this.accept(result);
    }
  }

  refresh(): void {
    if (!this.config.enabled) return;
    if (this.mock || (this.provider.poll && !this.provider.stream)) void this.pollOnce();
    else if (this.provider.stream && !this.online) {
      clearTimeout(this.timer);
      // Only when waiting to retry. A connection attempt in progress is left alone.
      if (this.nextAttemptAt !== undefined) this.run();
    }
  }

  private get cacheFile(): string {
    return join(this.deps.cacheDir, `${this.config.id}.json`);
  }

  private saveSoon(): void {
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = undefined;
      this.saving = this.save();
    }, 2000);
  }

  private async save(): Promise<void> {
    if (!this.data || this.updatedAt === undefined) return;
    const saved: Saved = { key: this.cacheKey, updatedAt: this.updatedAt, data: this.data };
    try {
      await writeAtomic(this.cacheFile, JSON.stringify(saved));
    } catch (error) {
      this.deps.log.warn(
        { source: this.config.id, error: (error as Error).message },
        'Could not save the last known data',
      );
    }
  }

  /** Boards come back after a restart with what they showed before, even if the service is down. */
  private async restore(): Promise<void> {
    if (this.mock) return;
    try {
      const saved = JSON.parse(await readFile(this.cacheFile, 'utf8')) as Saved;
      if (saved.key !== this.cacheKey || !Array.isArray(saved.data?.items)) return;
      this.data = saved.data;
      this.updatedAt = saved.updatedAt;
      this.confirmedAt = saved.updatedAt;
      this.announce(true);
    } catch {
      // Nothing saved yet.
    }
  }

  async stop(): Promise<void> {
    this.abort.abort();
    clearTimeout(this.timer);
    await this.saving;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      await this.save();
    }
  }
}

export class SourceManager {
  private running = new Map<string, RunningSource>();
  private deps: SourceDeps;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private changes = new Map<string, Promise<void>>();

  constructor(deps: SourceDeps) {
    this.deps = deps;
  }

  async start(configs: SourceConfig[]): Promise<void> {
    await mkdir(this.deps.cacheDir, { recursive: true, mode: 0o700 });
    await Promise.all(configs.map((c) => this.apply(c)));
    this.ticker = setInterval(() => {
      for (const source of this.running.values()) source.tick();
    }, 1000);
  }

  /** One change at a time per source, so two quick edits cannot leave two copies running. */
  private serial(id: string, work: () => Promise<void>): Promise<void> {
    const next = (this.changes.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.changes.set(id, next);
    return next.finally(() => {
      if (this.changes.get(id) === next) this.changes.delete(id);
    });
  }

  /** Starts a source, or restarts it with a new configuration. */
  apply(config: SourceConfig): Promise<void> {
    return this.serial(config.id, () => this.replace(config));
  }

  private async replace(config: SourceConfig): Promise<void> {
    await this.running.get(config.id)?.stop();
    const provider = this.deps.providers.get(config.type);
    if (!provider) {
      this.running.delete(config.id);
      this.deps.log.error({ source: config.id, type: config.type }, 'Unknown source type');
      return;
    }
    const source = new RunningSource(config, provider, this.deps);
    this.running.set(config.id, source);
    await source.start();
  }

  remove(id: string): Promise<void> {
    return this.serial(id, async () => {
      await this.running.get(id)?.stop();
      this.running.delete(id);
      await rm(join(this.deps.cacheDir, `${id}.json`), { force: true });
    });
  }

  states(): Map<string, SourceState> {
    return new Map([...this.running].map(([id, source]) => [id, source.state()]));
  }

  state(id: string): SourceState | undefined {
    return this.running.get(id)?.state();
  }

  statuses(): SourceStatus[] {
    return [...this.running.values()].map((s) => s.status());
  }

  status(id: string): SourceStatus | undefined {
    return this.running.get(id)?.status();
  }

  refresh(id: string): void {
    this.running.get(id)?.refresh();
  }

  webhook(id: string, request: WebhookRequest): void {
    const source = this.running.get(id);
    if (!source) throw new WebhookError(404, 'No such source');
    source.webhook(request);
  }

  /** Runs a configuration once without saving it, for the Test button. */
  async test(config: SourceConfig, timeoutMs = 15_000): Promise<Dataset> {
    const provider = this.deps.providers.get(config.type);
    if (!provider) throw new Error(`There is no source type "${config.type}"`);
    const settings = readSettings(provider, config, this.deps.secretsDir);
    const abort = new AbortController();
    const ctx: ProviderContext<any> = {
      config: settings,
      signal: abort.signal,
      now: () => Date.now(),
      log: this.deps.log,
      host: this.deps.host,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`No data within ${timeoutMs / 1000} s`)), timeoutMs);
    });
    try {
      if (isSimulated(provider, config)) return provider.mock!(ctx);
      if (provider.stream) {
        const first = new Promise<Dataset>((resolve, reject) => {
          provider.stream!({ ...ctx, emit: resolve, online: () => {} }).catch(reject);
        });
        return await Promise.race([first, deadline]);
      }
      if (provider.poll) return await Promise.race([Promise.resolve(provider.poll(ctx)), deadline]);
      return { items: [] };
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.ticker);
    await Promise.all([...this.running.values()].map((s) => s.stop()));
  }
}
