import { getPath, type Item } from '@solari/core';
import { connect } from 'mqtt';
import { z } from 'zod';
import { defineProvider } from './provider.ts';
import { items, levelFor, levelsField, MAX_ITEMS, noise, titleCase } from './util.ts';

const topicSchema = z.object({
  topic: z.string().min(1).max(500).describe('May contain the wildcards + and #.'),
  title: z.string().max(60).optional().describe('Defaults to the last part of the topic.'),
  value: z.string().max(200).default('').describe('Path inside a JSON payload, such as battery.level.'),
  unit: z.string().max(10).default(''),
  levels: levelsField,
});

/** MQTT topic matching: + is one level, # is the rest. Wildcards do not match topics starting with $. */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  if (topic.startsWith('$') && (f[0] === '+' || f[0] === '#')) return false;
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length || (f[i] !== '+' && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}

export const mqtt = defineProvider({
  type: 'mqtt',
  name: 'MQTT',
  description: 'The latest value on each matching topic. Updates as messages arrive.',
  config: z.object({
    url: z.string().max(500).default('').describe('mqtt://, mqtts:// or ws:// address of the broker.'),
    username: z.string().max(200).default(''),
    password: z.string().max(200).default(''),
    topics: z.array(topicSchema).max(100).default([]),
  }),
  secrets: ['password'],
  fields: {
    topic: 'home/garage/door',
    title: 'Door',
    value: 'open',
    unit: '',
    payload: '{ ... }',
    receivedAt: '2026-06-18T07:00:00Z',
    level: 'warn',
  },
  defaults: { staleAfterSec: 120, expireAfterSec: 1800 },
  stream: ({ config, signal, emit, online, now }) =>
    new Promise((resolve, reject) => {
      if (!config.url) throw new Error('Add the address of the broker');
      if (config.topics.length === 0) throw new Error('Add at least one topic');
      const host = new URL(config.url).host;
      const latest = new Map<string, Item>();
      let queued: ReturnType<typeof setTimeout> | undefined;
      // SourceManager does the reconnecting, so that failures are reported and paced like all others.
      const client = connect(config.url, {
        reconnectPeriod: 0,
        connectTimeout: 10_000,
        keepalive: 30,
        ...(config.username ? { username: config.username, password: config.password } : {}),
      });
      const publish = () => {
        queued = undefined;
        emit(
          items(
            [...latest.values()].sort(
              (a, b) =>
                (a.order as number) - (b.order as number) || String(a.topic).localeCompare(String(b.topic)),
            ),
          ),
        );
      };
      const finish = (error?: Error) => {
        clearTimeout(queued);
        online(false);
        client.end(true);
        if (error && !signal.aborted) reject(error);
        else resolve();
      };
      signal.addEventListener('abort', () => finish(), { once: true });
      client.on('error', (error) =>
        finish(new Error(`${host}: ${(error as NodeJS.ErrnoException).code ?? error.message}`)),
      );
      client.on('close', () => finish(new Error(`${host} closed the connection`)));
      client.on('connect', () => {
        client.subscribe(
          config.topics.map((t) => t.topic),
          { qos: 0 },
          (error, granted) => {
            if (error) return finish(error);
            const refused = granted?.find((g) => g.qos > 2);
            if (refused) return finish(new Error(`${host} refused a subscription to ${refused.topic}`));
            online(true);
            // An empty list is an answer too: connected, and nothing has been published.
            queued ??= setTimeout(publish, 300);
          },
        );
      });
      client.on('message', (topic, payload) => {
        const order = config.topics.findIndex((t) => topicMatches(t.topic, topic));
        const rule = config.topics[order];
        if (!rule) return;
        const raw = payload.toString('utf8').slice(0, 10_000);
        // An empty retained message is how MQTT deletes a value.
        if (raw === '') latest.delete(topic);
        else {
          if (!latest.has(topic) && latest.size >= MAX_ITEMS) return;
          let json: unknown;
          try {
            json = JSON.parse(raw);
          } catch {
            json = undefined;
          }
          const value = rule.value
            ? getPath(json, rule.value)
            : typeof json === 'object' && json
              ? raw
              : (json ?? raw);
          latest.set(topic, {
            id: topic,
            topic,
            title: rule.title ?? titleCase(topic.split('/').at(-1)!),
            value: value ?? '',
            unit: rule.unit,
            payload: json ?? raw,
            receivedAt: new Date(now()).toISOString(),
            order,
            level: levelFor(value, rule.levels),
          });
        }
        queued ??= setTimeout(publish, 25);
      });
    }),
  mock: ({ now, config }) => {
    const bucket = Math.floor(now() / 8000);
    const topics = config.topics?.length
      ? config.topics
      : ['home/power/grid', 'home/power/solar', 'rack/ups/load', 'garden/soil/moisture'].map((topic) =>
          topicSchema.parse({ topic }),
        );
    return items(
      topics.map((t, order) => {
        const value = Math.round(noise(bucket * 3 + order) * 100);
        const topic = t.topic.replace(/[+#]/g, 'demo');
        return {
          id: topic,
          topic,
          title: t.title ?? titleCase(topic.split('/').at(-1)!),
          value,
          unit: t.unit,
          payload: value,
          order,
          receivedAt: new Date(bucket * 8000).toISOString(),
          level: levelFor(value, t.levels),
        };
      }),
    );
  },
});
