import { LevelSchema, toMillis, zoned } from '@solari/core';
import { z } from 'zod';
import { defineProvider } from './provider.ts';
import { items } from './util.ts';

export const staticText = defineProvider({
  type: 'static',
  name: 'Fixed text',
  description: 'Lines you type in. Good for notices that hardly ever change.',
  config: z.object({
    lines: z
      .array(z.object({ text: z.string().max(500), level: LevelSchema.default('info') }))
      .max(200)
      .default([]),
  }),
  fields: { text: 'Quiet hours after 22:00', level: 'info' },
  defaults: { refreshSec: 3600 },
  poll: ({ config }) => items(config.lines.map((line, i) => ({ id: String(i), ...line }))),
});

export const messages = defineProvider({
  type: 'messages',
  name: 'Messages',
  description: 'The messages from the Messages page whose schedule is active now.',
  config: z.object({}),
  fields: { text: 'Bins out tonight', level: 'info', priority: '50' },
  stream: (ctx) =>
    new Promise((resolve) => {
      let last = '';
      const publish = () => {
        const list = ctx.host
          .activeMessages()
          .sort((a, b) => b.priority - a.priority)
          .map(({ id, text, level, priority, boards }) => ({
            id,
            text,
            level,
            priority,
            onlyBoards: boards,
          }));
        const next = JSON.stringify(list);
        if (next !== last) ctx.emit(items(list));
        last = next;
      };
      ctx.online(true);
      publish();
      const off = ctx.host.onMessages(publish);
      // Schedules start and end without anything else happening.
      const timer = setInterval(publish, 1000);
      ctx.signal.addEventListener('abort', () => {
        off();
        clearInterval(timer);
        resolve();
      });
    }),
});

const MINUTE = 60_000;
const DAY = 86_400_000;

/** The next time a yearly MM-DD comes round, at midnight in the time zone. Today counts. */
function nextYearly(monthDay: string, now: number, timezone: string): number {
  const [month, day] = monthDay.split('-').map(Number) as [number, number];
  const today = zoned(now, timezone);
  const passed = month < today.month || (month === today.month && day < today.day);
  return localTime(today.year + (passed ? 1 : 0), month, day, 0, 0, timezone);
}

/** Epoch milliseconds of a wall clock time in a zone. Corrects twice, to land right around DST changes. */
export function localTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = zoned(guess, timezone);
    guess += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return guess;
}

export const countdown = defineProvider({
  type: 'countdown',
  name: 'Countdown',
  description: 'Days, hours and minutes until dates you choose.',
  config: z.object({
    events: z
      .array(
        z.object({
          title: z.string().min(1).max(100),
          date: z
            .string()
            .regex(
              /^(\d{2}-\d{2}|\d{4}-\d{2}-\d{2}([T ].+)?)$/,
              'Use MM-DD for every year, or a full date and time',
            )
            .describe('MM-DD repeats every year. Or a full date, such as 2027-03-14T18:00:00+01:00.'),
        }),
      )
      .max(100)
      .default([]),
    keepPassed: z.boolean().default(false).describe('Keep one-off events after their date.'),
  }),
  fields: { title: 'Lisbon', target: '2026-07-11T00:00:00Z', days: '23', level: 'info' },
  defaults: { refreshSec: 30 },
  poll: ({ config, now, host }) => {
    const t = now();
    const list = config.events.flatMap((event, i) => {
      const day = /^\d{4}-(\d{2})-(\d{2})$/.exec(event.date);
      const target = /^\d{2}-\d{2}$/.test(event.date)
        ? nextYearly(event.date, t, host.timezone)
        : day
          ? localTime(Number(event.date.slice(0, 4)), Number(day[1]), Number(day[2]), 0, 0, host.timezone)
          : toMillis(event.date);
      if (target === undefined || (target < t - DAY && !config.keepPassed)) return [];
      const days = Math.max(0, Math.ceil((target - t) / DAY));
      return [
        {
          id: String(i),
          title: event.title,
          target: new Date(target).toISOString(),
          days,
          level: days <= 1 ? 'warn' : 'info',
        },
      ];
    });
    return items(list.sort((a, b) => a.target.localeCompare(b.target)));
  },
});

const windowSchema = z.object({
  title: z.string().min(1).max(100),
  system: z.string().max(100).optional(),
  start: z.string().optional().describe('One-off start, as an ISO date and time.'),
  days: z
    .array(z.number().int().min(0).max(6))
    .optional()
    .describe('Weekly, 0 is Sunday. Use together with time.'),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  durationMin: z.number().int().min(1).max(20160).default(60),
});

export const maintenance = defineProvider({
  type: 'maintenance',
  name: 'Maintenance windows',
  description: 'One-off and weekly maintenance windows, with whether each is upcoming, active or done.',
  config: z.object({
    windows: z.array(windowSchema).max(200).default([]),
    aheadDays: z.number().int().min(1).max(365).default(14).describe('How far ahead to list.'),
  }),
  fields: {
    title: 'Storage scrub',
    system: 'NAS',
    start: '2026-06-21T02:00:00Z',
    end: '2026-06-21T06:00:00Z',
    state: 'UPCOMING',
    level: 'info',
  },
  defaults: { refreshSec: 15 },
  poll: ({ config, now, host }) => {
    const t = now();
    const list = config.windows.flatMap((w, i) => {
      const starts: number[] = [];
      if (w.start) starts.push(toMillis(w.start) ?? Number.NaN);
      else if (w.time) {
        const [hour, minute] = w.time.split(':').map(Number) as [number, number];
        for (let offset = -14; offset <= config.aheadDays; offset++) {
          const day = zoned(t + offset * DAY, host.timezone);
          if (w.days?.length && !w.days.includes(day.weekday)) continue;
          starts.push(localTime(day.year, day.month, day.day, hour, minute, host.timezone));
        }
      }
      const length = w.durationMin * MINUTE;
      return starts
        .filter((s) => s + length > t - 2 * 60 * MINUTE && s < t + config.aheadDays * DAY)
        .map((s) => {
          const state = t < s ? 'UPCOMING' : t < s + length ? 'ACTIVE' : 'DONE';
          return {
            id: `${i}-${s}`,
            title: w.title,
            system: w.system ?? '',
            start: new Date(s).toISOString(),
            end: new Date(s + length).toISOString(),
            state,
            level: state === 'ACTIVE' ? 'warn' : state === 'UPCOMING' ? 'info' : 'off',
          };
        });
    });
    list.sort((a, b) => a.start.localeCompare(b.start));
    return items(list, { active: list.filter((w) => w.state === 'ACTIVE').length });
  },
});
