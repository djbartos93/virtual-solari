import type { Appearance, Layout } from '@solari/core';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Everything is in device pixels. */
export interface Geometry {
  width: number;
  height: number;
  /** Width of one grid cell. All other sizes derive from it. */
  unit: number;
  cellW: number;
  cellH: number;
  pitchY: number;
  /** The flap field. */
  field: Rect;
  /** Printed header panel, if the board has one. */
  header: Rect | undefined;
}

const CELL_ASPECT = 1.52;
const ROW_GAP = 0.2;
/** Most a row gap may grow, in units. */
const MAX_STRETCH = 0.42;
const MARGINS = { full: 0.95, slim: 0.4, none: 0.06 };
const HEADER = 2.35;

/** Fits a board into a canvas. The case always covers the whole canvas; spare space becomes margin. */
export function computeGeometry(
  layout: Pick<Layout, 'cols' | 'rows'>,
  appearance: Appearance,
  width: number,
  height: number,
): Geometry {
  const margin = MARGINS[appearance.frame];
  const hasHeader = appearance.title !== '' || appearance.subtitle !== '';
  const header = hasHeader ? HEADER : 0;
  const unitsW = layout.cols + margin * 2;
  const unitsH = layout.rows * (CELL_ASPECT + ROW_GAP) - ROW_GAP + margin * 2 + header;
  // Whole pixels keep every flap the same size and every seam equally sharp.
  const exact = Math.min(width / unitsW, height / unitsH);
  const unit = exact > 12 ? Math.floor(exact) : Math.max(exact, 0.5);
  const snap = exact > 12 ? Math.round : (n: number) => n;

  const cellH = snap(unit * CELL_ASPECT);
  // Tall screens open up the rows before they grow the margins.
  const spareH = height - unitsH * unit;
  const stretch = layout.rows > 1 ? Math.min(spareH / layout.rows / unit, MAX_STRETCH) : 0;
  const pitchY = snap(unit * (CELL_ASPECT + ROW_GAP + Math.max(0, stretch)));
  const field = {
    w: unit * layout.cols,
    h: pitchY * (layout.rows - 1) + cellH,
    x: 0,
    y: 0,
  };
  field.x = snap((width - field.w) / 2);
  const headerH = header * unit;
  const spare = height - field.h - headerH;
  field.y = snap(headerH + spare / 2 + (hasHeader ? Math.min(unit * margin * 0.3, spare / 6) : 0));
  return {
    width,
    height,
    unit,
    cellW: unit,
    cellH,
    pitchY,
    field,
    header: hasHeader ? { x: field.x, y: field.y - headerH, w: field.w, h: headerH } : undefined,
  };
}

/** The opening in the case for a module, a lamp or a label. */
export const cellRect = (g: Geometry, row: number, col: number, span = 1, rows = 1): Rect => ({
  x: g.field.x + col * g.cellW,
  y: g.field.y + row * g.pitchY,
  w: span * g.cellW,
  h: g.cellH + (rows - 1) * g.pitchY,
});

/** The flap itself, inset in its opening. */
export function flapRect(g: Geometry, row: number, col: number, span: number): Rect {
  const cell = cellRect(g, row, col, span);
  const inset = Math.max(g.unit * 0.045, Math.min(1, g.unit * 0.1));
  return { x: cell.x + inset, y: cell.y + inset, w: cell.w - inset * 2, h: cell.h - inset * 2 };
}

/** Which grid cell is under a point, for editors. */
export function cellAt(g: Geometry, x: number, y: number): { row: number; col: number } {
  return {
    row: Math.floor((y - g.field.y) / g.pitchY),
    col: Math.floor((x - g.field.x) / g.cellW),
  };
}
