import type { Item } from '@solari/core';
import WebSocket from 'ws';
import { z } from 'zod';
import { defineProvider } from './provider.ts';
import { items, levelFor, levelsField, noise } from './util.ts';

interface State {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
}

const entitySchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, 'Use an entity id such as sensor.living_room_temperature'),
  title: z.string().max(60).optional().describe('Defaults to the friendly name.'),
  unit: z.string().max(10).optional().describe('Defaults to the unit from Home Assistant.'),
  levels: levelsField,
});

const toItem = (entity: z.infer<typeof entitySchema>, state: State | undefined, order: number): Item => {
  const missing = !state || state.state === 'unavailable' || state.state === 'unknown';
  return {
    id: entity.id,
    title: entity.title ?? String(state?.attributes.friendly_name ?? entity.id),
    state: missing ? '-' : state.state,
    unit: missing ? '' : (entity.unit ?? String(state.attributes.unit_of_measurement ?? '')),
    changedAt: state?.last_changed ?? '',
    attributes: state?.attributes ?? {},
    available: !missing,
    // Left out when no rule matches, so lamps stay dark and text keeps its normal colour.
    ...(missing ? { level: 'off' } : { level: levelFor(state.state, entity.levels) }),
    order,
  };
};

export const homeAssistant = defineProvider({
  type: 'home-assistant',
  name: 'Home Assistant',
  description: 'Entity states over the Home Assistant WebSocket API. Changes appear as they happen.',
  config: z.object({
    url: z
      .string()
      .max(500)
      .default('')
      .describe('Address of Home Assistant, such as http://homeassistant.local:8123'),
    token: z.string().max(500).default('').describe('Long-lived access token.'),
    entities: z.array(entitySchema).max(200).default([]),
  }),
  secrets: ['token'],
  fields: {
    id: 'sensor.living_room_temperature',
    title: 'Living room',
    state: '21.4',
    unit: '°C',
    changedAt: '2026-06-18T07:00:00Z',
    level: 'ok',
    'attributes.battery': '80',
  },
  defaults: { staleAfterSec: 120, expireAfterSec: 1800 },
  stream: ({ config, signal, emit, online }) =>
    new Promise((resolve, reject) => {
      if (!config.url || !config.token) throw new Error('Add the address and an access token');
      const url = new URL(config.url);
      if (!/^https?:$/.test(url.protocol)) throw new Error('The address must start with http:// or https://');
      url.protocol = url.protocol.replace('http', 'ws');
      url.pathname = `${url.pathname.replace(/\/$/, '')}/api/websocket`;
      const socket = new WebSocket(url, { handshakeTimeout: 10_000, maxPayload: 32 * 1024 * 1024 });
      const wanted = new Map(config.entities.map((e, i) => [e.id, { entity: e, order: i }]));
      const states = new Map<string, State>();
      let nextId = 1;
      let alive = true;
      let queued: ReturnType<typeof setTimeout> | undefined;

      const publish = () => {
        clearTimeout(queued);
        queued = undefined;
        emit(items(config.entities.map((e, i) => toItem(e, states.get(e.id), i))));
      };
      const finish = (error?: Error) => {
        clearInterval(ping);
        clearTimeout(queued);
        online(false);
        socket.terminate();
        if (error && !signal.aborted) reject(error);
        else resolve();
      };
      // Home Assistant can disappear without closing the connection, for example when its host loses power.
      const ping = setInterval(() => {
        if (!alive) return finish(new Error('Home Assistant stopped answering'));
        alive = false;
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: nextId++, type: 'ping' }));
      }, 20_000);
      signal.addEventListener('abort', () => finish(), { once: true });
      socket.on('error', (error) =>
        finish(
          new Error(
            `Could not reach ${url.host} (${(error as NodeJS.ErrnoException).code ?? error.message})`,
          ),
        ),
      );
      socket.on('close', () => finish(new Error('Home Assistant closed the connection')));

      let statesRequest = 0;
      socket.on('message', (raw) => {
        alive = true;
        let message: any;
        try {
          message = JSON.parse(String(raw));
        } catch {
          return finish(new Error('Home Assistant sent something that is not JSON'));
        }
        if (message.type === 'auth_required')
          socket.send(JSON.stringify({ type: 'auth', access_token: config.token }));
        else if (message.type === 'auth_invalid')
          finish(new Error('Home Assistant refused the access token'));
        else if (message.type === 'auth_ok') {
          // Subscribe first. Asking for the states first would leave a gap where a change goes unnoticed.
          socket.send(
            JSON.stringify({ id: nextId++, type: 'subscribe_events', event_type: 'state_changed' }),
          );
          statesRequest = nextId++;
          socket.send(JSON.stringify({ id: statesRequest, type: 'get_states' }));
        } else if (message.type === 'result' && !message.success) {
          finish(new Error(`Home Assistant: ${message.error?.message ?? 'request failed'}`));
        } else if (message.type === 'result' && message.id === statesRequest) {
          for (const state of message.result as State[]) {
            if (!wanted.has(state.entity_id)) continue;
            const known = states.get(state.entity_id);
            if (!known || known.last_changed < state.last_changed) states.set(state.entity_id, state);
          }
          online(true);
          publish();
        } else if (message.type === 'event') {
          const { entity_id, new_state } = message.event?.data ?? {};
          if (!wanted.has(entity_id)) return;
          if (new_state) states.set(entity_id, new_state);
          else states.delete(entity_id);
          // Several entities of one device usually change together.
          queued ??= setTimeout(publish, 25);
        }
      });
    }),
  mock: ({ now }) => {
    const t = now();
    const slow = Math.floor(t / 45_000);
    const n = (seed: number, base: number, spread: number, digits = 1) =>
      (base + (noise(slow * 11 + seed) - 0.5) * spread).toFixed(digits);
    const garage = noise(Math.floor(t / 120_000)) > 0.7;
    const washing = noise(Math.floor(t / 200_000) + 8) > 0.5;
    const rows: [string, string, string, string?][] = [
      ['Living room', n(1, 21.4, 1), '°C'],
      ['Humidity', n(2, 48, 6, 0), '%'],
      ['Front door', noise(slow + 3) > 0.85 ? 'open' : 'locked', ''],
      ['Garage', garage ? 'open' : 'closed', '', garage ? 'warn' : undefined],
      ['Solar', n(4, 3.2, 1.4), 'kW'],
      ['Battery', n(5, 87, 4, 0), '%'],
      ['Washer', washing ? 'running' : 'done', '', washing ? 'info' : 'ok'],
      ['Rack', n(6, 31.8, 2), '°C'],
    ];
    return items(
      rows.map(([title, state, unit, level], order) => ({
        id: `sensor.${title.toLowerCase().replace(' ', '_')}`,
        title,
        state,
        unit,
        available: true,
        order,
        ...(level ? { level } : {}),
        changedAt: new Date(slow * 45_000).toISOString(),
      })),
    );
  },
});
