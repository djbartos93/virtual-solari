import { createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import type { Dataset, Item } from '@solari/core';
import { Aedes } from 'aedes';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { agentSwarm } from '../src/providers/agent-swarm.ts';
import { calendar, parseCalendar } from '../src/providers/calendar.ts';
import { expireItems, rest, webhook } from '../src/providers/custom.ts';
import { homeAssistant } from '../src/providers/home-assistant.ts';
import { PROVIDERS } from '../src/providers/index.ts';
import { linear } from '../src/providers/linear.ts';
import { mqtt, topicMatches } from '../src/providers/mqtt.ts';
import { countdown, localTime, maintenance } from '../src/providers/simple.ts';
import { timetable } from '../src/providers/timetable.ts';
import { uptime, uptimeKuma } from '../src/providers/uptime.ts';
import { levelFor, mapItems } from '../src/providers/util.ts';
import { weather } from '../src/providers/weather.ts';
import { contextFor, fakeHttp, until } from './helpers.ts';

const NOW = Date.parse('2026-06-18T08:00:00Z'); // A Thursday, 10:00 in Rome
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
const http = async (...args: Parameters<typeof fakeHttp>) => {
  const server = await fakeHttp(...args);
  cleanup.push(server.close);
  return server;
};
const levels = ['off', 'ok', 'info', 'warn', 'error', undefined];

describe('every provider', () => {
  const all = [...PROVIDERS.values()];
  it.each(all.map((p) => [p.type, p] as const))('%s describes itself and its settings', (_type, p) => {
    expect(p.description).toMatch(/\.$/);
    expect(z.toJSONSchema(p.config, { io: 'input' })).toHaveProperty('type', 'object');
    expect(p.poll ?? p.stream ?? p.webhook).toBeDefined();
  });
  it.each(all.filter((p) => p.mock).map((p) => [p.type, p] as const))(
    '%s has simulated data that moves',
    (_type, p) => {
      const config =
        p.type === 'weather'
          ? { latitude: 1, longitude: 1 }
          : p.type === 'rest'
            ? { url: 'x' }
            : p.type === 'uptime-kuma'
              ? { url: 'x' }
              : {};
      const at = (t: number) => p.mock!(contextFor(p, config, t));
      const first = at(NOW);
      expect(first.items.length).toBeGreaterThan(0);
      for (const item of first.items) expect(levels).toContain(item.level);
      expect(at(NOW)).toEqual(first);
      expect([1, 2, 3].some((h) => JSON.stringify(at(NOW + h * 3_600_000)) !== JSON.stringify(first))).toBe(
        true,
      );
    },
  );
});

describe('helpers', () => {
  it('maps values to levels', () => {
    const rules = '>80=error, >60=warn, <5=info, on=ok, *=off';
    expect([90, 70, 3, 'On', 'x', 30].map((v) => levelFor(v, rules))).toEqual([
      'error',
      'warn',
      'info',
      'ok',
      'off',
      'off',
    ]);
    expect(levelFor('x', undefined)).toBeUndefined();
  });
  it('maps any JSON to items', () => {
    const mapping = {
      itemsPath: 'data.rows',
      fields: { title: '{{name | upper}}' },
      levelField: 'load',
      levels: '>5=warn,*=ok',
    };
    expect(mapItems({ data: { rows: [{ name: 'a', load: 9 }] } }, mapping, { now: 0 })).toEqual([
      { name: 'a', load: 9, title: 'A', level: 'warn' },
    ]);
    expect(
      mapItems([1, 'x'], { itemsPath: '', fields: {}, levelField: '', levels: undefined }, { now: 0 }),
    ).toEqual([{ value: 1 }, { value: 'x' }]);
    expect(() => mapItems({}, mapping, { now: 0 })).toThrow('Nothing at "data.rows"');
  });
  it('finds local times across daylight saving changes', () => {
    expect(new Date(localTime(2026, 6, 18, 0, 0, 'Europe/Rome')).toISOString()).toBe(
      '2026-06-17T22:00:00.000Z',
    );
    expect(new Date(localTime(2026, 3, 29, 12, 0, 'Europe/Rome')).toISOString()).toBe(
      '2026-03-29T10:00:00.000Z',
    );
    expect(new Date(localTime(2026, 10, 25, 12, 0, 'Europe/Rome')).toISOString()).toBe(
      '2026-10-25T11:00:00.000Z',
    );
  });
});

describe('sources that need no network', () => {
  it('counts down to yearly dates and drops past ones', async () => {
    const run = async (events: object[]) =>
      (await countdown.poll!(contextFor(countdown, { events }, NOW))).items;
    const list = await run([
      { title: 'Past', date: '2026-01-01' },
      { title: 'Birthday', date: '06-17' },
      { title: 'Today', date: '06-18' },
      { title: 'Trip', date: '2026-06-20' },
    ]);
    expect(list.map((i) => [i.title, i.days])).toEqual([
      ['Today', 0],
      ['Trip', 2],
      ['Birthday', 364],
    ]);
  });
  it('lists maintenance windows with their state', async () => {
    const { items, meta } = await maintenance.poll!(
      contextFor(
        maintenance,
        {
          windows: [
            { title: 'Now', start: '2026-06-18T07:30:00Z', durationMin: 60 },
            { title: 'Over', start: '2026-06-18T06:00:00Z', durationMin: 30 },
            { title: 'Weekly', days: [0], time: '02:00' },
          ],
          aheadDays: 7,
        },
        NOW,
      ),
    );
    expect(items.map((i) => [i.title, i.state, i.start])).toEqual([
      ['Over', 'DONE', '2026-06-18T06:00:00.000Z'],
      ['Now', 'ACTIVE', '2026-06-18T07:30:00.000Z'],
      ['Weekly', 'UPCOMING', '2026-06-21T00:00:00.000Z'],
    ]);
    expect(meta).toEqual({ active: 1 });
  });
  it('runs a timetable in time order that moves on', async () => {
    const at = async (t: number) =>
      (await timetable.poll!(contextFor(timetable, {}, t))).items as (Item & { time: string })[];
    const list = await at(NOW);
    expect(list.map((i) => i.time)).toEqual(list.map((i) => i.time).sort());
    expect((await at(NOW + 3_600_000))[0]!.time > list[0]!.time).toBe(true);
  });
});

describe('calendar', () => {
  const ics = (events: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\n${events}END:VCALENDAR\r\n`;
  const event = (uid: string, lines: string) =>
    `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\n${lines}\r\nEND:VEVENT\r\n`;
  const file = ics(
    event(
      '1',
      'SUMMARY:Weekly\r\nDTSTART;TZID=Europe/Rome:20260604T110000\r\nDTEND;TZID=Europe/Rome:20260604T120000\r\nRRULE:FREQ=WEEKLY',
    ) +
      event('2', 'SUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20260619\r\nDTEND;VALUE=DATE:20260620') +
      event(
        '3',
        'SUMMARY:Cancelled\r\nSTATUS:CANCELLED\r\nDTSTART:20260618T090000Z\r\nDTEND:20260618T100000Z',
      ) +
      event('4', 'SUMMARY:Running\r\nDTSTART:20260618T073000Z\r\nDTEND:20260618T083000Z') +
      event('5', 'SUMMARY:Long ago\r\nDTSTART:20200618T073000Z\r\nDTEND:20200618T083000Z'),
  );
  it('reads repeating, all-day and running events', async () => {
    const server = await http(() => ({ body: file, type: 'text/calendar' }));
    const { items } = await calendar.poll!(contextFor(calendar, { urls: [server.url] }, NOW));
    expect(items.map((i) => [i.title, i.start, i.state])).toEqual([
      ['Running', '2026-06-18T07:30:00.000Z', 'NOW'],
      ['Weekly', '2026-06-18T09:00:00.000Z', 'NEXT'],
      ['Holiday', '2026-06-18T22:00:00.000Z', 'LATER'],
    ]);
  });
  it('does not take a login page for an empty calendar', () => {
    expect(() => parseCalendar('<html>Sign in</html>', '1', 0, 1, 'UTC')).toThrow(
      'did not return an iCalendar file',
    );
  });
});

describe('weather', () => {
  const forecast = {
    current: { temperature_2m: 21.4, relative_humidity_2m: 40, weather_code: 95, wind_speed_10m: 9 },
    daily: {
      time: ['2026-06-18'],
      weather_code: [3],
      temperature_2m_max: [25],
      temperature_2m_min: [14],
      precipitation_probability_max: [10],
    },
  };
  it('translates codes and keeps the exact position private', async () => {
    let asked = '';
    const server = await http((req) => {
      asked = req.url!;
      return { body: forecast };
    });
    const { items } = await weather.poll!(
      contextFor(weather, { latitude: 45.464211, longitude: 9.191383, forecastUrl: server.url }),
    );
    expect(items[0]).toMatchObject({ kind: 'now', temperature: 21.4, condition: 'Thunder', level: 'warn' });
    expect(items[1]).toMatchObject({ kind: 'day', condition: 'Overcast', high: 25 });
    expect(asked).toContain('latitude=45.46&');
    expect(asked).not.toContain('45.4642');
  });
  it('says when alerts could not be fetched, and still gives the forecast', async () => {
    const server = await http((req) =>
      req.url!.startsWith('/alerts') ? { status: 500, body: '' } : { body: forecast },
    );
    const { items } = await weather.poll!(
      contextFor(weather, {
        latitude: 1,
        longitude: 1,
        alerts: 'nws',
        forecastUrl: server.url,
        alertsUrl: `${server.url}/alerts`,
      }),
    );
    expect(items.at(-1)).toMatchObject({ kind: 'alert-status', level: 'warn' });
    expect(items[0]!.kind).toBe('now');
  });
});

describe('uptime', () => {
  it('tells up, slow, wrong and down apart, worst first', async () => {
    const server = await http((req) => ({ status: req.url === '/teapot' ? 418 : 200, body: 'ok' }));
    const closed = await http(() => ({ body: '' }));
    await closed.close();
    const { items, meta } = await uptime.poll!(
      contextFor(uptime, {
        targets: [
          { title: 'web', url: server.url },
          { title: 'teapot', url: `${server.url}/teapot` },
          { title: 'expected', url: `${server.url}/teapot`, expect: 418 },
          { title: 'gone', url: closed.url },
          { title: 'tcp', url: server.url.replace('http', 'tcp') },
          { title: 'gone tcp', url: closed.url.replace('http', 'tcp') },
        ],
      }),
    );
    expect(Object.fromEntries(items.map((i) => [i.title, i.status]))).toEqual({
      web: 'UP',
      teapot: 'DOWN',
      expected: 'UP',
      gone: 'DOWN',
      tcp: 'UP',
      'gone tcp': 'DOWN',
    });
    expect(items[0]!.status).toBe('DOWN');
    expect(items.find((i) => i.title === 'teapot')!.error).toBe('Answered 418');
    expect(meta).toEqual({ up: 3, down: 3, total: 6 });
  });
  it('reads an Uptime Kuma status page', async () => {
    const server = await http((req) =>
      req.url!.includes('heartbeat')
        ? {
            body: {
              heartbeatList: {
                1: [
                  { status: 0, ping: 1 },
                  { status: 1, ping: 12 },
                ],
                2: [{ status: 3, ping: null }],
              },
              uptimeList: { '1_24': 0.9987 },
            },
          }
        : {
            body: {
              publicGroupList: [
                {
                  name: 'Core',
                  monitorList: [
                    { id: 1, name: 'Git' },
                    { id: 2, name: 'NAS' },
                    { id: 3, name: 'New' },
                  ],
                },
              ],
            },
          },
    );
    const { items } = await uptimeKuma.poll!(contextFor(uptimeKuma, { url: server.url }));
    expect(Object.fromEntries(items.map((i) => [i.title, [i.status, i.latencyMs, i.uptime]]))).toEqual({
      Git: ['UP', 12, '99.9'],
      NAS: ['MAINT', '', ''],
      New: ['PENDING', '', ''],
    });
  });
});

describe('linear', () => {
  const issue = {
    identifier: 'LAB-1',
    title: 'Fix it',
    priority: 2,
    priorityLabel: 'High',
    dueDate: null,
    updatedAt: '2026-06-18T07:00:00Z',
    state: { name: 'In Progress', type: 'started' },
    assignee: null,
    team: { key: 'LAB' },
    project: null,
  };
  it('asks for the right issues', async () => {
    let request: any;
    let key: unknown;
    const server = await http((req, body) => {
      request = JSON.parse(body);
      key = req.headers.authorization;
      return { body: { data: { issues: { nodes: [issue] } } } };
    });
    const { items } = await linear.poll!(
      contextFor(linear, { url: server.url, apiKey: 'k', team: 'LAB', assignedToMe: true }),
    );
    expect(items[0]).toMatchObject({ id: 'LAB-1', state: 'In Progress', level: 'warn', assignee: '' });
    expect(key).toBe('k');
    expect(request.variables.filter).toEqual({
      state: { type: { in: ['started', 'unstarted'] } },
      team: { key: { eq: 'LAB' } },
      assignee: { isMe: { eq: true } },
    });
  });
  it('reports errors that arrive with status 200', async () => {
    const server = await http(() => ({ body: { errors: [{ message: 'Not allowed' }] } }));
    await expect(linear.poll!(contextFor(linear, { url: server.url, apiKey: 'k' }))).rejects.toThrow(
      'Linear: Not allowed',
    );
  });
  it('refreshes on a signed, recent webhook only', () => {
    const ctx = contextFor(linear, { apiKey: 'k', webhookSecret: 's' }, NOW);
    const send = (timestamp: number, secret = 's') => {
      const json = { webhookTimestamp: timestamp };
      const raw = Buffer.from(JSON.stringify(json));
      const signature = createHmac('sha256', secret).update(raw).digest('hex');
      return linear.webhook!(
        ctx,
        { headers: { 'linear-signature': signature }, query: {}, raw, json },
        undefined,
      );
    };
    expect(send(NOW)).toBe('refresh');
    expect(() => send(NOW, 'wrong')).toThrow('signature');
    expect(() => send(NOW - 600_000)).toThrow('too old');
  });
});

describe('agent swarm', () => {
  it('joins tasks to agents, orders them, and drops old results', async () => {
    const at = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
    const task = (id: string, status: string, hours: number, more = {}) => ({
      id,
      status,
      createdAt: at(hours),
      lastUpdatedAt: at(hours),
      agentId: 'a1',
      ...more,
    });
    const server = await http((req) => {
      if (req.headers.authorization !== 'Bearer key') return { status: 401, body: {} };
      return req.url!.startsWith('/api/agents')
        ? { body: { agents: [{ id: 'a1', name: 'Coder', status: 'busy' }] } }
        : {
            body: {
              tasks: [
                task('1', 'completed', 1, { title: 'Done lately' }),
                task('2', 'completed', 99, { title: 'Done long ago' }),
                task('3', 'in_progress', 200, { taskPreview: '\n## Do the thing\nDetails' }),
                task('4', 'failed', 2, { title: 'Broke' }),
                task('5', 'pending', 1, { agentId: null, title: 'Next' }),
                task('6', 'brand_new_status', 1, { title: 'Odd' }),
              ],
            },
          };
    });
    const { items, meta } = await agentSwarm.poll!(
      contextFor(agentSwarm, { url: `${server.url}/`, apiKey: 'key' }, NOW),
    );
    expect(items.map((i) => [i.title, i.status, i.agent])).toEqual([
      ['Do the thing', 'RUNNING', 'Coder'],
      ['Broke', 'FAILED', 'Coder'],
      ['Next', 'QUEUED', '-'],
      ['Odd', 'BRAND_NEW_STATUS', 'Coder'],
      ['Done lately', 'DONE', 'Coder'],
    ]);
    expect(meta).toMatchObject({ running: 1, queued: 1, failed: 1, busy: 1 });
    await expect(agentSwarm.poll!(contextFor(agentSwarm, { url: server.url }, NOW))).rejects.toThrow(
      'answered 401',
    );
  });
});

describe('home assistant', () => {
  async function fakeHome(token = 'secret') {
    const server = await http(() => ({ body: '' }));
    const wss = new WebSocketServer({ server: server.server, path: '/api/websocket' });
    cleanup.push(() => {
      for (const c of wss.clients) c.terminate();
    });
    let push = (_id: string, _state: object | null) => {};
    wss.on('connection', (ws) => {
      const send = (m: object) => ws.send(JSON.stringify(m));
      send({ type: 'auth_required' });
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'auth') send({ type: m.access_token === token ? 'auth_ok' : 'auth_invalid' });
        if (m.type === 'subscribe_events') {
          push = (entity_id, new_state) =>
            send({ id: m.id, type: 'event', event: { data: { entity_id, new_state } } });
          send({ id: m.id, type: 'result', success: true, result: null });
        }
        if (m.type === 'get_states') {
          send({
            id: m.id,
            type: 'result',
            success: true,
            result: [
              {
                entity_id: 'lock.front',
                state: 'locked',
                attributes: { friendly_name: 'Front door' },
                last_changed: '2026-06-18T07:00:00Z',
              },
              { entity_id: 'light.other', state: 'on', attributes: {}, last_changed: '2026-06-18T07:00:00Z' },
            ],
          });
        }
      });
    });
    return { url: server.url, wss, push: (id: string, s: object | null) => push(id, s) };
  }
  const start = (config: object) => {
    const ctx = contextFor(homeAssistant, config);
    cleanup.push(() => ctx.abort.abort());
    const data: Dataset[] = [];
    const links: boolean[] = [];
    const done = homeAssistant.stream!({ ...ctx, emit: (d) => data.push(d), online: (up) => links.push(up) });
    return { ctx, data, links, done };
  };
  it('follows the chosen entities', async () => {
    const home = await fakeHome();
    const run = start({
      url: home.url,
      token: 'secret',
      entities: [{ id: 'lock.front', levels: 'locked=ok,*=warn' }, { id: 'sensor.gone' }],
    });
    await until(() => run.data[0]);
    expect(run.data[0]!.items).toMatchObject([
      { title: 'Front door', state: 'locked', level: 'ok', available: true },
      { title: 'sensor.gone', state: '-', level: 'off', available: false },
    ]);
    home.push('light.other', { entity_id: 'light.other', state: 'off', attributes: {} });
    home.push('lock.front', {
      entity_id: 'lock.front',
      state: 'unlocked',
      attributes: { friendly_name: 'Front door' },
      last_changed: '2026-06-18T08:00:00Z',
    });
    await until(() => run.data[1]);
    expect(run.data).toHaveLength(2);
    expect(run.data[1]!.items[0]).toMatchObject({ state: 'unlocked', level: 'warn' });
    for (const c of home.wss.clients) c.close();
    await expect(run.done).rejects.toThrow('closed the connection');
    expect(run.links.at(-1)).toBe(false);
  });
  it('reports a refused token', async () => {
    const home = await fakeHome();
    await expect(start({ url: home.url, token: 'nope' }).done).rejects.toThrow('refused the access token');
  });
  it('ends quietly when told to stop', async () => {
    const home = await fakeHome();
    const run = start({ url: home.url, token: 'secret' });
    await until(() => run.links.includes(true));
    run.ctx.abort.abort();
    await expect(run.done).resolves.toBeUndefined();
  });
});

describe('mqtt', () => {
  it('matches topics the way brokers do', () => {
    const yes = [
      ['a/b', 'a/b'],
      ['a/+', 'a/b'],
      ['a/#', 'a/b/c'],
      ['a/#', 'a'],
      ['#', 'a/b'],
      ['+/+', '/x'],
    ] as const;
    const no = [
      ['a/+', 'a/b/c'],
      ['a/b', 'a'],
      ['+', 'a/b'],
      ['#', '$SYS/x'],
      ['a/b/+', 'a/b'],
    ] as const;
    for (const [f, t] of yes) expect([f, t, topicMatches(f, t)]).toEqual([f, t, true]);
    for (const [f, t] of no) expect([f, t, topicMatches(f, t)]).toEqual([f, t, false]);
  });
  it('keeps the latest value per topic and notices the broker leaving', async () => {
    const broker = await Aedes.createBroker();
    const server = createServer(broker.handle);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const closeBroker = () => new Promise<void>((r) => broker.close(() => server.close(() => r())));
    const publish = (topic: string, payload: string, retain = false) =>
      new Promise<void>((resolve, reject) =>
        broker.publish(
          { cmd: 'publish', topic, payload: Buffer.from(payload), retain, qos: 0, dup: false } as never,
          (e?: Error | null) => (e ? reject(e) : resolve()),
        ),
      );
    await publish('home/garage/door', 'open', true);

    const ctx = contextFor(mqtt, {
      url: `mqtt://127.0.0.1:${(server.address() as { port: number }).port}`,
      topics: [
        { topic: 'home/+/door', levels: 'open=warn,*=ok' },
        { topic: 'ups', title: 'UPS', value: 'load.percent', unit: '%' },
      ],
    });
    cleanup.push(() => ctx.abort.abort());
    let last: Dataset | undefined;
    const links: boolean[] = [];
    const done = mqtt.stream!({
      ...ctx,
      emit: (d) => {
        last = d;
      },
      online: (up) => links.push(up),
    });
    done.catch(() => {});
    await until(() => last?.items.length === 1);
    expect(last!.items[0]).toMatchObject({ title: 'Door', value: 'open', level: 'warn' });
    await publish('ups', '{"load":{"percent":42}}');
    await until(() => last?.items.length === 2);
    expect(last!.items[1]).toMatchObject({ title: 'UPS', value: 42, unit: '%' });
    await publish('home/garage/door', '');
    await until(() => last?.items.length === 1);
    await closeBroker();
    await expect(done).rejects.toThrow('closed the connection');
    expect(links).toEqual([true, false]);
  });
});

describe('REST and webhooks', () => {
  it('sends what is configured and maps the answer', async () => {
    const server = await http((req, body) => ({
      body: { list: [{ name: req.headers['x-key'], sent: JSON.parse(body).q }] },
    }));
    const { items } = await rest.poll!(
      contextFor(rest, {
        url: server.url,
        method: 'POST',
        body: '{"q":1}',
        headers: { 'X-Key': 'abc' },
        itemsPath: 'list',
        fields: { title: '{{name}}!' },
      }),
    );
    expect(items).toEqual([{ name: 'abc', sent: 1, title: 'abc!' }]);
  });
  it('explains failures without repeating the address', async () => {
    const server = await http((req) =>
      req.url === '/slow?key=hunter2'
        ? undefined
        : req.url === '/html'
          ? { body: '<p>' }
          : { status: 503, body: {} },
    );
    const run = (path: string) =>
      rest.poll!(contextFor(rest, { url: server.url + path, timeoutMs: 250 })) as Promise<Dataset>;
    await expect(run('/x?key=hunter2')).rejects.toThrow(/^127\.0\.0\.1:\d+ answered 503$/);
    await expect(run('/slow?key=hunter2')).rejects.toThrow(
      /^127\.0\.0\.1:\d+ did not answer within 0\.25 s$/,
    );
    await expect(run('/html')).rejects.toThrow('did not send JSON');
    await expect(rest.poll!(contextFor(rest, { url: 'file:///etc/passwd' }))).rejects.toThrow(
      'not a valid http or https URL',
    );
  });

  const post = (
    config: object,
    json: unknown,
    headers: Record<string, string> = { 'x-webhook-token': 't' },
    current?: Dataset,
  ) =>
    webhook.webhook!(
      contextFor(webhook, config, NOW),
      { headers, query: {}, raw: Buffer.from(JSON.stringify(json)), json },
      current,
    ) as Dataset;
  it('turns away senders it cannot check', () => {
    expect(() => post({}, {})).toThrow('Set a token');
    expect(() => post({ token: 't' }, {}, {})).toThrow('missing or wrong');
    expect(() => post({ token: 't' }, {}, { authorization: 'Bearer x' })).toThrow('missing or wrong');
    expect(post({ token: 't' }, { a: 1 }, { authorization: 'Bearer t' }).items).toHaveLength(1);
    expect(() => post({ hmacSecret: 's' }, {}, { 'x-hub-signature-256': 'sha256=00' })).toThrow('signature');
  });
  it('replaces, appends and updates', () => {
    const current = {
      items: [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
      ],
    };
    const ids = (d: Dataset) => d.items.map((i) => `${i.id}${i.n}`);
    expect(ids(post({ token: 't' }, [{ id: 'c', n: 3 }], undefined, current))).toEqual(['c3']);
    expect(ids(post({ token: 't', mode: 'append', keep: 2 }, { id: 'c', n: 3 }, undefined, current))).toEqual(
      ['c3', 'a1'],
    );
    expect(ids(post({ token: 't', mode: 'upsert' }, { id: 'a', n: 9 }, undefined, current))).toEqual([
      'a9',
      'b2',
    ]);
    expect(() => post({ token: 't', mode: 'upsert' }, { n: 9 })).toThrow('need an id');
  });
  it('forgets old items', () => {
    const list = [
      { receivedAt: new Date(NOW - 5000).toISOString() },
      { receivedAt: new Date(NOW - 50_000).toISOString() },
    ];
    expect(expireItems(list, 10, NOW)).toHaveLength(1);
    expect(expireItems(list, 0, NOW)).toHaveLength(2);
  });
});
