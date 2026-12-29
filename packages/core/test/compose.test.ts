import { describe, expect, it } from 'vitest';
import {
  announcementArea,
  type Board,
  type BoardInput,
  BoardSchema,
  buildLayout,
  compose,
  type Dataset,
  INK_ON_COLOR,
  MessageSchema,
  type SourceHealth,
  type SourceState,
  targetFor,
  withClocks,
  wrapText,
} from '../src/index.ts';
import { TEMPLATES } from '../src/templates/index.ts';

const NOW = Date.parse('2026-06-18T08:00:00Z');
const board = (input: Partial<BoardInput>): Board =>
  BoardSchema.parse({
    id: 'b',
    name: 'B',
    timezone: 'UTC',
    hardware: { cols: 12, rows: 4 },
    pages: [{ id: 'p' }],
    ...input,
  });
const page = (...regions: object[]) => ({ pages: [{ id: 'p', regions }] }) as Partial<BoardInput>;
const source = (items: Dataset['items'], health: SourceHealth = 'live'): SourceState => ({
  health,
  data: { items },
  updatedAt: NOW,
});
const show = (b: Board, sources: Record<string, SourceState> = {}, messages: object[] = [], now = NOW) =>
  compose({
    board: b,
    sources: new Map(Object.entries(sources)),
    messages: messages.map((m) => MessageSchema.parse(m)),
    now,
  });

describe('text regions', () => {
  it('aligns, wraps and never writes outside its area', () => {
    const f = show(
      board(
        page({ type: 'text', row: 1, col: 2, rows: 2, cols: 6, text: 'one two three four', align: 'right' }),
      ),
    );
    expect(f.text).toEqual([' '.repeat(12), '     one    ', '     two    ', ' '.repeat(12)]);
  });
  it('breaks words that are longer than a line', () => {
    expect(wrapText('ABCDEFGH IJ', 5)).toEqual(['ABCDE', 'FGH', 'IJ']);
    expect(wrapText('', 5)).toEqual(['']);
  });
  it('takes turns with items', () => {
    const b = board(
      page({ type: 'text', row: 0, col: 0, cols: 5, source: 's', text: '{{n}}', rotateSec: 10 }),
    );
    const items = [{ n: 'A' }, { n: 'B' }];
    const first = show(b, { s: source(items) }).text[0];
    expect(show(b, { s: source(items) }, [], NOW + 10_000).text[0]).not.toBe(first);
    expect(show(b, { s: source(items) }, [], NOW + 20_000).text[0]).toBe(first);
  });
  it('clips regions that hang over the edge', () => {
    const f = show(board(page({ type: 'text', row: 3, col: 10, rows: 5, cols: 9, text: 'ABCDEFGHI X' })));
    expect(f.text[3]).toBe('          AB');
    expect(f.text).toHaveLength(4);
  });
});

describe('tables', () => {
  const table = {
    type: 'table',
    row: 0,
    col: 0,
    rows: 2,
    cols: 12,
    source: 's',
    pageSec: 10,
    sort: { by: 'n' },
    columns: [
      { template: '{{t}}', cols: 6 },
      { template: '{{n}}', cols: 3, align: 'right', ink: '{{level}}' },
      { template: '{{level}}', cols: 1, as: 'lamp' },
    ],
  };
  const items = [
    { t: 'c', n: 10 },
    { t: 'a', n: 2, level: 'error' },
    { t: 'b', n: 9 },
  ];
  it('sorts numbers as numbers and turns pages', () => {
    const start = 1_000_000_000_000;
    const f = show(board(page(table)), { s: source(items) }, [], start);
    expect(f.text.slice(0, 2)).toEqual(['a        2  ', 'b        9  ']);
    expect(f.ink[0]).toBe('000000044400'.slice(0, 7) + '44400'.slice(0, 5));
    expect(f.lamps).toContainEqual({ row: 0, col: 11, level: 'error' });
    const next = show(board(page(table)), { s: source(items) }, [], start + 10_000);
    expect(next.text.slice(0, 2)).toEqual(['c       10  ', ' '.repeat(12)]);
  });
  it('filters', () => {
    const f = show(
      board(
        page({
          ...table,
          where: [
            { field: 'n', op: 'gt', value: 5 },
            { field: 't', op: 'ne', value: 'c' },
          ],
        }),
      ),
      { s: source(items) },
    );
    expect(f.text[0]!.trim()).toMatch(/^b/);
    expect(f.text[1]!.trim()).toBe('');
  });
  it.each([
    ['live', 'a'],
    ['stale', 'a'],
    ['expired', 'NO SIGNAL'],
    ['starting', ''],
    ['disabled', 'NO SIGNAL'],
  ] as const)('when the source is %s', (health, expected) => {
    expect(
      show(board(page(table)), { s: source(items, health) })
        .text[0]!.trim()
        .split(/ {2,}/)[0],
    ).toBe(expected);
  });
  it('says so when the source does not exist, and when it is empty', () => {
    expect(show(board(page(table))).text[0]!.trim()).toBe('NO SIGNAL');
    expect(show(board(page({ ...table, emptyText: 'NONE' })), { s: source([]) }).text[0]!.trim()).toBe(
      'NONE',
    );
  });
  it('leaves out items meant for other boards', () => {
    const f = show(board(page(table)), {
      s: source([
        { t: 'x', onlyBoards: ['z'] },
        { t: 'y', onlyBoards: ['b'] },
        { t: 'w', onlyBoards: [] },
      ]),
    });
    expect(f.text.join('')).not.toContain('x');
    expect(f.text.join('')).toContain('y');
    expect(f.text.join('')).toContain('w');
  });
});

describe('pages, hours and clocks', () => {
  it('turns pages by the wall clock and skips those off schedule', () => {
    const b = board({
      pages: [
        { id: 'a', durationSec: 10 },
        { id: 'b', durationSec: 20 },
        { id: 'c', schedule: { from: '20:00', to: '21:00' } },
      ],
    });
    const base = 30_000 * 1000;
    const seen = [0, 9, 10, 29, 30].map(
      (s) => show(b, {}, [], base + s * 1000 - ((base / 1000) % 30) * 1000).page,
    );
    expect(seen).toEqual(['a', 'a', 'b', 'b', 'a']);
  });
  it('blanks or dims outside its hours', () => {
    const regions = [{ type: 'text' as const, row: 0, col: 0, cols: 5, text: 'HI' }];
    const hours = { schedule: { from: '09:00', to: '10:00' } };
    const off = show(board({ hours, pages: [{ id: 'p', regions }] }));
    expect([off.power, off.text[0]!.trim()]).toEqual(['off', '']);
    const dim = show(board({ hours: { ...hours, outside: 'dim' }, pages: [{ id: 'p', regions }] }));
    expect([dim.power, dim.text[0]!.trim()]).toEqual(['dim', 'HI']);
  });
  it('leaves clocks for the display to fill in', () => {
    const f = show(board(page({ type: 'clock', row: 0, col: 4, cols: 8, format: 'HH:mm', align: 'right' })));
    expect(f.text[0]!.trim()).toBe('');
    expect(withClocks(f, NOW)[0]).toBe('       08:00');
    expect(withClocks(f, NOW + 60_000)[0]).toBe('       08:01');
  });
});

describe('takeover messages', () => {
  const b = board({
    hardware: { cols: 12, rows: 4, zones: [{ kind: 'lamp', row: 0, col: 11, rows: 4 }] },
    ...page({ type: 'text', row: 0, col: 0, cols: 11, text: 'NORMAL' }),
  });
  const message = { id: 'm', text: 'FIRE DRILL', mode: 'takeover', level: 'error' };
  it('covers the board, away from anything that cannot show letters', () => {
    expect(announcementArea(b)).toEqual({ row: 0, col: 0, rows: 4, cols: 11 });
    const f = show(b, {}, [message]);
    expect(f.text.join('|')).not.toContain('NORMAL');
    expect(f.text[1]).toBe('FIRE DRILL  ');
    expect(f.alert).toEqual({ id: 'm', level: 'error' });
  });
  it('honours boards, priority, duration and repeats', () => {
    expect(show(b, {}, [{ ...message, boards: ['other'] }]).alert).toBeUndefined();
    expect(show(b, {}, [message, { ...message, id: 'big', priority: 90 }]).alert?.id).toBe('big');
    const brief = { ...message, createdAt: new Date(NOW).toISOString(), durationSec: 10 };
    const shown = (m: object, s: number) => show(b, {}, [m], NOW + s * 1000).alert !== undefined;
    expect([0, 9, 10, 60].map((s) => shown(brief, s))).toEqual([true, true, false, false]);
    expect([0, 9, 10, 60, 69, 70].map((s) => shown({ ...brief, repeatSec: 60 }, s))).toEqual([
      true,
      true,
      false,
      true,
      true,
      false,
    ]);
  });
});

describe('hardware', () => {
  it('fits word flaps, lamps and labels where the zones say', () => {
    const b = board({
      hardware: {
        cols: 12,
        rows: 2,
        zones: [
          {
            kind: 'words',
            row: 0,
            col: 0,
            cols: 6,
            words: [
              { text: 'ON TIME' },
              { text: 'CANCELLED', match: ['ANNULE'], ink: 'highlight', background: '#aa0000' },
            ],
          },
          { kind: 'charset', row: 0, col: 6, cols: 2, charset: 'numeric' },
          { kind: 'lamp', row: 1, col: 0 },
          { kind: 'label', row: 1, col: 1, cols: 3, text: 'X' },
        ],
      },
    });
    const layout = buildLayout(b.hardware);
    expect(layout.modules).toHaveLength(1 + 6 + 8);
    expect(layout.lamps).toEqual([{ row: 1, col: 0, span: 1 }]);
    const word = layout.modules[0]!;
    const read = (text: string) =>
      targetFor(word, { text: [text.padEnd(12), ''], ink: ['0'.repeat(12), ''] });
    expect(read('on time').index).toBe(1);
    expect(read('CANCEL').index).toBe(2); // cut to the width of the flap by the table
    expect(read('ANNULE')).toEqual({ index: 2, ink: INK_ON_COLOR });
    expect(read('WHAT?').index).toBe(0);
  });
  it('rejects zones that overlap or do not fit', () => {
    const zones = (z: object[]) =>
      BoardSchema.safeParse({
        id: 'b',
        name: 'B',
        pages: [{ id: 'p' }],
        hardware: { cols: 10, rows: 2, zones: z },
      });
    expect(zones([{ kind: 'lamp', row: 2, col: 0 }]).error?.issues[0]?.message).toContain('does not fit');
    expect(
      zones([
        { kind: 'label', row: 0, col: 0, cols: 5 },
        { kind: 'lamp', row: 0, col: 4 },
      ]).error?.issues[0]?.message,
    ).toContain('overlaps zone 0');
  });
  it('rejects templates with unknown filters', () => {
    const r = BoardSchema.safeParse({
      id: 'b',
      name: 'B',
      pages: [{ id: 'p', regions: [{ type: 'text', row: 0, col: 0, cols: 4, text: '{{a | nope}}' }] }],
    });
    expect(r.error?.issues[0]?.message).toContain('nope');
  });
});

describe('templates that come with the project', () => {
  it.each(TEMPLATES.map((t) => [t.id, t] as const))('%s is valid and its regions fit', (id, t) => {
    const b = BoardSchema.parse({ ...t.board, id });
    const known = new Set(t.sources.map((s) => s.id));
    for (const p of b.pages) {
      for (const r of p.regions) {
        expect(r.row + r.rows).toBeLessThanOrEqual(b.hardware.rows);
        expect(r.col + r.cols).toBeLessThanOrEqual(b.hardware.cols);
        if ('source' in r && r.source) expect(known).toContain(r.source);
        if (r.type === 'table') {
          const used = r.columns.reduce((n, c) => n + c.cols, 0) + r.gap * (r.columns.length - 1);
          expect(used).toBe(r.cols);
        }
      }
    }
  });
});
