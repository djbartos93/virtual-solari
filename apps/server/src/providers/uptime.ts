import { connect } from 'node:net';
import type { Item } from '@solari/core';
import { z } from 'zod';
import { HttpError, requestJson, requestText } from '../http.ts';
import { defineProvider } from './provider.ts';
import { items, LEVEL_RANK, noise } from './util.ts';

const summary = (list: Item[]) => ({
  up: list.filter((i) => i.status === 'UP' || i.status === 'SLOW').length,
  down: list.filter((i) => i.status === 'DOWN').length,
  total: list.length,
});

const ranked = (list: Item[]) => {
  const sorted = list
    .map((item, order) => ({ ...item, rank: LEVEL_RANK[String(item.level)]! * 1000 + order }))
    .sort((a, b) => a.rank - b.rank);
  return items(sorted, summary(sorted));
};

function checkTcp(host: string, port: number, timeoutMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, signal });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.destroy();
      resolve();
    });
    socket.once('timeout', () => socket.destroy(new Error('No answer in time')));
    socket.once('error', reject);
  });
}

export const uptime = defineProvider({
  type: 'uptime',
  name: 'Service checks',
  description: 'Checks web addresses and TCP ports from this server and times them.',
  config: z.object({
    targets: z
      .array(
        z.object({
          title: z.string().min(1).max(60),
          url: z.string().max(2000).describe('http://, https:// or tcp://host:port'),
          expect: z
            .number()
            .int()
            .min(100)
            .max(599)
            .optional()
            .describe('Exact status to expect. Default is any 2xx or 3xx.'),
          slowMs: z.number().int().min(1).default(1000).describe('Slower than this shows as SLOW.'),
        }),
      )
      .max(100)
      .default([]),
    timeoutMs: z.number().int().min(200).max(60_000).default(5000),
  }),
  secrets: [],
  fields: { title: 'Git', status: 'UP, SLOW or DOWN', latencyMs: '38', error: '', level: 'ok', rank: '4000' },
  defaults: { refreshSec: 30 },
  poll: async ({ config, signal }) =>
    ranked(
      await Promise.all(
        config.targets.map(async (target): Promise<Item> => {
          const started = performance.now();
          try {
            const url = new URL(target.url);
            if (url.protocol === 'tcp:')
              await checkTcp(url.hostname, Number(url.port), config.timeoutMs, signal);
            else {
              const status = await requestText(target.url, { signal, timeoutMs: config.timeoutMs }).then(
                (r) => r.status,
                (error) => {
                  if (error instanceof HttpError) return error.status;
                  throw error;
                },
              );
              if (target.expect ? status !== target.expect : status >= 400)
                throw new Error(`Answered ${status}`);
            }
            const latencyMs = Math.round(performance.now() - started);
            const slow = latencyMs > target.slowMs;
            return {
              id: target.title,
              title: target.title,
              status: slow ? 'SLOW' : 'UP',
              level: slow ? 'warn' : 'ok',
              latencyMs,
              error: '',
            };
          } catch (error) {
            // A stopped poll says nothing about the service.
            if (signal.aborted) throw error;
            return {
              id: target.title,
              title: target.title,
              status: 'DOWN',
              level: 'error',
              latencyMs: '',
              error: (error as Error).message,
            };
          }
        }),
      ),
    ),
  mock: ({ now }) => {
    const bucket = Math.floor(now() / 20_000);
    const names = [
      'Gateway',
      'DNS primary',
      'DNS backup',
      'NAS',
      'Media server',
      'Git',
      'Photo library',
      'Home automation',
      'Backup target',
      'Metrics',
      'Mail relay',
      'Reverse proxy',
    ];
    return ranked(
      names.map((title, i) => {
        // Faults last a few minutes and come and go one service at a time.
        const trouble = noise(Math.floor(bucket / 9) * 31 + i);
        const status =
          trouble > 0.95
            ? 'DOWN'
            : trouble > 0.88
              ? 'SLOW'
              : title === 'Backup target' && trouble > 0.6
                ? 'MAINT'
                : 'UP';
        const base = 2 + noise(i + 400) * 60;
        const latency = Math.round(
          base * (0.85 + noise(bucket * 17 + i) * 0.35) + (status === 'SLOW' ? 900 : 0),
        );
        return {
          id: title,
          title,
          status,
          level: { DOWN: 'error', SLOW: 'warn', MAINT: 'info', UP: 'ok' }[status],
          latencyMs: status === 'DOWN' || status === 'MAINT' ? '' : latency,
          error: '',
        };
      }),
    );
  },
});

interface KumaPage {
  publicGroupList: { name: string; monitorList: { id: number; name: string }[] }[];
}
interface KumaBeats {
  heartbeatList: Record<string, { status: number; ping: number | null; time: string }[]>;
  uptimeList: Record<string, number>;
}
const KUMA_STATUS: Record<number, [string, string]> = {
  0: ['DOWN', 'error'],
  1: ['UP', 'ok'],
  2: ['PENDING', 'warn'],
  3: ['MAINT', 'info'],
};

export const uptimeKuma = defineProvider({
  type: 'uptime-kuma',
  name: 'Uptime Kuma',
  description: 'Monitors on a published Uptime Kuma status page.',
  config: z.object({
    url: z.string().max(500).describe('Address of Uptime Kuma, such as http://kuma.lan:3001'),
    slug: z
      .string()
      .regex(/^[\w-]+$/)
      .default('default')
      .describe('Name of the status page, the last part of its address.'),
  }),
  fields: {
    title: 'Git',
    group: 'Core',
    status: 'UP, DOWN, PENDING or MAINT',
    latencyMs: '38',
    uptime: '99.9',
    level: 'ok',
    rank: '4000',
  },
  defaults: { refreshSec: 30 },
  poll: async ({ config, signal }) => {
    const base = config.url.replace(/\/+$/, '');
    const [page, beats] = await Promise.all([
      requestJson<KumaPage>(`${base}/api/status-page/${config.slug}`, { signal }),
      requestJson<KumaBeats>(`${base}/api/status-page/heartbeat/${config.slug}`, { signal }),
    ]);
    return ranked(
      page.publicGroupList.flatMap((group) =>
        group.monitorList.map((monitor): Item => {
          const beat = beats.heartbeatList[monitor.id]?.at(-1);
          const [status, level] = beat
            ? (KUMA_STATUS[beat.status] ?? ['PENDING', 'warn'])
            : ['PENDING', 'off'];
          const uptime = beats.uptimeList[`${monitor.id}_24`];
          return {
            id: String(monitor.id),
            title: monitor.name,
            group: group.name,
            status,
            level,
            latencyMs: beat?.ping ?? '',
            uptime: uptime === undefined ? '' : (uptime * 100).toFixed(1),
          };
        }),
      ),
    );
  },
  mock(ctx) {
    return uptime.mock!({ ...ctx, config: { targets: [], timeoutMs: 1 } });
  },
});
