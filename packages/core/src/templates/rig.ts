import type { z } from 'zod';
import type { ColumnSchema, RegionSchema, WordFlapSchema, ZoneSchema } from '../schema.ts';

export type ZoneInput = z.input<typeof ZoneSchema>;
export type RegionInput = z.input<typeof RegionSchema>;
export type WordInput = z.input<typeof WordFlapSchema>;
type ColumnInput = z.input<typeof ColumnSchema>;

export interface RigColumn extends Omit<ColumnInput, 'as' | 'cols'> {
  cols?: number;
  /** Printed above the column. */
  label?: string;
  labelAlign?: 'left' | 'center' | 'right';
  charset?: string;
  words?: WordInput[];
  lamp?: boolean;
}

/**
 * Builds a table and the hardware under it together: printed captions, a strip of bare metal between
 * the columns, and the right reel in each one. Keeps the two from drifting apart in templates.
 */
export function rig(options: {
  row: number;
  col?: number;
  rows: number;
  columns: RigColumn[];
  source: string;
  captions?: boolean;
  table?: Partial<Extract<RegionInput, { type: 'table' }>>;
}): { zones: ZoneInput[]; region: RegionInput; cols: number } {
  const { rows, columns, source } = options;
  const captions = options.captions ?? true;
  const left = options.col ?? 0;
  const top = options.row + (captions ? 1 : 0);
  const zones: ZoneInput[] = [];
  let col = left;
  columns.forEach((column, i) => {
    const cols = column.cols ?? 1;
    if (captions) {
      // A left aligned caption may run on over the gap. A right aligned one must stop at its column.
      const right = column.labelAlign === 'right';
      const more = i < columns.length - 1;
      zones.push({
        kind: 'label',
        row: options.row,
        col,
        cols: cols + (more && !right ? 1 : 0),
        text: column.label ?? '',
        align: column.labelAlign ?? 'left',
      });
      if (more && right) zones.push(panel(options.row, col + cols, 1));
    }
    if (column.lamp) zones.push({ kind: 'lamp', row: top, col, rows, cols });
    if (column.charset) zones.push({ kind: 'charset', row: top, col, rows, cols, charset: column.charset });
    if (column.words) zones.push({ kind: 'words', row: top, col, rows, cols, words: column.words });
    if (i < columns.length - 1) zones.push({ kind: 'label', row: top, col: col + cols, rows, cols: 1 });
    col += cols + 1;
  });
  const cols = col - 1 - left;
  return {
    zones,
    cols,
    region: {
      type: 'table',
      row: top,
      col: left,
      rows,
      cols,
      source,
      gap: 1,
      columns: columns.map(({ cols: width = 1, template, align, ink, lamp }) => ({
        template,
        cols: width,
        ...(align ? { align } : {}),
        ...(ink ? { ink } : {}),
        as: lamp ? ('lamp' as const) : ('text' as const),
      })),
      ...options.table,
    },
  };
}

/** A strip of bare case. */
export const panel = (row: number, col: number, cols: number, rows = 1, text = ''): ZoneInput => ({
  kind: 'label',
  row,
  col,
  rows,
  cols,
  text,
});
