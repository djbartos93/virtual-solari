/** Time formatting and schedule evaluation. Everything takes an explicit `now` so it can be tested. */

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  /** 0 is Sunday. */
  weekday: number;
  hour: number;
  minute: number;
  second: number;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function isTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function zoned(ms: number, timezone?: string): ZonedParts {
  const key = timezone ?? '';
  let fmt = partsCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      ...(timezone ? { timeZone: timezone } : {}),
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'long',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    partsCache.set(key, fmt);
  }
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(ms)) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    weekday: WEEKDAYS.indexOf(out.weekday ?? ''),
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
  };
}

const two = (n: number) => String(n).padStart(2, '0');

/** Formats with tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A. Quote literals with []. */
export function formatDate(ms: number, format: string, timezone?: string): string {
  const p = zoned(ms, timezone);
  const h12 = p.hour % 12 || 12;
  return format.replace(
    /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|ss|A/g,
    (token, literal: string | undefined) => {
      if (literal !== undefined) return literal;
      switch (token) {
        case 'YYYY':
          return String(p.year);
        case 'YY':
          return two(p.year % 100);
        case 'MMMM':
          return MONTHS[p.month - 1]!;
        case 'MMM':
          return MONTHS[p.month - 1]!.slice(0, 3);
        case 'MM':
          return two(p.month);
        case 'M':
          return String(p.month);
        case 'dddd':
          return WEEKDAYS[p.weekday]!;
        case 'ddd':
          return WEEKDAYS[p.weekday]!.slice(0, 3);
        case 'DD':
          return two(p.day);
        case 'D':
          return String(p.day);
        case 'HH':
          return two(p.hour);
        case 'H':
          return String(p.hour);
        case 'hh':
          return two(h12);
        case 'h':
          return String(h12);
        case 'mm':
          return two(p.minute);
        case 'ss':
          return two(p.second);
        case 'A':
          return p.hour < 12 ? 'AM' : 'PM';
        default:
          return token;
      }
    },
  );
}

/** Accepts epoch milliseconds, epoch seconds, ISO strings and Date objects. */
export function toMillis(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim() !== '') {
    if (/^\d{10,13}$/.test(value)) return toMillis(Number(value));
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

/** "3M", "14H", "2D". The size of a gap without its direction. */
export function shortAge(target: number, now: number): string {
  const minutes = Math.round(Math.abs(target - now) / 60_000);
  if (minutes < 60) return `${minutes}M`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)}H` : `${Math.round(minutes / 1440)}D`;
}

/** "NOW", "IN 5 MIN", "2 H AGO". */
export function relativeTime(target: number, now: number): string {
  const diff = target - now;
  const minutes = Math.round(Math.abs(diff) / 60_000);
  if (minutes < 1) return 'NOW';
  const amount =
    minutes < 60
      ? `${minutes} MIN`
      : minutes < 48 * 60
        ? `${Math.round(minutes / 60)} H`
        : `${Math.round(minutes / 1440)} D`;
  return diff > 0 ? `IN ${amount}` : `${amount} AGO`;
}

/** "12D 04H", "04H 09M", "09M 30S". Zero once the target has passed. */
export function countdown(target: number, now: number): string {
  const s = Math.max(0, Math.floor((target - now) / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}D ${two(h)}H`;
  if (h > 0) return `${two(h)}H ${two(m)}M`;
  return `${two(m)}M ${two(s % 60)}S`;
}

export interface Schedule {
  days?: number[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
}

const clockMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

/**
 * Whether a schedule is in force. A window whose `to` is earlier than `from` runs past midnight and
 * belongs to the day it started on, so "Friday 22:00 to 02:00" covers early Saturday.
 */
export function scheduleActive(schedule: Schedule | undefined, now: number, timezone?: string): boolean {
  if (!schedule) return true;
  const start = schedule.start ? toMillis(schedule.start) : undefined;
  const end = schedule.end ? toMillis(schedule.end) : undefined;
  if (start !== undefined && now < start) return false;
  if (end !== undefined && now >= end) return false;

  const p = zoned(now, timezone);
  const minute = p.hour * 60 + p.minute;
  const from = schedule.from ? clockMinutes(schedule.from) : 0;
  const to = schedule.to ? clockMinutes(schedule.to) : 1440;
  const onDay = (weekday: number) => !schedule.days?.length || schedule.days.includes(weekday);

  if (from < to) return onDay(p.weekday) && minute >= from && minute < to;
  if (from === to) return onDay(p.weekday);
  return (onDay(p.weekday) && minute >= from) || (onDay((p.weekday + 6) % 7) && minute < to);
}
