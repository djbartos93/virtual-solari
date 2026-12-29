import { z } from 'zod';
import { requestJson } from '../../apps/server/src/http.ts';
import { defineProvider } from '../../apps/server/src/providers/provider.ts';
import { items } from '../../apps/server/src/providers/util.ts';

interface Job {
  id: number;
  file: string;
  progress: number;
  state: 'printing' | 'paused' | 'failed' | 'done';
  finishesAt?: string;
}

const LEVEL: Record<Job['state'], string> = { printing: 'info', paused: 'warn', failed: 'error', done: 'ok' };

const translate = (jobs: Job[]) =>
  items(
    jobs.map((job) => ({
      id: job.id,
      title: job.file.replace(/\.gcode$/, ''),
      percent: Math.round(job.progress * 100),
      state: job.state.toUpperCase(),
      end: job.finishesAt,
      level: LEVEL[job.state] ?? 'warn',
    })),
    { printing: jobs.filter((job) => job.state === 'printing').length },
  );

/** The example from docs/providers.md: an imaginary 3D printer with a small HTTP API. */
export const printer = defineProvider({
  type: 'printer',
  name: '3D printer',
  description: 'Shows the print queue.',
  config: z.object({
    url: z.string().max(500).default('').describe('Address of the printer, such as http://printer.lan'),
    apiKey: z.string().max(200).default(''),
  }),
  secrets: ['apiKey'],
  fields: { title: 'bracket', percent: '42', state: 'PRINTING', end: '2026-06-18T09:30:00Z', level: 'info' },
  defaults: { refreshSec: 15 },
  poll: async ({ config, signal }) =>
    translate(
      await requestJson<Job[]>(new URL('/api/jobs', config.url).href, {
        signal,
        headers: { 'X-Api-Key': config.apiKey },
      }),
    ),
  mock: ({ now }) => {
    const progress = (now() % 600_000) / 600_000;
    return translate([
      {
        id: 1,
        file: 'bracket.gcode',
        progress,
        state: 'printing',
        finishesAt: new Date(now() + (1 - progress) * 600_000).toISOString(),
      },
      { id: 2, file: 'hinge.gcode', progress: 0.3, state: 'paused' },
    ]);
  },
});
