import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ServerMessage } from '@solari/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.ts';
import { type RunningServer, startServer } from '../src/server.ts';
import { tempDir, until } from './helpers.ts';

let dir: Awaited<ReturnType<typeof tempDir>>;
let server: RunningServer;
let base: string;
const env = () => ({
  SOLARI_DATA_DIR: dir.path,
  SOLARI_HOST: '127.0.0.1',
  SOLARI_PORT: '0',
  SOLARI_ADMIN_TOKEN: 'admin',
  SOLARI_DISPLAY_TOKEN: 'screen',
  SOLARI_LOG_LEVEL: 'silent',
  TZ: 'UTC',
});

const api = async (
  method: string,
  path: string,
  body?: unknown,
  token: string | null = 'admin',
  headers: Record<string, string> = {},
) => {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : undefined };
};

function display(board: string, token = 'screen') {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/ws/display`);
  const messages: ServerMessage[] = [];
  socket.on('open', () => socket.send(JSON.stringify({ type: 'subscribe', board, token, display: 'test' })));
  socket.on('message', (raw) => messages.push(JSON.parse(String(raw))));
  const frames = () => messages.flatMap((m) => (m.type === 'frame' ? [m.frame] : []));
  return { socket, messages, frames, text: () => frames().at(-1)?.text.join('|') ?? '' };
}

beforeAll(async () => {
  dir = await tempDir();
  server = await startServer(loadConfig(env(), '/nowhere'));
  base = server.address;
});
afterAll(async () => {
  await server.stop();
  await dir.remove();
});

const small = (id: string, regions: object[]) => ({
  id,
  name: id,
  hardware: { cols: 12, rows: 2 },
  pages: [{ id: 'p', regions }],
});

describe('access', () => {
  it('needs the right token for each part', async () => {
    const status = async (path: string, token: string | null) =>
      (await api('GET', path, undefined, token)).status;
    expect(await status('/health', null)).toBe(200);
    expect(await status('/boards', null)).toBe(401);
    expect(await status('/boards', 'screen')).toBe(200);
    expect(await status('/sources', 'screen')).toBe(401);
    expect(await status('/sources', 'wrong')).toBe(401);
    expect(await status('/sources', 'admin')).toBe(200);
    expect(await status('/nothing', 'admin')).toBe(404);
  });
  it('turns away displays and managers with a wrong token', async () => {
    const d = display('any', 'wrong');
    await until(() => d.messages.find((m) => m.type === 'error' && m.code === 'unauthorized'));
    d.socket.close();
    const admin = new WebSocket(`${base.replace('http', 'ws')}/ws/admin`);
    const code = new Promise((resolve) => admin.on('close', resolve));
    admin.on('open', () => admin.send('{"token":"screen"}'));
    expect(await code).toBe(4401);
  });
  it('makes up a token when none is given', async () => {
    const other = await tempDir();
    const first = loadConfig({ SOLARI_DATA_DIR: other.path }, '/x');
    expect(first.adminToken!.length).toBeGreaterThan(20);
    expect(first.generatedToken).toBe(true);
    const second = loadConfig({ SOLARI_DATA_DIR: other.path }, '/x');
    expect([second.adminToken, second.generatedToken]).toEqual([first.adminToken, false]);
    await other.remove();
  });
});

describe('boards', () => {
  it('can be made, changed and removed, with useful complaints', async () => {
    expect((await api('POST', '/boards', small('one', []))).status).toBe(201);
    expect((await api('POST', '/boards', small('one', []))).status).toBe(409);
    const bad = await api('PUT', '/boards/one', { ...small('one', []), hardware: { cols: 1 } });
    expect(bad.status).toBe(422);
    expect(bad.json.details[0].path).toBe('hardware.cols');
    expect((await api('PUT', '/boards/one', small('two', []))).status).toBe(422);
    expect((await api('POST', '/boards', small('../evil', []))).status).toBe(422);
    expect((await api('POST', '/boards', '{oops')).status).toBe(400);
    expect(JSON.parse(await readFile(join(dir.path, 'boards/one.json'), 'utf8')).name).toBe('one');
    expect((await api('DELETE', '/boards/one')).status).toBe(204);
    expect((await api('GET', '/boards/one')).status).toBe(404);
    expect(await readdir(join(dir.path, 'boards'))).toEqual([]);
  });
  it('come from templates together with their sources', async () => {
    const made = await api('POST', '/templates/homelab/boards', { id: 'lab', name: 'My lab' });
    expect(made.json.createdSources).toEqual(['services', 'house', 'maintenance']);
    await until(() => server.sources.status('services')?.itemCount);
    const frame = await api('GET', '/boards/lab/frame', undefined, 'screen');
    expect(frame.json.text.join(' ')).toContain('Living room');
    expect((await api('POST', '/templates/homelab/boards', { id: 'lab2' })).json.createdSources).toEqual([]);
  });
});

describe('from data to display', () => {
  it('shows a webhook on the board at once', async () => {
    await api('POST', '/sources', { id: 'hook', name: 'Hook', type: 'webhook', config: { token: 'secret' } });
    await api(
      'POST',
      '/boards',
      small('live', [
        { type: 'text', row: 0, col: 0, cols: 12, source: 'hook', text: '{{title}}', emptyText: 'EMPTY' },
      ]),
    );
    const d = display('live');
    await until(() => d.text().includes('EMPTY'));
    expect(d.messages[0]).toMatchObject({ type: 'board', board: { id: 'live' } });
    expect(JSON.stringify(d.messages[0])).not.toContain('hook');

    expect((await api('POST', '/hooks/hook', { title: 'X' }, null)).status).toBe(401);
    const sent = performance.now();
    expect(
      (await api('POST', '/hooks/hook', { title: 'HELLO' }, null, { 'x-webhook-token': 'secret' })).status,
    ).toBe(202);
    await until(() => d.text().includes('HELLO'));
    expect(performance.now() - sent).toBeLessThan(500);

    const count = d.messages.length;
    await api('POST', '/hooks/hook', { title: 'HELLO' }, null, { 'x-webhook-token': 'secret' });
    await new Promise((r) => setTimeout(r, 1300));
    expect(d.messages.filter((m) => m.type === 'frame').length).toBe(count - 1); // same picture, nothing sent
    d.socket.close();
  });
  it('tells displays about edits, removal and return of their board', async () => {
    const d = display('later');
    await until(() => d.messages.find((m) => m.type === 'error' && m.code === 'not-found'));
    const text = (t: string) => small('later', [{ type: 'text', row: 0, col: 0, cols: 12, text: t }]);
    await api('POST', '/boards', text('ONE'));
    await until(() => d.text().includes('ONE'));
    await api('PUT', '/boards/later', text('TWO'));
    await until(() => d.text().includes('TWO'));
    expect(d.messages.filter((m) => m.type === 'board')).toHaveLength(1); // the hardware did not change
    await api('PUT', '/boards/later', { ...text('TWO'), appearance: { finish: 'petrol' } });
    await until(() => d.messages.filter((m) => m.type === 'board').length === 2);
    await api('DELETE', '/boards/later');
    await until(() => d.messages.at(-1)?.type === 'error');
    d.socket.close();
  });
  it('covers boards with takeover messages', async () => {
    await api('POST', '/boards', small('msg', [{ type: 'text', row: 0, col: 0, cols: 12, text: 'NORMAL' }]));
    const d = display('msg');
    await until(() => d.text().includes('NORMAL'));
    const { json } = await api('POST', '/messages', { text: 'FIRE', mode: 'takeover', boards: ['msg'] });
    await until(() => d.text().includes('FIRE'));
    expect(d.frames().at(-1)!.alert).toEqual({ id: json.id, level: 'info' });
    await api('DELETE', `/messages/${json.id}`);
    await until(() => d.text().includes('NORMAL'));
    d.socket.close();
  });
  it('passes commands on and lists displays', async () => {
    const d = display('live');
    await until(() => d.frames().length);
    expect((await api('GET', '/displays')).json).toMatchObject([{ board: 'live', name: 'test' }]);
    expect((await api('POST', '/boards/live/command', { command: 'identify' })).json).toEqual({
      displays: 1,
    });
    await until(() => d.messages.find((m) => m.type === 'command'));
    d.socket.close();
    await until(() => true);
  });
});

describe('sources', () => {
  it('never gives secrets back, and keeps them through an edit', async () => {
    const got = (await api('GET', '/sources/hook')).json;
    expect(JSON.stringify(got)).not.toContain('secret');
    const { status: _, ...edit } = got;
    expect((await api('PUT', '/sources/hook', { ...edit, name: 'Renamed' })).status).toBe(200);
    expect(
      (await api('POST', '/hooks/hook', { title: 'A' }, null, { 'x-webhook-token': 'secret' })).status,
    ).toBe(202);
  });
  it('checks settings against the provider', async () => {
    const r = await api('POST', '/sources', {
      id: 'w',
      name: 'W',
      type: 'weather',
      config: { latitude: 900 },
    });
    expect(r.status).toBe(422);
    expect(r.json.details.map((d: { path: string }) => d.path)).toContain('config.latitude');
    expect((await api('POST', '/sources', { id: 'w', name: 'W', type: 'nope' })).json.error).toContain(
      'no source type',
    );
  });
  it('can try settings without saving', async () => {
    const good = await api('POST', '/sources/test', { id: 't', name: 'T', type: 'uptime', mock: true });
    expect(good.json.data.items.length).toBeGreaterThan(5);
    const bad = await api('POST', '/sources/test', {
      id: 't',
      name: 'T',
      type: 'rest',
      config: { url: 'http://127.0.0.1:9/' },
    });
    expect(bad.json).toEqual({ ok: false, error: expect.stringContaining('Could not reach 127.0.0.1:9') });
    expect((await api('GET', '/sources/t')).status).toBe(404);
  });
});

it('stores sounds under safe names only', async () => {
  const put = (path: string) =>
    fetch(`${base}/api/v1/sounds/${path}`, {
      method: 'PUT',
      headers: { authorization: 'Bearer admin', 'content-type': 'audio/wav' },
      body: 'RIFF',
    });
  expect((await put('old/flap-1.wav')).status).toBe(201);
  for (const bad of ['old/evil.sh', 'old/..%2f..%2fflap.wav', 'builtin/flap-1.wav'])
    expect((await put(bad)).status).toBe(422);
  const file = await fetch(`${base}/api/v1/sounds/old/flap-1.wav?token=screen`);
  expect([file.status, file.headers.get('content-type'), await file.text()]).toEqual([
    200,
    'audio/wav',
    'RIFF',
  ]);
});

it('describes every route in OpenAPI', async () => {
  const { json } = await api('GET', '/openapi.json', undefined, null);
  expect(
    json.paths['/api/v1/boards/{id}'].put.requestBody.content['application/json'].schema.properties,
  ).toHaveProperty('hardware');
  expect(json.paths['/api/v1/hooks/{id}'].post.security).toEqual([]);
});

it('starts even if a file is damaged, and leaves the file alone', async () => {
  const other = await tempDir();
  const boot = () =>
    startServer(loadConfig({ ...env(), SOLARI_DATA_DIR: other.path, SOLARI_SEED: 'demo' }, '/nowhere'));
  await (await boot()).stop();
  await writeFile(join(other.path, 'boards/agenda.json'), '{ broken');
  const again = await boot();
  const list = await (
    await fetch(`${again.address}/api/v1/boards`, { headers: { authorization: 'Bearer admin' } })
  ).json();
  expect(list).toHaveLength(5);
  await again.stop();
  expect(await readFile(join(other.path, 'boards/agenda.json'), 'utf8')).toBe('{ broken');
  await other.remove();
});
