import { describe, expect, it } from 'vitest';
import {
  CHARSETS,
  checkTemplate,
  chipChar,
  countdown,
  expandChips,
  formatDate,
  reelIndex,
  relativeTime,
  render,
  renderValue,
  resolveCharset,
  scheduleActive,
  toCells,
  toMillis,
} from '../src/index.ts';

const at = (iso: string) => Date.parse(iso);

describe('charsets', () => {
  it('starts every preset with a blank and has no duplicates', () => {
    for (const chars of Object.values(CHARSETS)) {
      expect(chars[0]).toBe(' ');
      expect(new Set(chars).size).toBe(chars.length);
    }
  });
  it('accepts literal characters, adding the blank', () => {
    expect(resolveCharset('ABBA')).toBe(' AB');
    expect(resolveCharset('A{red}')).toBe(` A${chipChar('red')}`);
  });
  it('finds the closest flap', () => {
    const { standard, european } = CHARSETS;
    expect(standard[reelIndex(standard, 'a')]).toBe('A');
    expect(standard[reelIndex(standard, 'ü')]).toBe('U');
    expect(european[reelIndex(european, 'ü')]).toBe('Ü');
    expect(standard[reelIndex(standard, '—')]).toBe('-');
    expect(standard[reelIndex(standard, '漢')]).toBe(' ');
  });
  it('keeps one cell per character', () => {
    expect(expandChips('{red}X{nope}')).toBe(`${chipChar('red')}X{nope}`);
    expect(toCells('HI 👋🏽 THERE')).toBe('HI  THERE');
    expect(toCells('e\u0301')).toBe('é');
    expect(toCells('a\tb\u0007c')).toBe('a b c');
  });
});

describe('templates', () => {
  const ctx = {
    now: at('2026-06-18T08:00:00Z'),
    timezone: 'Europe/Rome',
    item: { title: 'Rome', at: '2026-06-18T09:30:00Z', n: 81.26, nested: { a: [10, 20] }, zero: 0 },
    meta: { total: 4 },
  };
  it('reads items, nested paths and named scopes', () => {
    expect(render('{{title}} {{nested.a.1}} {{meta.total}} {{missing}}!', ctx)).toBe('Rome 20 4 !');
  });
  it('keeps colons in time formats', () => {
    expect(render('{{at | time}}', ctx)).toBe('11:30');
    expect(render('{{at | time:h:mm A}}', ctx)).toBe('11:30 AM');
    expect(render('{{at | date:ddd D MMM HH:mm}}', ctx)).toBe('Thu 18 Jun 11:30');
  });
  it('applies filters in order', () => {
    expect(render('{{n | round:1 | suffix:°}}', ctx)).toBe('81.3°');
    expect(render('{{title | upper | left:2}}', ctx)).toBe('RO');
    expect(render('{{missing | default:"a: b"}}', ctx)).toBe('a: b');
    expect(render('{{title | map:rome=ROMA,*=?}}', ctx)).toBe('ROMA');
    expect(render('{{missing | map:x=1,*=?}}', ctx)).toBe('?');
    expect(render('{{n | above:90=error,80=warn,0=ok}}', ctx)).toBe('warn');
    expect(render('{{missing | suffix:%}}', ctx)).toBe('');
    expect(render('{{at | relative}} {{at | relative:short}} {{at | minutes}}', ctx)).toBe('IN 2 H 2H 90');
  });
  it('keeps the type of a lone expression', () => {
    expect(renderValue('{{zero}}', ctx)).toBe(0);
    expect(renderValue('{{zero}} ', ctx)).toBe('0 ');
  });
  it('cannot reach the prototype', () => {
    expect(render('{{constructor.name}}{{title.length}}{{__proto__}}', ctx)).toBe('');
    expect(() => checkTemplate('{{a | constructor}}')).toThrow('Unknown template filter');
    expect(() => checkTemplate('{{a | shout}}')).toThrow('"shout"');
  });
});

describe('time', () => {
  it('formats in a zone and quotes literals', () => {
    expect(formatDate(at('2026-01-01T00:30:00Z'), 'YYYY-MM-DD HH:mm:ss', 'America/New_York')).toBe(
      '2025-12-31 19:30:00',
    );
    expect(formatDate(at('2026-01-01T00:30:00Z'), '[Day] D dddd', 'UTC')).toBe('Day 1 Thursday');
    expect(formatDate(at('2026-01-01T00:05:00Z'), 'h:mm A', 'UTC')).toBe('12:05 AM');
  });
  it('understands the usual ways to write a moment', () => {
    const ms = at('2026-06-18T08:00:00Z');
    for (const v of [ms, ms / 1000, String(ms), '2026-06-18T10:00:00+02:00', new Date(ms)])
      expect(toMillis(v)).toBe(ms);
    for (const v of ['', 'soon', null, undefined, {}]) expect(toMillis(v)).toBeUndefined();
  });
  it('describes distances', () => {
    expect(relativeTime(0, 10_000)).toBe('NOW');
    expect(relativeTime(300_000, 0)).toBe('IN 5 MIN');
    expect(relativeTime(0, 7_200_000)).toBe('2 H AGO');
    expect(countdown(90_061_000, 0)).toBe('1D 01H');
    expect(countdown(0, 5000)).toBe('00M 00S');
  });
});

describe('schedules', () => {
  const rome = 'Europe/Rome';
  it('is always on without a schedule', () => expect(scheduleActive(undefined, 0)).toBe(true));
  it('uses local time', () => {
    const s = { from: '09:00', to: '17:00' };
    expect(scheduleActive(s, at('2026-06-18T07:00:00Z'), rome)).toBe(true);
    expect(scheduleActive(s, at('2026-06-18T06:59:59Z'), rome)).toBe(false);
    expect(scheduleActive(s, at('2026-06-18T15:00:00Z'), rome)).toBe(false);
  });
  it('gives a window past midnight to the day it began', () => {
    const friday = { days: [5], from: '22:00', to: '02:00' };
    expect(scheduleActive(friday, at('2026-06-19T21:00:00Z'), rome)).toBe(true); // Friday 23:00
    expect(scheduleActive(friday, at('2026-06-19T23:30:00Z'), rome)).toBe(true); // Saturday 01:30
    expect(scheduleActive(friday, at('2026-06-18T23:30:00Z'), rome)).toBe(false); // Friday 01:30
  });
  it('respects start and end', () => {
    const s = { start: '2026-06-18T00:00:00Z', end: '2026-06-19T00:00:00Z' };
    expect(scheduleActive(s, at('2026-06-18T00:00:00Z'))).toBe(true);
    expect(scheduleActive(s, at('2026-06-19T00:00:00Z'))).toBe(false);
  });
});
