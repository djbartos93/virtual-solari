import type { Layout, Reel, Tile } from '@solari/core';
import type { Palette } from './palette.ts';

export const FLAP_FONT = '"Barlow Condensed", "Arial Narrow", sans-serif';
export const FLAP_WEIGHT = 600;

/** Where each face of each reel sits in the atlas. */
export interface Atlas {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  width: number;
  height: number;
  /** Per tile, across all reels: x, y, w, h in atlas pixels. */
  rects: Float32Array;
  /** Per tile: r, g, b of a printed background, and 1 if there is one. */
  grounds: Float32Array;
  /** First tile of each reel, by reel id. */
  offsets: number[];
  total: number;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  return canvas;
}

/** Draws arrows as strokes. Few condensed faces have them and a fallback font looks out of place. */
function drawArrow(ctx: Ctx, ch: string, cx: number, cy: number, size: number): boolean {
  const turn = { '→': 0, '↓': 1, '←': 2, '↑': 3 }[ch];
  if (turn === undefined) return false;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((turn * Math.PI) / 2);
  ctx.lineWidth = size * 0.2;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(-size * 0.62, 0);
  ctx.lineTo(size * 0.5, 0);
  ctx.moveTo(size * 0.08, -size * 0.52);
  ctx.lineTo(size * 0.6, 0);
  ctx.lineTo(size * 0.08, size * 0.52);
  ctx.stroke();
  ctx.restore();
  return true;
}

/** Prints one face in white. Used as a coverage mask, so ink colour is applied later. */
export function printTile(ctx: Ctx, tile: Tile, x: number, y: number, w: number, h: number): void {
  if (tile.kind === 'chip') return;
  const text = tile.kind === 'char' ? tile.ch : tile.text.toUpperCase();
  if (!text.trim()) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  const single = tile.kind === 'char';
  const size = h * (single ? 0.94 : 0.8);
  if (single && drawArrow(ctx, text, x + w / 2, y + h / 2, w * 0.56)) {
    ctx.restore();
    return;
  }
  ctx.font = `${FLAP_WEIGHT} ${size}px ${FLAP_FONT}`;
  ctx.textBaseline = 'alphabetic';
  // Centre on the capital height, so the hinge cuts every letter at the same place.
  const cap = ctx.measureText('H').actualBoundingBoxAscent || size * 0.7;
  const baseline = Math.round(y + h / 2 + cap / 2);
  if (single) {
    const m = ctx.measureText(text);
    const left = m.actualBoundingBoxLeft;
    const inkWidth = left + m.actualBoundingBoxRight;
    const fit = Math.min(1, (w * 0.86) / inkWidth);
    ctx.translate(x + w / 2, 0);
    ctx.scale(fit, 1);
    ctx.fillText(text, left - inkWidth / 2, baseline);
  } else {
    ctx.letterSpacing = `${size * 0.045}px`;
    const pad = h * 0.16;
    const fit = Math.min(1, (w - pad * 2) / ctx.measureText(text).width);
    ctx.translate(x + pad, 0);
    ctx.scale(fit, 1);
    ctx.fillText(text, 0, baseline);
  }
  ctx.restore();
}

const GUTTER = 6;

export function buildAtlas(
  reels: Reel[],
  flapSize: (reel: Reel) => { w: number; h: number },
  palette: Palette,
  toRgb: (hex: string) => [number, number, number],
  maxSize = 4096,
): Atlas {
  const total = reels.reduce((n, r) => n + r.tiles.length, 0);
  const sizes = reels.map(flapSize);

  const place = (scale: number, width: number) => {
    const rects = new Float32Array(total * 4);
    let x = GUTTER;
    let y = GUTTER;
    let rowH = 0;
    let i = 0;
    reels.forEach((reel, r) => {
      const w = Math.max(2, Math.round(sizes[r]!.w * scale));
      const h = Math.max(2, Math.round(sizes[r]!.h * scale));
      for (const _ of reel.tiles) {
        if (x + w + GUTTER > width) {
          x = GUTTER;
          y += rowH + GUTTER;
          rowH = 0;
        }
        rects.set([x, y, w, h], i * 4);
        x += w + GUTTER;
        rowH = Math.max(rowH, h);
        i++;
      }
    });
    return { rects, height: y + rowH + GUTTER };
  };

  const widest = Math.max(...sizes.map((s) => s.w)) + GUTTER * 2;
  let scale = Math.min(1, (maxSize - 1) / widest);
  let width = 512;
  while (width < Math.max(widest * scale, 512)) width *= 2;
  let placed = place(scale, width);
  while (placed.height > width && width < maxSize) {
    width *= 2;
    placed = place(scale, width);
  }
  while (placed.height > maxSize) {
    scale *= 0.85;
    placed = place(scale, width);
  }

  const canvas = makeCanvas(width, placed.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const grounds = new Float32Array(total * 4);
  const offsets: number[] = [];
  let i = 0;
  for (const reel of reels) {
    offsets[reel.id] = i;
    for (const tile of reel.tiles) {
      const [x, y, w, h] = placed.rects.subarray(i * 4, i * 4 + 4) as unknown as [
        number,
        number,
        number,
        number,
      ];
      printTile(ctx, tile, x, y, w, h);
      const ground =
        tile.kind === 'chip' ? palette.chips[tile.color] : tile.kind === 'word' ? tile.background : undefined;
      if (ground) grounds.set([...toRgb(ground), 1], i * 4);
      i++;
    }
  }
  return { canvas, width: canvas.width, height: canvas.height, rects: placed.rects, grounds, offsets, total };
}

/** Text used by a layout, so the right font files are loaded before the atlas is drawn. */
export const sampleText = (layout: Layout): string =>
  layout.reels
    .flatMap((r) => r.tiles.map((t) => (t.kind === 'char' ? t.ch : t.kind === 'word' ? t.text : '')))
    .join('');
