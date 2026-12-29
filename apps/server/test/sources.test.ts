import { type Dataset, type SourceConfig, SourceSchema } from '@solari/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Bus } from '../src/bus.ts';
import { defineProvider, type Provider, type StreamContext } from '../src/providers/provider.ts';
import { REDACTED, redact, resolveSecrets, unredact } from '../src/secrets.ts';
import { backoffMs, SourceManager } from '../src/sources.ts';
import { quiet, tempDir } from './helpers.ts';

let dir: Awaited<ReturnType<typeof tempDir>>;
let manager: SourceManager;
let bus: Bus;
let answer: () => Dataset | Promise<Dataset>;
let polls = 0;
let link: StreamContext<unknown> | undefined;
let endStream: (error?: Error) => void;

const providers = new Map<string, Provider>([
  [
    'poll',
    defineProvider({
      type: 'poll',
      name: 'Poll',
      description: '.',
      config: z.object({ x: z.number().default(0) }),
      fields: {},
      defaults: { refreshSec: 10, staleAfterSec: 60, expireAfterSec: 600 },
      poll: () => {
        polls++;
        return answer();
      },
    }),
  ],
  [
    'stream',
    defineProvider({
      type: 'stream',
      name: 'Stream',
      description: '.',
      config: z.object({}),
      fields: {},
      defaults: { staleAfterSec: 60, expireAfterSec: 600 },
      stream: (ctx) =>
        new Promise<void>((resolve, reject) => {
          link = ctx;
          endStream = (e) => (e ? reject(e) : resolve());
          ctx.signal.addEventListener('abort', () => resolve());
        }),
    }),
  ],
]);
const source = (input: Partial<SourceConfig> & { type: string }) =>
  SourceSchema.parse({ id: 's', name: 'S', ...input });
const start = () => {
  manager = new SourceManager({
    bus,
    log: quiet,
    providers,
    cacheDir: dir.path,
    secretsDir: '/nowhere',
    host: { timezone: 'UTC', activeMessages: () => [], onMessages: () => () => {} },
  });
  return manager;
};
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const one = (n: number): Dataset => ({ items: [{ n }] });

beforeEach(async () => {
  dir = await tempDir();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  bus = new Bus();
  polls = 0;
  link = undefined;
  answer = () => one(1);
});
afterEach(async () => {
  await manager.stop();
  vi.useRealTimers();
  await dir.remove();
});

describe('polling', () => {
  it('fetches at once and then on schedule, and only speaks up when something changed', async () => {
    const events: string[] = [];
    bus.on('source', (id) => events.push(id));
    await start().start([source({ type: 'poll' })]);
    await wait(0.1);
    expect([polls, manager.status('s')!.health, manager.status('s')!.itemCount]).toEqual([1, 'live', 1]);
    const before = events.length;
    await wait(30);
    expect(polls).toBe(4);
    expect(events.length).toBe(before);
    answer = () => one(2);
    await wait(10);
    expect(events.length).toBe(before + 1);
  });

  it('keeps the last data through an outage, then lets go of it, then recovers', async () => {
    await start().start([source({ type: 'poll' })]);
    await wait(1);
    answer = () => {
      throw new Error('down');
    };
    await wait(20);
    expect(manager.status('s')).toMatchObject({ health: 'live', error: 'down' });
    expect(manager.state('s')!.data).toEqual(one(1));
    await wait(60);
    expect(manager.status('s')!.health).toBe('stale');
    expect(manager.state('s')!.data).toEqual(one(1));
    await wait(600);
    expect(manager.status('s')!.health).toBe('expired');
    answer = () => one(3);
    await wait(15);
    expect(manager.status('s')).toMatchObject({ health: 'live', failures: 0, error: undefined });
  });

  it('does not wait for ever on a provider that hangs', async () => {
    answer = () => new Promise(() => {});
    await start().start([source({ type: 'poll' })]);
    manager.refresh('s');
    await wait(1);
    expect(polls).toBe(1); // no second call on top of the first
    expect(manager.status('s')!.health).toBe('starting');
  });

  it('treats a wrong answer as a failure', async () => {
    answer = () => ({ nonsense: true }) as never;
    await start().start([source({ type: 'poll' })]);
    await wait(1);
    expect(manager.status('s')).toMatchObject({
      health: 'expired',
      error: expect.stringContaining('not a list'),
    });
  });

  it('starts with saved data after a restart, unless the settings changed', async () => {
    await start().start([source({ type: 'poll' })]);
    await wait(5);
    await manager.stop();
    answer = () => {
      throw new Error('down');
    };
    await start().start([source({ type: 'poll' })]);
    await wait(1);
    expect(manager.status('s')).toMatchObject({ health: 'live', error: 'down', itemCount: 1 });
    await manager.apply(source({ type: 'poll', config: { x: 1 } }));
    await wait(1);
    expect(manager.status('s')).toMatchObject({ health: 'expired', itemCount: 0 });
  });

  it('leaves one copy running after quick edits', async () => {
    await start().start([]);
    await Promise.all([1, 2, 3].map((x) => manager.apply(source({ type: 'poll', config: { x } }))));
    await wait(0.1);
    polls = 0;
    await wait(10);
    expect(polls).toBe(1);
  });

  it('reports settings that are not valid', async () => {
    await start().start([
      source({ type: 'poll', config: { x: 'no' } }),
      SourceSchema.parse({ id: 'u', name: 'U', type: 'unknown' }),
    ]);
    await wait(1);
    expect(manager.status('s')!.error).toContain('x:');
    expect(manager.status('u')).toBeUndefined();
  });
});

describe('streams', () => {
  it('counts as live while connected, however quiet it is', async () => {
    await start().start([source({ type: 'stream' })]);
    link!.online(true);
    link!.emit(one(1));
    await wait(5000);
    expect(manager.status('s')!.health).toBe('live');
    endStream(new Error('cut'));
    await wait(1);
    expect(manager.status('s')).toMatchObject({ health: 'live', error: 'cut' });
  });

  it('reconnects, and ignores what the old connection still says', async () => {
    await start().start([source({ type: 'stream' })]);
    const old = link!;
    old.online(true);
    old.emit(one(1));
    endStream(new Error('cut'));
    await wait(3);
    expect(link).not.toBe(old);
    link!.online(true);
    old.online(false);
    old.emit(one(99));
    await wait(700);
    expect(manager.status('s')!.health).toBe('live');
    expect(manager.state('s')!.data).toEqual(one(1));
  });
});

it('simulates without needing secrets, and just runs sources that have nothing to simulate', async () => {
  const { PROVIDERS } = await import('../src/providers/index.ts');
  manager = new SourceManager({
    bus,
    log: quiet,
    providers: PROVIDERS,
    cacheDir: dir.path,
    secretsDir: '/nowhere',
    host: { timezone: 'UTC', activeMessages: () => [], onMessages: () => () => {} },
  });
  const swarm = SourceSchema.parse({
    id: 'swarm',
    name: 'S',
    type: 'agent-swarm',
    mock: true,
    config: { apiKey: '${env:SOLARI_SECRET_NOT_SET}' },
  });
  const days = SourceSchema.parse({
    id: 'days',
    name: 'D',
    type: 'countdown',
    mock: true,
    config: { events: [{ title: 'X', date: '01-01' }] },
  });
  await manager.start([swarm, days]);
  await wait(0.1);
  expect(manager.status('swarm')).toMatchObject({ health: 'live', mock: true });
  expect(manager.status('days')).toMatchObject({ health: 'live', mock: false, itemCount: 1 });
  expect((await manager.test(swarm)).items.length).toBeGreaterThan(0);
  await expect(manager.test({ ...swarm, mock: false })).rejects.toThrow('SOLARI_SECRET_NOT_SET is not set');
});

it('backs off, with limits and spread', () => {
  expect([1, 2, 3, 20].map((n) => backoffMs(n, 60_000, 0.5))).toEqual([2000, 4000, 8000, 60_000]);
  expect(backoffMs(50, 86_400_000, 0.5)).toBe(300_000);
  expect(backoffMs(1, 60_000, 0)).toBeLessThan(backoffMs(1, 60_000, 1));
});

describe('secrets', () => {
  it('reads only what it is meant to', () => {
    const env = { SOLARI_SECRET_A: 'aaa', HOME: '/root' };
    expect(resolveSecrets({ a: ['Bearer ${env:SOLARI_SECRET_A}'], n: 1 }, '/x', env)).toEqual({
      a: ['Bearer aaa'],
      n: 1,
    });
    expect(() => resolveSecrets('${env:HOME}', '/x', env)).toThrow('must start with SOLARI_SECRET_');
    expect(() => resolveSecrets('${file:../../etc/passwd}', '/x', env)).toThrow('not a secret file name');
  });
  it('hides and restores', () => {
    const paths = ['token', 'headers.*', 'urls.*'];
    const stored = { token: 't', headers: { A: '1' }, urls: ['u1', '${env:SOLARI_SECRET_A}'], plain: 'p' };
    const shown = redact(stored, paths);
    expect(shown).toEqual({
      token: REDACTED,
      headers: { A: REDACTED },
      urls: [REDACTED, '${env:SOLARI_SECRET_A}'],
      plain: 'p',
    });
    expect(unredact({ ...shown, plain: 'q' }, stored, paths)).toEqual({ ...stored, plain: 'q' });
    expect(() => unredact({ headers: { B: REDACTED } }, stored, paths)).toThrow('headers.B');
  });
});
