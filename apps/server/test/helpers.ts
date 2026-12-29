import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Provider, ProviderContext } from '../src/providers/provider.ts';
import type { Logger } from '../src/store.ts';

export const quiet: Logger = { info() {}, warn() {}, error() {}, debug() {} };

export const tempDir = async () => {
  const path = await mkdtemp(join(tmpdir(), 'solari-test-'));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
};

/** A web server that answers from a function. Returning undefined leaves the request hanging. */
export async function fakeHttp(
  answer: (
    req: IncomingMessage,
    body: string,
  ) => { status?: number; body: unknown; type?: string } | undefined,
) {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const reply = answer(req, body);
      if (!reply) return;
      res.writeHead(reply.status ?? 200, { 'content-type': reply.type ?? 'application/json' });
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

export function contextFor(
  provider: Provider,
  config: unknown,
  now = Date.now(),
): ProviderContext<any> & { abort: AbortController } {
  const abort = new AbortController();
  return {
    abort,
    config: provider.config.parse(config),
    signal: abort.signal,
    now: () => now,
    log: quiet,
    host: { timezone: 'Europe/Rome', activeMessages: () => [], onMessages: () => () => {} },
  };
}

export async function until<T>(check: () => T | undefined | false, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Waited too long');
    await new Promise((r) => setTimeout(r, 10));
  }
}
