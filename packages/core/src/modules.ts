import { chipColor, reelIndex, resolveCharset } from './charset.ts';
import type { Frame } from './compose.ts';
import { type Hardware, INKS, type Ink, type Zone } from './schema.ts';

/** One printed flap face. */
export type Tile =
  | { kind: 'char'; ch: string }
  | { kind: 'chip'; color: string }
  | { kind: 'word'; text: string; ink?: Ink | undefined; background?: string | undefined };

export interface Reel {
  id: number;
  /** Width in grid cells. */
  span: number;
  tiles: Tile[];
  /** Index lookup for the text in this module's cells. */
  find(text: string): number;
}

/** One physical split-flap unit. */
export interface FlapModule {
  row: number;
  col: number;
  span: number;
  reel: Reel;
}

export interface LampSocket {
  row: number;
  col: number;
  span: number;
}

export interface Layout {
  cols: number;
  rows: number;
  modules: FlapModule[];
  lamps: LampSocket[];
  labels: Extract<Zone, { kind: 'label' }>[];
  reels: Reel[];
}

/** Extra ink after INKS: white, for words on a coloured flap whatever the finish. */
export const INK_ON_COLOR = INKS.length;

const normalise = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');

/** Works out which flap modules, lamps and printed panels a board is built from. */
export function buildLayout(hw: Hardware): Layout {
  const reels: Reel[] = [];
  const charReels = new Map<string, Reel>();

  const charReel = (spec: string): Reel => {
    const chars = resolveCharset(spec);
    let reel = charReels.get(chars);
    if (!reel) {
      reel = {
        id: reels.length,
        span: 1,
        tiles: [...chars].map((ch): Tile => {
          const chip = chipColor(ch);
          return chip ? { kind: 'chip', color: chip } : { kind: 'char', ch };
        }),
        find: (text) => reelIndex(chars, text.charAt(0) || ' '),
      };
      charReels.set(chars, reel);
      reels.push(reel);
    }
    return reel;
  };

  const base = charReel(hw.charset);
  const cells: (FlapModule | null | undefined)[] = new Array(hw.cols * hw.rows);
  const lamps: LampSocket[] = [];
  const labels: Layout['labels'] = [];

  for (const zone of hw.zones) {
    let wordReel: Reel | undefined;
    if (zone.kind === 'words') {
      const index = new Map<string, number>([['', 0]]);
      const tiles: Tile[] = [{ kind: 'word', text: '' }];
      for (const word of zone.words) {
        for (const key of [word.text, ...(word.match ?? [])]) {
          // The grid only carries as many characters as the flap is wide, so match on those too.
          for (const k of [normalise(key), normalise(key.slice(0, zone.cols))]) {
            if (!index.has(k)) index.set(k, tiles.length);
          }
        }
        tiles.push({ kind: 'word', text: word.text, ink: word.ink, background: word.background });
      }
      wordReel = {
        id: reels.length,
        span: zone.cols,
        tiles,
        find: (text) => index.get(normalise(text)) ?? 0,
      };
      reels.push(wordReel);
    }
    if (zone.kind === 'label') labels.push(zone);

    for (let r = zone.row; r < zone.row + zone.rows; r++) {
      if (zone.kind === 'lamp') lamps.push({ row: r, col: zone.col, span: zone.cols });
      for (let c = zone.col; c < zone.col + zone.cols; c++) {
        let module: FlapModule | null = null;
        if (zone.kind === 'charset') module = { row: r, col: c, span: 1, reel: charReel(zone.charset) };
        if (wordReel && c === zone.col) module = { row: r, col: c, span: zone.cols, reel: wordReel };
        cells[r * hw.cols + c] = module;
      }
    }
  }

  const modules: FlapModule[] = [];
  for (let r = 0; r < hw.rows; r++) {
    for (let c = 0; c < hw.cols; c++) {
      const cell = cells[r * hw.cols + c];
      if (cell === null) continue;
      modules.push(cell ?? { row: r, col: c, span: 1, reel: base });
    }
  }
  return { cols: hw.cols, rows: hw.rows, modules, lamps, labels, reels };
}

/** Which flap and which ink a module should show for a frame. */
export function targetFor(
  module: FlapModule,
  frame: Pick<Frame, 'text' | 'ink'>,
): { index: number; ink: number } {
  const row = frame.text[module.row] ?? '';
  const index = module.reel.find(row.slice(module.col, module.col + module.span));
  const tile = module.reel.tiles[index];
  if (tile?.kind === 'word' && tile.ink) {
    return {
      index,
      ink: tile.background && tile.ink === 'highlight' ? INK_ON_COLOR : INKS.indexOf(tile.ink),
    };
  }
  const ink = Number(frame.ink[module.row]?.[module.col] ?? 0);
  return { index, ink: Number.isNaN(ink) ? 0 : ink };
}
