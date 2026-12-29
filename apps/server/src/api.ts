import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import {
  type Board,
  BoardSchema,
  buildLayout,
  type Message,
  MessageSchema,
  type SourceConfig,
  SourceSchema,
} from '@solari/core';
import { findTemplate, TEMPLATES } from '@solari/core/templates';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { bearer, tokenMatches } from './auth.ts';
import type { Bus } from './bus.ts';
import type { ServerConfig } from './config.ts';
import type { FrameService } from './frames.ts';
import type { Hub } from './hub.ts';
import { type Provider, WebhookError } from './providers/provider.ts';
import { redact, unredact } from './secrets.ts';
import type { SoundLibrary } from './sounds.ts';
import type { SourceManager } from './sources.ts';
import type { Collection } from './store.ts';

export interface ApiDeps {
  config: ServerConfig;
  bus: Bus;
  boards: Collection<Board>;
  sourceConfigs: Collection<SourceConfig>;
  messages: Collection<Message>;
  sources: SourceManager;
  frames: FrameService;
  hub: Hub;
  sounds: SoundLibrary;
  providers: ReadonlyMap<string, Provider>;
  version: string;
}

class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

type Access = 'admin' | 'display' | 'public';

interface Route<B extends z.ZodType> {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  access: Access;
  body?: B;
  handler(input: {
    params: Record<string, string>;
    body: z.output<B>;
    request: FastifyRequest;
    reply: FastifyReply;
  }): unknown;
}

const idBody = z.object({ id: z.string(), name: z.string().min(1).max(80).optional() });

export function registerApi(app: FastifyInstance, deps: ApiDeps): void {
  const { config, bus, boards, sourceConfigs, messages, sources, frames, hub, sounds, providers } = deps;
  const table: Route<z.ZodType>[] = [];

  const authorised = (request: FastifyRequest, access: Access): boolean => {
    if (access === 'public') return true;
    const query = request.query as Record<string, string | undefined>;
    const given = bearer(request.headers.authorization) ?? (access === 'display' ? query.token : undefined);
    if (!config.adminToken || tokenMatches(given, config.adminToken)) return true;
    return access === 'display' && (!config.displayToken || tokenMatches(given, config.displayToken));
  };

  function route<B extends z.ZodType>(r: Route<B>): void {
    table.push(r as unknown as Route<z.ZodType>);
    app.route({
      method: r.method,
      url: `/api/v1${r.path}`,
      handler: async (request, reply) => {
        if (!authorised(request, r.access)) throw new ApiError(401, 'A valid token is needed');
        let body: unknown;
        if (r.body) {
          const parsed = r.body.safeParse((request.body as { json?: unknown } | undefined)?.json);
          if (!parsed.success) {
            throw new ApiError(
              422,
              'Some settings are not valid',
              parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
            );
          }
          body = parsed.data;
        }
        return r.handler({
          params: request.params as Record<string, string>,
          body: body as z.output<B>,
          request,
          reply,
        });
      },
    });
  }

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status =
      error instanceof ApiError || error instanceof WebhookError ? error.status : (error.statusCode ?? 500);
    if (status >= 500) request.log.error({ err: error }, 'Request failed');
    void reply.code(status).send({
      error:
        status >= 500 && !(error instanceof WebhookError)
          ? 'Something went wrong on the server'
          : error.message,
      ...(error instanceof ApiError && error.details ? { details: error.details } : {}),
    });
  });

  const need = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new ApiError(404, `There is no such ${what}`);
    return value;
  };

  /* ---------- Service ---------- */

  route({
    method: 'GET',
    path: '/health',
    summary: 'Whether the server is running',
    access: 'public',
    handler: () => ({ status: 'ok', version: deps.version, uptimeSec: Math.round(process.uptime()) }),
  });
  route({
    method: 'GET',
    path: '/session',
    summary: 'Checks the management token',
    access: 'admin',
    handler: () => ({
      ok: true,
      authentication: config.adminToken !== undefined,
      timezone: config.timezone,
      displayToken: config.displayToken !== undefined,
    }),
  });

  /* ---------- Boards ---------- */

  route({
    method: 'GET',
    path: '/boards',
    summary: 'Names of all boards',
    access: 'display',
    handler: () => boards.all().map(({ id, name, description }) => ({ id, name, description })),
  });
  route({
    method: 'GET',
    path: '/boards/:id',
    summary: 'A complete board definition',
    access: 'admin',
    handler: ({ params }) => need(boards.get(params.id!), 'board'),
  });
  route({
    method: 'POST',
    path: '/boards',
    summary: 'Creates a board',
    access: 'admin',
    body: BoardSchema,
    handler: async ({ body, reply }) => {
      if (boards.get(body.id)) throw new ApiError(409, `A board called "${body.id}" already exists`);
      await boards.put(body);
      bus.emit('boards');
      return reply.code(201).send(body);
    },
  });
  route({
    method: 'PUT',
    path: '/boards/:id',
    summary: 'Replaces a board. Displays change at once.',
    access: 'admin',
    body: BoardSchema,
    handler: async ({ params, body }) => {
      need(boards.get(params.id!), 'board');
      if (body.id !== params.id)
        throw new ApiError(422, 'The id of a board cannot be changed. Make a copy instead.');
      await boards.put(body);
      bus.emit('boards');
      return body;
    },
  });
  route({
    method: 'DELETE',
    path: '/boards/:id',
    summary: 'Deletes a board',
    access: 'admin',
    handler: async ({ params, reply }) => {
      if (!(await boards.delete(params.id!))) throw new ApiError(404, 'There is no such board');
      bus.emit('boards');
      return reply.code(204).send();
    },
  });
  route({
    method: 'GET',
    path: '/boards/:id/frame',
    summary: 'What the board shows now, as text',
    access: 'display',
    handler: ({ params }) => frames.render(need(boards.get(params.id!), 'board')),
  });
  route({
    method: 'POST',
    path: '/boards/preview',
    summary: 'Composes a board with live data without saving it',
    access: 'admin',
    body: BoardSchema,
    handler: ({ body }) => {
      const layout = buildLayout(body.hardware);
      return { frame: frames.render(body), modules: layout.modules.length };
    },
  });
  route({
    method: 'POST',
    path: '/boards/:id/command',
    summary: 'Sends a command to the displays of a board',
    access: 'admin',
    body: z.object({ command: z.enum(['reload', 'identify', 'exercise']), display: z.string().optional() }),
    handler: ({ params, body }) => {
      need(boards.get(params.id!), 'board');
      return {
        displays: hub.command(body.command, {
          board: params.id!,
          ...(body.display ? { display: body.display } : {}),
        }),
      };
    },
  });

  /* ---------- Templates ---------- */

  route({
    method: 'GET',
    path: '/templates',
    summary: 'Board templates',
    access: 'admin',
    handler: () => TEMPLATES.map((t) => ({ ...t, board: BoardSchema.parse({ id: t.id, ...t.board }) })),
  });
  route({
    method: 'POST',
    path: '/templates/:id/boards',
    summary: 'Creates a board from a template, and any data sources it lacks',
    access: 'admin',
    body: idBody,
    handler: async ({ params, body, reply }) => {
      const template = need(findTemplate(params.id!), 'template');
      const parsed = BoardSchema.safeParse({
        ...template.board,
        id: body.id,
        name: body.name ?? template.board.name,
      });
      if (!parsed.success) throw new ApiError(422, parsed.error.issues[0]!.message);
      if (boards.get(body.id)) throw new ApiError(409, `A board called "${body.id}" already exists`);
      const created: string[] = [];
      for (const input of template.sources) {
        if (sourceConfigs.get(input.id)) continue;
        const source = SourceSchema.parse(input);
        await sourceConfigs.put(source);
        await sources.apply(source);
        created.push(source.id);
      }
      await boards.put(parsed.data);
      if (created.length > 0) bus.emit('sources');
      bus.emit('boards');
      return reply.code(201).send({ board: parsed.data, createdSources: created });
    },
  });

  /* ---------- Data sources ---------- */

  const publicSource = (source: SourceConfig) => ({
    ...source,
    config: redact(source.config, providers.get(source.type)?.secrets ?? []),
    status: sources.status(source.id),
  });

  /** Restores hidden secrets and checks the settings against the provider. */
  const prepare = (input: SourceConfig, previous: SourceConfig | undefined): SourceConfig => {
    const provider = providers.get(input.type);
    if (!provider) throw new ApiError(422, `There is no source type "${input.type}"`);
    let merged: SourceConfig;
    try {
      const old = previous?.type === input.type ? previous.config : undefined;
      merged = { ...input, config: unredact(input.config, old, provider.secrets ?? []) };
    } catch (error) {
      throw new ApiError(422, (error as Error).message);
    }
    const parsed = provider.config.safeParse(merged.config);
    if (!parsed.success) {
      throw new ApiError(
        422,
        'Some settings are not valid',
        parsed.error.issues.map((i) => ({ path: ['config', ...i.path].join('.'), message: i.message })),
      );
    }
    return { ...merged, config: parsed.data as Record<string, unknown> };
  };

  route({
    method: 'GET',
    path: '/providers',
    summary: 'Kinds of data source, with a JSON Schema of their settings',
    access: 'admin',
    handler: () =>
      [...providers.values()].map((p) => ({
        type: p.type,
        name: p.name,
        description: p.description,
        fields: p.fields,
        secrets: p.secrets ?? [],
        defaults: p.defaults ?? {},
        mock: p.mock !== undefined,
        webhook: p.webhook !== undefined,
        live: p.stream !== undefined,
        config: z.toJSONSchema(p.config, { io: 'input' }),
      })),
  });
  route({
    method: 'GET',
    path: '/sources',
    summary: 'Data sources and their health',
    access: 'admin',
    handler: () => sourceConfigs.all().map(publicSource),
  });
  route({
    method: 'GET',
    path: '/sources/:id',
    summary: 'One data source. Secrets are hidden.',
    access: 'admin',
    handler: ({ params }) => publicSource(need(sourceConfigs.get(params.id!), 'data source')),
  });
  route({
    method: 'POST',
    path: '/sources',
    summary: 'Adds a data source',
    access: 'admin',
    body: SourceSchema,
    handler: async ({ body, reply }) => {
      if (sourceConfigs.get(body.id))
        throw new ApiError(409, `A data source called "${body.id}" already exists`);
      const source = prepare(body, undefined);
      await sourceConfigs.put(source);
      await sources.apply(source);
      bus.emit('sources');
      return reply.code(201).send(publicSource(source));
    },
  });
  route({
    method: 'PUT',
    path: '/sources/:id',
    summary: 'Changes a data source and restarts it',
    access: 'admin',
    body: SourceSchema,
    handler: async ({ params, body }) => {
      const previous = need(sourceConfigs.get(params.id!), 'data source');
      if (body.id !== params.id) throw new ApiError(422, 'The id of a data source cannot be changed');
      const source = prepare(body, previous);
      await sourceConfigs.put(source);
      await sources.apply(source);
      bus.emit('sources');
      return publicSource(source);
    },
  });
  route({
    method: 'DELETE',
    path: '/sources/:id',
    summary: 'Removes a data source',
    access: 'admin',
    handler: async ({ params, reply }) => {
      if (!(await sourceConfigs.delete(params.id!))) throw new ApiError(404, 'There is no such data source');
      await sources.remove(params.id!);
      bus.emit('sources');
      return reply.code(204).send();
    },
  });
  route({
    method: 'GET',
    path: '/sources/:id/data',
    summary: 'The latest data from a source',
    access: 'admin',
    handler: ({ params }) => need(sources.state(params.id!), 'data source'),
  });
  route({
    method: 'POST',
    path: '/sources/:id/refresh',
    summary: 'Fetches now instead of waiting',
    access: 'admin',
    handler: ({ params, reply }) => {
      need(sourceConfigs.get(params.id!), 'data source');
      sources.refresh(params.id!);
      return reply.code(202).send({ accepted: true });
    },
  });
  route({
    method: 'POST',
    path: '/sources/test',
    summary: 'Tries settings once without saving them',
    access: 'admin',
    body: SourceSchema,
    handler: async ({ body }) => {
      const source = prepare(body, sourceConfigs.get(body.id));
      try {
        return { ok: true, data: await sources.test(source) };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
  });

  /* ---------- Messages ---------- */

  const saveMessage = async (message: Message) => {
    await messages.put(message);
    bus.emit('messages');
    return message;
  };
  route({
    method: 'GET',
    path: '/messages',
    summary: 'All messages',
    access: 'admin',
    handler: () => messages.all(),
  });
  route({
    method: 'POST',
    path: '/messages',
    summary: 'Posts a message to boards',
    access: 'admin',
    body: z.preprocess(
      (v) => (v && typeof v === 'object' && !('id' in v) ? { ...v, id: `m-${Date.now().toString(36)}` } : v),
      MessageSchema,
    ),
    handler: async ({ body, reply }) => {
      if (messages.get(body.id)) throw new ApiError(409, `A message called "${body.id}" already exists`);
      return reply.code(201).send(await saveMessage({ ...body, createdAt: new Date().toISOString() }));
    },
  });
  route({
    method: 'PUT',
    path: '/messages/:id',
    summary: 'Changes a message',
    access: 'admin',
    body: MessageSchema,
    handler: ({ params, body }) => {
      const previous = need(messages.get(params.id!), 'message');
      if (body.id !== params.id) throw new ApiError(422, 'The id of a message cannot be changed');
      return saveMessage({
        ...body,
        createdAt: body.createdAt ?? previous.createdAt ?? new Date().toISOString(),
      });
    },
  });
  route({
    method: 'DELETE',
    path: '/messages/:id',
    summary: 'Deletes a message',
    access: 'admin',
    handler: async ({ params, reply }) => {
      if (!(await messages.delete(params.id!))) throw new ApiError(404, 'There is no such message');
      bus.emit('messages');
      return reply.code(204).send();
    },
  });

  /* ---------- Webhooks ---------- */

  route({
    method: 'POST',
    path: '/hooks/:id',
    access: 'public',
    summary: 'Receives data for a source. The source checks the sender with its own token or signature.',
    handler: ({ params, request, reply }) => {
      const { raw, json } = (request.body ?? { raw: Buffer.alloc(0) }) as { raw: Buffer; json?: unknown };
      sources.webhook(params.id!, {
        headers: request.headers,
        query: request.query as Record<string, string>,
        raw,
        json,
      });
      return reply.code(202).send({ accepted: true });
    },
  });

  /* ---------- Displays and sounds ---------- */

  route({
    method: 'GET',
    path: '/displays',
    summary: 'Connected displays',
    access: 'admin',
    handler: () => hub.connected(),
  });
  route({
    method: 'GET',
    path: '/sounds',
    summary: 'Uploaded sound packs',
    access: 'admin',
    handler: () => sounds.list(),
  });
  route({
    method: 'GET',
    path: '/sounds/:pack',
    summary: 'Files of one sound pack',
    access: 'display',
    handler: ({ params }) => sounds.pack(params.pack!),
  });
  route({
    method: 'GET',
    path: '/sounds/:pack/:file',
    summary: 'A sound file',
    access: 'display',
    handler: async ({ params, reply }) => {
      const path = sounds.path(params.pack!, params.file!);
      if (
        !path ||
        !(await access(path).then(
          () => true,
          () => false,
        ))
      )
        throw new ApiError(404, 'There is no such sound');
      return reply
        .type(sounds.contentType(params.file!))
        .header('cache-control', 'private, max-age=3600')
        .send(createReadStream(path));
    },
  });
  route({
    method: 'PUT',
    path: '/sounds/:pack/:file',
    access: 'admin',
    summary: 'Uploads a sound. The body is the file. Names start with flap, chime or motor.',
    handler: async ({ params, request, reply }) => {
      const raw = (request.body as { raw?: Buffer } | undefined)?.raw;
      if (!raw?.length) throw new ApiError(400, 'Send the file as the body');
      if (!(await sounds.save(params.pack!, params.file!, raw))) {
        throw new ApiError(422, 'Use a name such as flap-1.wav, chime.mp3 or motor.ogg');
      }
      return reply.code(201).send(await sounds.pack(params.pack!));
    },
  });
  route({
    method: 'DELETE',
    path: '/sounds/:pack/:file',
    summary: 'Deletes a sound',
    access: 'admin',
    handler: async ({ params, reply }) => {
      if (!(await sounds.remove(params.pack!, params.file!)))
        throw new ApiError(404, 'There is no such sound');
      return reply.code(204).send();
    },
  });

  /* ---------- Description of all of the above, made from the same table ---------- */

  route({
    method: 'GET',
    path: '/openapi.json',
    summary: 'This API as an OpenAPI document',
    access: 'public',
    handler: () => openapi(table, deps.version),
  });
}

function openapi(table: Route<z.ZodType>[], version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of table) {
    const path = `/api/v1${r.path.replace(/:(\w+)/g, '{$1}')}`;
    const names = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
    paths[path] ??= {};
    paths[path][r.method.toLowerCase()] = {
      summary: r.summary,
      ...(r.access === 'public' ? { security: [] } : {}),
      ...(names.length > 0
        ? {
            parameters: names.map((name) => ({
              name,
              in: 'path',
              required: true,
              schema: { type: 'string' },
            })),
          }
        : {}),
      ...(r.body
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': { schema: withoutDialect(z.toJSONSchema(r.body, { io: 'input' })) },
              },
            },
          }
        : {}),
      responses: {
        default: {
          description: 'JSON. Errors have the form { "error": string, "details"?: [{ path, message }] }.',
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Virtual Solari', version },
    components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    security: [{ token: [] }],
    paths,
  };
}

const withoutDialect = ({ $schema: _, ...schema }: Record<string, unknown>) => schema;
