import type { Item } from '@solari/core';
import ical, { type VEvent } from 'node-ical';
import { z } from 'zod';
import { requestText } from '../http.ts';
import { defineProvider } from './provider.ts';
import { localTime } from './simple.ts';
import { items } from './util.ts';

const DAY = 86_400_000;

const plain = (v: unknown): string =>
  v && typeof v === 'object' && 'val' in v ? String((v as { val: unknown }).val) : String(v ?? '');

/** Adds what a board wants to know: is it over, on now, next, or later. */
function annotate(
  events: {
    title: string;
    start: number;
    end: number;
    allDay: boolean;
    location: string;
    calendar: string;
  }[],
  now: number,
): Item[] {
  const sorted = events.sort((a, b) => a.start - b.start);
  const next = sorted.find((e) => e.start > now && !e.allDay);
  return sorted.map((e, i) => {
    const state = e.end <= now ? 'PAST' : e.start <= now ? 'NOW' : e === next ? 'NEXT' : 'LATER';
    return {
      id: `${i}-${e.start}`,
      title: e.title,
      start: new Date(e.start).toISOString(),
      end: new Date(e.end).toISOString(),
      allDay: e.allDay,
      location: e.location,
      calendar: e.calendar,
      state,
      level: state === 'NOW' ? 'ok' : state === 'NEXT' ? 'warn' : state === 'PAST' ? 'off' : 'info',
    };
  });
}

export function parseCalendar(text: string, calendar: string, from: number, to: number, timezone: string) {
  if (!text.includes('BEGIN:VCALENDAR'))
    throw new Error('The calendar address did not return an iCalendar file');
  const found: Parameters<typeof annotate>[0] = [];
  for (const component of Object.values(ical.sync.parseICS(text))) {
    if (component?.type !== 'VEVENT') continue;
    const event = component as VEvent;
    if (event.status === 'CANCELLED') continue;
    for (const instance of ical.expandRecurringEvent(event, {
      from: new Date(from),
      to: new Date(to),
      expandOngoing: true,
    })) {
      if (instance.event.status === 'CANCELLED') continue;
      let start = instance.start.getTime();
      let end = instance.end.getTime();
      if (instance.isFullDay) {
        // Dates without a time come back in the time zone of the process. Move them to ours.
        const local = (d: Date) => localTime(d.getFullYear(), d.getMonth() + 1, d.getDate(), 0, 0, timezone);
        start = local(instance.start);
        end = Math.max(local(instance.end), start + 23 * 3_600_000);
      }
      if (end < from || start > to) continue;
      found.push({
        title: plain(instance.summary) || 'Busy',
        start,
        end,
        allDay: instance.isFullDay,
        location: plain(instance.event.location),
        calendar,
      });
    }
  }
  return found;
}

export const calendar = defineProvider({
  type: 'calendar',
  name: 'Calendar',
  description:
    'Events from iCalendar links, including repeating ones. Google, Outlook, iCloud, Nextcloud and others.',
  config: z.object({
    urls: z
      .array(z.string().max(2000))
      .max(20)
      .default([])
      .describe('Private iCalendar (.ics) addresses. Treated as secrets.'),
    days: z.number().int().min(1).max(90).default(2).describe('How many days ahead to read.'),
    includeAllDay: z.boolean().default(true),
  }),
  secrets: ['urls.*'],
  fields: {
    title: 'Dentist',
    start: '2026-06-18T09:30:00Z',
    end: '2026-06-18T10:00:00Z',
    location: 'Via Roma 4',
    allDay: 'false',
    state: 'NOW, NEXT, LATER or PAST',
    level: 'warn',
  },
  defaults: { refreshSec: 300, staleAfterSec: 3600, expireAfterSec: 86_400 },
  poll: async ({ config, signal, now, host }) => {
    if (config.urls.length === 0) throw new Error('Add at least one calendar address');
    const t = now();
    const results = await Promise.all(
      config.urls.map(async (url, i) => {
        const { body } = await requestText(url.replace(/^webcal:/, 'https:'), { signal, timeoutMs: 20_000 });
        return parseCalendar(body, String(i + 1), t - DAY / 2, t + config.days * DAY, host.timezone);
      }),
    );
    return items(
      annotate(
        results.flat().filter((e) => config.includeAllDay || !e.allDay),
        t,
      ),
    );
  },
  mock: ({ now }) => {
    const t = now();
    const hour = Math.floor(t / 3_600_000) * 3_600_000;
    const titles = [
      'Standup',
      'Dentist, Dr. Müller',
      'Lunch with Marta',
      'Roadmap review',
      'Collect bicycle',
      'Choir practice',
    ];
    return items(
      annotate(
        titles.map((title, i) => {
          const start = hour + [0.75, 2, 4.5, 6, 8.5, 10][i]! * 3_600_000;
          return { title, start, end: start + 45 * 60_000, allDay: false, location: '', calendar: 'mock' };
        }),
        t,
      ),
    );
  },
});
