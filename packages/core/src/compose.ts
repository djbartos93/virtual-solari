import { toCells } from './charset.ts';
import {
  type Board,
  INKS,
  type Item,
  LEVELS,
  type Level,
  type Message,
  type Page,
  type Region,
  type SourceState,
} from './schema.ts';
import { getPath, render, renderValue, type TemplateContext } from './template.ts';
import { formatDate, scheduleActive, toMillis } from './time.ts';

/**
 * A complete picture of what a board should show. Text and ink are one character per cell, so a frame
 * for a 60 by 12 board is about 1.5 kB and any two frames can be compared as strings.
 */
export interface Frame {
  text: string[];
  /** Index into INKS for each cell, as a digit. */
  ink: string[];
  lamps: { row: number; col: number; level: Level }[];
  /** Clocks are drawn by the display so they stay right if the server goes away. */
  clocks: FrameClock[];
  power: 'on' | 'dim' | 'off';
  page: string;
  /** Set while a takeover message is showing. Displays use the id to chime once. */
  alert?: { id: string; level: Level };
}

export interface FrameClock {
  row: number;
  col: number;
  cols: number;
  format: string;
  timezone?: string | undefined;
  align: 'left' | 'center' | 'right';
}

export interface ComposeInput {
  board: Board;
  sources: ReadonlyMap<string, SourceState>;
  messages: readonly Message[];
  now: number;
  timezone?: string | undefined;
}

export function alignText(text: string, width: number, align: 'left' | 'center' | 'right'): string {
  const cut = text.slice(0, width);
  if (align === 'right') return cut.padStart(width);
  if (align === 'center')
    return cut.padStart(cut.length + Math.floor((width - cut.length) / 2)).padEnd(width);
  return cut.padEnd(width);
}

/** Greedy word wrap. Words longer than a line are broken. Never returns more than `maxLines`. */
export function wrapText(text: string, width: number, maxLines = Number.POSITIVE_INFINITY): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(/ +/)) {
      while (word.length > width) {
        if (line) lines.push(line);
        line = '';
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines.slice(0, maxLines);
}

const LEVEL_INK: Record<Level, string> = { off: 'dim', ok: 'ok', info: 'info', warn: 'warn', error: 'error' };

const inkIndex = (name: string): number => {
  const direct = INKS.indexOf(name as (typeof INKS)[number]);
  if (direct >= 0) return direct;
  const viaLevel = INKS.indexOf((LEVEL_INK[name as Level] ?? 'default') as (typeof INKS)[number]);
  return Math.max(0, viaLevel);
};

export const toLevel = (value: unknown): Level => {
  const name = String(value ?? '').toLowerCase();
  return (LEVELS as readonly string[]).includes(name) ? (name as Level) : 'off';
};

/** The most serious level among the items, which is what a summary lamp wants. */
export const worstLevel = (items: readonly Item[]): Level =>
  items.reduce<Level>((worst, item) => {
    const level = toLevel(item.level);
    return LEVELS.indexOf(level) > LEVELS.indexOf(worst) ? level : worst;
  }, 'off');

class Sheet {
  readonly text: string[][];
  readonly ink: number[][];
  readonly lamps = new Map<string, { row: number; col: number; level: Level }>();
  clocks: FrameClock[] = [];
  readonly rows: number;
  readonly cols: number;

  constructor(rows: number, cols: number) {
    this.rows = rows;
    this.cols = cols;
    this.text = Array.from({ length: rows }, () => new Array<string>(cols).fill(' '));
    this.ink = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  }

  write(row: number, col: number, text: string, ink: number): void {
    const line = this.text[row];
    const inks = this.ink[row];
    if (!line || !inks) return;
    for (let i = 0; i < text.length && col + i < this.cols; i++) {
      line[col + i] = text[i]!;
      inks[col + i] = ink;
    }
  }

  lamp(row: number, col: number, level: Level): void {
    this.lamps.set(`${row},${col}`, { row, col, level });
  }
}

type TextRegion = Extract<Region, { type: 'text' }>;
type TableRegion = Extract<Region, { type: 'table' }>;

function matches(item: Item, condition: TextRegion['where'][number]): boolean {
  const actual = getPath(item, condition.field);
  const { value } = condition;
  switch (condition.op) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'ne':
      return String(actual ?? '') !== String(value ?? '');
    case 'in': {
      const options = Array.isArray(value) ? value : String(value ?? '').split(',');
      return options.map((o) => o.trim()).includes(String(actual ?? ''));
    }
    case 'contains':
      return Array.isArray(actual)
        ? actual.map(String).includes(String(value))
        : String(actual ?? '')
            .toLowerCase()
            .includes(String(value ?? '').toLowerCase());
    case 'gt':
      return (toComparable(actual) as number) > Number(value);
    case 'lt':
      return (toComparable(actual) as number) < Number(value);
    default:
      return String(actual ?? '') === String(value ?? '');
  }
}

const toComparable = (v: unknown): number | string => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return Number(v);
  const s = String(v ?? '');
  if (s !== '' && !Number.isNaN(Number(s))) return Number(s);
  if (/^\d{4}-\d\d-\d\d/.test(s)) return toMillis(s) ?? s;
  return s;
};

/** Items may name the boards they are meant for in `onlyBoards`. Messages do. */
const meantFor = (item: Item, boardId: string): boolean =>
  !Array.isArray(item.onlyBoards) || item.onlyBoards.length === 0 || item.onlyBoards.includes(boardId);

function selectItems(region: TextRegion | TableRegion, items: readonly Item[], boardId: string): Item[] {
  const selected = items.filter(
    (item) => meantFor(item, boardId) && region.where.every((c) => matches(item, c)),
  );
  const { sort } = region;
  if (sort) {
    const direction = sort.order === 'desc' ? -1 : 1;
    selected.sort((a, b) => {
      const x = toComparable(getPath(a, sort.by));
      const y = toComparable(getPath(b, sort.by));
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * direction;
      return String(x).localeCompare(String(y)) * direction;
    });
  }
  return selected;
}

const sourceContext = (state: SourceState | undefined) => ({
  health: state?.health ?? 'expired',
  updatedAt: state?.updatedAt,
  error: state?.error ?? '',
  count: state?.data?.items.length ?? 0,
  worst: worstLevel(state?.data?.items ?? []),
});

const usable = (state: SourceState | undefined): state is SourceState & { data: object } =>
  state?.data !== undefined && (state.health === 'live' || state.health === 'stale');

function block(
  sheet: Sheet,
  region: TextRegion | TableRegion,
  text: string,
  ink: number,
  align = 'left',
): void {
  const lines = wrapText(toCells(text), region.cols, region.rows);
  const valign = region.type === 'text' ? region.valign : 'top';
  const spare = region.rows - lines.length;
  const top = valign === 'middle' ? Math.floor(spare / 2) : valign === 'bottom' ? spare : 0;
  lines.forEach((line, i) => {
    sheet.write(region.row + top + i, region.col, alignText(line, region.cols, align as 'left'), ink);
  });
}

function drawText(sheet: Sheet, region: TextRegion, input: ComposeInput, ctx: TemplateContext): void {
  let local: TemplateContext = ctx;
  if (region.source) {
    const state = input.sources.get(region.source);
    if (!usable(state)) {
      if (state?.health !== 'starting')
        block(sheet, region, region.unavailableText, inkIndex('dim'), region.align);
      return;
    }
    const items = selectItems(region, state.data?.items ?? [], input.board.id);
    if (items.length === 0) {
      block(sheet, region, region.emptyText, inkIndex('dim'), region.align);
      return;
    }
    const index = Math.floor(input.now / 1000 / region.rotateSec) % items.length;
    local = { ...ctx, item: items[index], index, meta: state.data?.meta, source: sourceContext(state) };
  }
  block(sheet, region, render(region.text, local), inkIndex(render(region.ink, local)), region.align);
}

function drawTable(sheet: Sheet, region: TableRegion, input: ComposeInput, ctx: TemplateContext): void {
  const state = input.sources.get(region.source);
  if (!usable(state)) {
    if (state?.health !== 'starting') block(sheet, region, region.unavailableText, inkIndex('dim'));
    return;
  }
  const items = selectItems(region, state.data?.items ?? [], input.board.id).slice(0, region.limit);
  if (items.length === 0) {
    block(sheet, region, region.emptyText, inkIndex('dim'));
    return;
  }
  const pages = Math.ceil(items.length / region.rows);
  const page = Math.floor(input.now / 1000 / region.pageSec) % pages;
  const source = sourceContext(state);

  items.slice(page * region.rows, (page + 1) * region.rows).forEach((item, i) => {
    const local: TemplateContext = {
      ...ctx,
      item,
      index: page * region.rows + i,
      meta: state.data?.meta,
      source,
    };
    const rowInk = render(region.ink, local);
    let col = region.col;
    for (const column of region.columns) {
      const width = Math.min(column.cols, region.col + region.cols - col);
      if (width <= 0) break;
      if (column.as === 'lamp') {
        sheet.lamp(region.row + i, col, toLevel(renderValue(column.template, local)));
      } else {
        const text = toCells(render(column.template, local)).replaceAll('\n', ' ');
        const ink = inkIndex(column.ink ? render(column.ink, local) || rowInk : rowInk);
        sheet.write(region.row + i, col, alignText(text, width, column.align), ink);
      }
      col += column.cols + region.gap;
    }
  });
}

/** Text of a clock at a moment, padded to its width. Shared by server previews and displays. */
export const clockText = (clock: FrameClock, now: number): string =>
  alignText(toCells(formatDate(now, clock.format, clock.timezone)), clock.cols, clock.align);

/** Picks the page from the wall clock, so every display of a board agrees without coordination. */
export function activePage(board: Board, now: number, timezone?: string): Page | undefined {
  const pages = board.pages.filter((p) => scheduleActive(p.schedule, now, timezone));
  if (pages.length <= 1) return pages[0];
  const total = pages.reduce((sum, p) => sum + p.durationSec, 0);
  let offset = (now / 1000) % total;
  for (const page of pages) {
    if (offset < page.durationSec) return page;
    offset -= page.durationSec;
  }
  return pages[0];
}

export const messageActive = (message: Message, boardId: string, now: number, timezone?: string): boolean =>
  message.enabled &&
  (message.boards.length === 0 || message.boards.includes(boardId)) &&
  scheduleActive(message.schedule, now, timezone);

/** The takeover message that should cover the board now, if any. Highest priority wins, then newest. */
export function activeTakeover(input: ComposeInput): Message | undefined {
  const { board, messages, now, timezone } = input;
  if (!board.announcements.enabled) return undefined;
  return messages
    .filter((m) => {
      if (m.mode !== 'takeover' || !messageActive(m, board.id, now, timezone)) return false;
      if (!m.durationSec) return true;
      const origin = toMillis(m.schedule?.start ?? m.createdAt) ?? 0;
      const elapsed = now - origin;
      const within = m.repeatSec ? elapsed % (m.repeatSec * 1000) : elapsed;
      return within < m.durationSec * 1000;
    })
    .sort((a, b) => b.priority - a.priority || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0];
}

/**
 * The largest rectangle, starting at the left-most free column, made only of character flaps. Word
 * flaps and printed panels cannot show arbitrary text, so announcements have to stay off them.
 */
export function announcementArea(board: Board): { row: number; col: number; rows: number; cols: number } {
  if (board.announcements.area) return board.announcements.area;
  const { rows, cols, zones } = board.hardware;
  const free = Array.from({ length: rows }, () => new Array<boolean>(cols).fill(true));
  for (const z of zones) {
    // A numeric or otherwise restricted reel cannot set general text either.
    for (let r = z.row; r < z.row + z.rows; r++) free[r]?.fill(false, z.col, z.col + z.cols);
  }
  let best = { row: 0, col: 0, rows: 0, cols: 0 };
  const heights = new Array<number>(cols).fill(0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) heights[c] = free[r]![c] ? heights[c]! + 1 : 0;
    for (let c = 0; c < cols; c++) {
      let height = heights[c]!;
      for (let e = c; e < cols && height > 0; e++) {
        height = Math.min(height, heights[e]!);
        if (height * (e - c + 1) > best.rows * best.cols) {
          best = { row: r - height + 1, col: c, rows: height, cols: e - c + 1 };
        }
      }
    }
  }
  return best;
}

export function compose(input: ComposeInput): Frame {
  const { board, now } = input;
  const timezone = board.timezone ?? input.timezone;
  const scoped = { ...input, timezone };
  const { rows, cols } = board.hardware;
  const sheet = new Sheet(rows, cols);
  const running = scheduleActive(board.hours.schedule, now, timezone);
  const power: Frame['power'] = running ? 'on' : board.hours.outside === 'dim' ? 'dim' : 'off';
  const page = activePage(board, now, timezone);
  const takeover = power === 'off' ? undefined : activeTakeover(scoped);

  if (power !== 'off') {
    const ctx: TemplateContext = { now, timezone, board: { name: board.name } };
    const area = takeover ? announcementArea(board) : undefined;
    for (const region of page?.regions ?? []) {
      if (region.type === 'text') drawText(sheet, region, scoped, ctx);
      else if (region.type === 'table') drawTable(sheet, region, scoped, ctx);
      else if (region.type === 'lamp') {
        const state = input.sources.get(region.source);
        const items = state?.data?.items ?? [];
        const level = usable(state)
          ? toLevel(
              renderValue(region.level, {
                ...ctx,
                item: items[0],
                meta: state.data?.meta,
                source: sourceContext(state),
              }),
            )
          : 'off';
        for (let r = 0; r < region.rows; r++) sheet.lamp(region.row + r, region.col, level);
      } else {
        const ink = inkIndex(region.ink);
        sheet.write(region.row, region.col, ' '.repeat(region.cols), ink);
        sheet.clocks.push({
          row: region.row,
          col: region.col,
          cols: Math.min(region.cols, cols - region.col),
          format: region.format,
          timezone: region.timezone ?? timezone,
          align: region.align,
        });
      }
    }
    if (takeover && area) {
      // Clear everything first. An announcement next to half a timetable is hard to read.
      for (let r = 0; r < rows; r++) sheet.write(r, 0, ' '.repeat(cols), 0);
      sheet.clocks = sheet.clocks.filter(
        (c) =>
          c.row < area.row ||
          c.row >= area.row + area.rows ||
          c.col + c.cols <= area.col ||
          c.col >= area.col + area.cols,
      );
      const lines = wrapText(toCells(takeover.text), area.cols, area.rows);
      const top = area.row + Math.floor((area.rows - lines.length) / 2);
      const ink = inkIndex(takeover.level === 'info' ? 'default' : takeover.level);
      lines.forEach((line, i) => {
        sheet.write(top + i, area.col, alignText(line, area.cols, 'center'), ink);
      });
    }
  }

  return {
    text: sheet.text.map((r) => r.join('')),
    ink: sheet.ink.map((r) => r.join('')),
    lamps: [...sheet.lamps.values()],
    clocks: sheet.clocks,
    power,
    page: page?.id ?? '',
    ...(takeover ? { alert: { id: takeover.id, level: takeover.level } } : {}),
  };
}

/** Fills the clocks in. Returns new row strings only for rows that have a clock. */
export function withClocks(frame: Frame, now: number): string[] {
  if (frame.clocks.length === 0) return frame.text;
  const text = [...frame.text];
  for (const clock of frame.clocks) {
    const row = text[clock.row];
    if (row === undefined) continue;
    text[clock.row] = row.slice(0, clock.col) + clockText(clock, now) + row.slice(clock.col + clock.cols);
  }
  return text;
}
