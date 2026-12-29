import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import {
  type Board,
  BoardSchema,
  type Message,
  MessageSchema,
  messageActive,
  type SourceConfig,
  SourceSchema,
} from '@solari/core';
import Fastify, { type FastifyInstance, LogController } from 'fastify';
import { registerApi } from './api.ts';
import { Bus } from './bus.ts';
import type { ServerConfig } from './config.ts';
import { FrameService } from './frames.ts';
import { Hub } from './hub.ts';
import { PROVIDERS } from './providers/index.ts';
import { seedDemo } from './seed.ts';
import { SoundLibrary } from './sounds.ts';
import { SourceManager } from './sources.ts';
import { Collection } from './store.ts';

export interface RunningServer {
  app: FastifyInstance;
  bus: Bus;
  sources: SourceManager;
  address: string;
  stop(): Promise<void>;
}

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'";

export async function startServer(config: ServerConfig): Promise<RunningServer> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Tokens can be in the query of display addresses.
      serializers: { req: (r) => ({ method: r.method, path: r.url?.split('?')[0] }) },
    },
    bodyLimit: 5 * 1024 * 1024,
    trustProxy: config.trustProxy,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const { log } = app;
  const bus = new Bus();
  const at = (name: string) => join(config.dataDir, name);
  const [boards, sourceConfigs, messages] = await Promise.all([
    new Collection<Board>(at('boards'), BoardSchema as never, log).load(),
    new Collection<SourceConfig>(at('sources'), SourceSchema as never, log).load(),
    new Collection<Message>(at('messages'), MessageSchema as never, log).load(),
  ]);
  if (config.seed === 'demo' && boards.all().length === 0) await seedDemo(boards, sourceConfigs, messages);

  const sources = new SourceManager({
    bus,
    log,
    providers: PROVIDERS,
    cacheDir: at('cache'),
    secretsDir: config.secretsDir,
    host: {
      timezone: config.timezone,
      activeMessages: () =>
        messages.all().filter((m) => messageActive({ ...m, boards: [] }, '', Date.now(), config.timezone)),
      onMessages: (listener) => bus.on('messages', listener),
    },
  });
  const frames = new FrameService({ bus, log, sources, boards, messages, timezone: config.timezone });

  const displayDir = join(config.webDir, 'display');
  const adminDir = join(config.webDir, 'admin');
  const page = (dir: string) => join(dir, 'index.html');
  // Displays reload themselves when this changes, so an upgrade reaches screens nobody can touch.
  const version = existsSync(page(displayDir))
    ? createHash('sha256')
        .update(readFileSync(page(displayDir)))
        .digest('hex')
        .slice(0, 12)
    : 'dev';
  const hub = new Hub({
    bus,
    log,
    frames,
    sources,
    boards,
    adminToken: config.adminToken,
    displayToken: config.displayToken,
    version,
  });

  // Keep the raw bytes. Webhook signatures are made over them, not over the parsed JSON.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (request, raw, done) => {
    const body: { raw: Buffer; json?: unknown } = { raw: raw as Buffer };
    if (/^application\/([\w.+-]+\+)?json\b/i.test(request.headers['content-type'] ?? '')) {
      try {
        body.json = JSON.parse(raw.toString('utf8'));
      } catch {
        done(Object.assign(new Error('The body is not valid JSON'), { statusCode: 400 }));
        return;
      }
    }
    done(null, body);
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    // Boards may be embedded, for example in a Home Assistant dashboard. The management pages may not.
    const admin = request.url.startsWith('/admin');
    reply.header('content-security-policy', admin ? `${CSP}; frame-ancestors 'self'` : CSP);
    if (request.url.startsWith('/api/') && !reply.hasHeader('cache-control'))
      reply.header('cache-control', 'no-store');
  });

  registerApi(app, {
    config,
    bus,
    boards,
    sourceConfigs,
    messages,
    sources,
    frames,
    hub,
    sounds: new SoundLibrary(at('sounds')),
    providers: PROVIDERS,
    version,
  });

  if (existsSync(page(displayDir)) && existsSync(page(adminDir))) {
    const immutable = (reply: { header(k: string, v: string): unknown }, path: string) => {
      reply.header(
        'cache-control',
        path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
    };
    await app.register(fastifyStatic, {
      root: displayDir,
      prefix: '/',
      index: false,
      wildcard: false,
      setHeaders: immutable as never,
    });
    await app.register(fastifyStatic, {
      root: adminDir,
      prefix: '/admin/',
      index: false,
      wildcard: false,
      decorateReply: false,
      setHeaders: immutable as never,
    });
    const send = (dir: string) => (_: unknown, reply: any) =>
      reply
        .header('cache-control', 'no-cache')
        .type('text/html')
        .send(readFileSync(page(dir)));
    app.get('/', send(displayDir));
    app.get('/b/:id', send(displayDir));
    app.get('/admin', (_, reply) => reply.redirect('/admin/'));
    app.get('/admin/', send(adminDir));
  }
  app.setNotFoundHandler((_, reply) => reply.code(404).send({ error: 'There is nothing at this address' }));

  await sources.start(sourceConfigs.all());
  hub.attach(app.server);
  const address = await app.listen({ host: config.host, port: config.port });

  return {
    app,
    bus,
    sources,
    address,
    stop: async () => {
      hub.stop();
      frames.stop();
      await sources.stop();
      await app.close();
    },
  };
}
