import type { Appearance, Layout } from '@solari/core';
import { FLAP_FONT, makeCanvas } from './atlas.ts';
import { cellRect, flapRect, type Geometry, type Rect } from './geometry.ts';
import { hash } from './motion.ts';
import { luminance, mix, type Palette } from './palette.ts';

/**
 * Everything that does not move: the case, the header panel, screws, printed labels, lamp bezels and
 * the dark openings the flaps sit in. Painted once per size and reused for every frame.
 */

const alpha = (hex: string, a: number) =>
  hex +
  Math.round(a * 255)
    .toString(16)
    .padStart(2, '0');

let grainTile: HTMLCanvasElement | undefined;

/** Fine orange-peel texture, like powder coat. */
function grain(): HTMLCanvasElement {
  if (grainTile) return grainTile;
  const size = 256;
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  const field = new Float32Array(size * size);
  for (let i = 0; i < field.length; i++) field[i] = Math.random();
  const at = (x: number, y: number) => field[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const soft = (at(x, y) * 2 + at(x + 1, y) + at(x, y + 1) + at(x - 1, y) + at(x, y - 1)) / 6;
      const slope = at(x, y - 1) - at(x, y + 1);
      const v = (soft - 0.5) * 1.1 + slope * 0.35;
      const i = (y * size + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = v > 0 ? 255 : 0;
      image.data[i + 3] = Math.min(255, Math.abs(v) * 62);
    }
  }
  ctx.putImageData(image, 0, 0);
  grainTile = canvas;
  return canvas;
}

function roundRect(ctx: CanvasRenderingContext2D, r: Rect, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.max(0, Math.min(radius, r.w / 2, r.h / 2)));
}

function screw(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  seed: number,
  base: string,
): void {
  const well = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 1.45);
  well.addColorStop(0, 'rgba(0,0,0,.55)');
  well.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = well;
  ctx.beginPath();
  ctx.arc(x, y + r * 0.12, r * 1.45, 0, Math.PI * 2);
  ctx.fill();
  const head = ctx.createLinearGradient(x, y - r, x, y + r);
  const steel = mix('#a9a79f', base, 0.35);
  head.addColorStop(0, mix(steel, '#ffffff', 0.45));
  head.addColorStop(0.5, steel);
  head.addColorStop(1, mix(steel, '#000000', 0.45));
  ctx.fillStyle = head;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(hash(seed) * Math.PI);
  ctx.fillStyle = 'rgba(0,0,0,.72)';
  ctx.fillRect(-r * 0.78, -r * 0.13, r * 1.56, r * 0.26);
  ctx.fillStyle = 'rgba(255,255,255,.28)';
  ctx.fillRect(-r * 0.78, r * 0.13, r * 1.56, r * 0.07);
  ctx.restore();
}

/** Text with a hairline of depth, as if screen printed on enamel. */
function print(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  depth: number,
): void {
  const dark = luminance(color) > 0.5;
  ctx.fillStyle = dark ? 'rgba(0,0,0,.45)' : 'rgba(255,255,255,.35)';
  ctx.fillText(text, x, y + depth);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function drawHeader(
  ctx: CanvasRenderingContext2D,
  g: Geometry,
  appearance: Appearance,
  palette: Palette,
): void {
  const h = g.header;
  if (!h) return;
  const u = g.unit;
  const baseline = h.y + h.h - u * 0.92;
  const depth = Math.max(1, u * 0.025);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // The bar gives the header an anchor and carries the accent colour of the finish.
  const bar = { x: h.x + u * 0.05, y: baseline - u * 1.13, w: u * 0.3, h: u * 1.13 };
  ctx.fillStyle = palette.accent;
  if (luminance(palette.accent) - luminance(palette.case) < 0.12) ctx.fillStyle = palette.print;
  ctx.fillRect(bar.x, bar.y, bar.w, bar.h);

  let x = bar.x + bar.w + u * 0.42;
  const limit = h.x + h.w * (appearance.nameplate ? 0.8 : 1);
  if (appearance.title) {
    ctx.font = `600 ${u * 1.62}px ${FLAP_FONT}`;
    ctx.letterSpacing = `${u * 0.02}px`;
    const width = ctx.measureText(appearance.title).width;
    const fit = Math.min(1, (limit - x) / width);
    ctx.save();
    ctx.translate(x, 0);
    ctx.scale(fit, 1);
    print(ctx, appearance.title, 0, baseline, palette.print, depth);
    ctx.restore();
    x += width * fit + u * 0.6;
  }
  if (appearance.subtitle && x < limit - u * 2) {
    ctx.font = `500 ${u * 0.98}px ${FLAP_FONT}`;
    ctx.letterSpacing = `${u * 0.02}px`;
    const fit = Math.min(1, (limit - x) / ctx.measureText(appearance.subtitle).width);
    ctx.save();
    ctx.translate(x, 0);
    ctx.scale(fit, 1);
    print(ctx, appearance.subtitle, 0, baseline, alpha(palette.print, 0.72), 0);
    ctx.restore();
  }
  if (appearance.nameplate) drawNameplate(ctx, h.x + h.w, baseline, u, appearance.nameplate, palette);
  ctx.letterSpacing = '0px';
}

function drawNameplate(
  ctx: CanvasRenderingContext2D,
  right: number,
  baseline: number,
  u: number,
  text: string,
  palette: Palette,
): void {
  ctx.font = `600 ${u * 0.5}px ${FLAP_FONT}`;
  ctx.letterSpacing = `${u * 0.05}px`;
  const w = ctx.measureText(text).width + u * 1.1;
  const plate = { x: right - w, y: baseline - u * 0.86, w, h: u * 0.86 };
  const metal = ctx.createLinearGradient(0, plate.y, 0, plate.y + plate.h);
  metal.addColorStop(0, '#d8d5cb');
  metal.addColorStop(0.45, '#aeaba1');
  metal.addColorStop(1, '#85827a');
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.5)';
  ctx.shadowBlur = u * 0.12;
  ctx.shadowOffsetY = u * 0.05;
  ctx.fillStyle = metal;
  roundRect(ctx, plate, u * 0.07);
  ctx.fill();
  ctx.restore();
  for (const x of [plate.x + u * 0.22, plate.x + plate.w - u * 0.22]) {
    ctx.fillStyle = '#5e5b54';
    ctx.beginPath();
    ctx.arc(x, plate.y + plate.h / 2, u * 0.07, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(255,255,255,.5)';
  ctx.fillText(text, plate.x + u * 0.55, plate.y + plate.h / 2 + u * 0.2);
  ctx.fillStyle = mix('#24221e', palette.case, 0.15);
  ctx.fillText(text, plate.x + u * 0.55, plate.y + plate.h / 2 + u * 0.175);
}

/** The opening for one module: recess, drum shadow, axle ends and the edges of the waiting stack. */
function drawBay(
  ctx: CanvasRenderingContext2D,
  g: Geometry,
  row: number,
  col: number,
  span: number,
  palette: Palette,
): void {
  const f = flapRect(g, row, col, span);
  const u = g.unit;
  if (u < 8) return;
  const hinge = f.y + f.h / 2;
  // Axle ends, seen through the notches at each side of the hinge.
  const pin = Math.max(1, f.h * 0.052);
  const metal = ctx.createLinearGradient(0, hinge - pin, 0, hinge + pin);
  metal.addColorStop(0, '#8d8a82');
  metal.addColorStop(0.5, '#56534d');
  metal.addColorStop(1, '#2f2d29');
  ctx.fillStyle = metal;
  const pinW = u * 0.075;
  ctx.fillRect(f.x - u * 0.02, hinge - pin / 2, pinW, pin);
  ctx.fillRect(f.x + f.w + u * 0.02 - pinW, hinge - pin / 2, pinW, pin);
  // Lower edges of the flaps that already fell.
  const edge = Math.max(1, u * 0.018);
  for (let i = 0; i < 2; i++) {
    ctx.fillStyle = mix(palette.flap, i === 0 ? '#ffffff' : '#000000', palette.light ? 0.25 : 0.1);
    ctx.fillRect(
      f.x + u * (0.03 + i * 0.012),
      f.y + f.h - u * 0.02 + i * edge,
      f.w - u * (0.06 + i * 0.024),
      edge,
    );
  }
}

export function paintCase(
  layout: Layout,
  g: Geometry,
  appearance: Appearance,
  palette: Palette,
  target?: HTMLCanvasElement,
): HTMLCanvasElement {
  const canvas = target ?? makeCanvas(g.width, g.height);
  canvas.width = Math.ceil(g.width);
  canvas.height = Math.ceil(g.height);
  const ctx = canvas.getContext('2d')!;
  const u = g.unit;

  // Case panel, lit from above.
  const body = ctx.createLinearGradient(0, 0, 0, g.height);
  body.addColorStop(0, mix(palette.case, '#ffffff', 0.13));
  body.addColorStop(0.35, palette.case);
  body.addColorStop(1, mix(palette.case, '#000000', 0.34));
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, g.width, g.height);
  if (u >= 8) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = ctx.createPattern(grain(), 'repeat')!;
    ctx.fillRect(0, 0, g.width, g.height);
    ctx.restore();
  }
  const pool = ctx.createRadialGradient(
    g.width / 2,
    -g.height * 0.25,
    0,
    g.width / 2,
    0,
    Math.max(g.width, g.height) * 0.75,
  );
  pool.addColorStop(0, 'rgba(255,244,220,.17)');
  pool.addColorStop(1, 'rgba(255,244,220,0)');
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, g.width, g.height);

  if (appearance.frame !== 'none') {
    const bevel = Math.max(1, u * 0.06);
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    ctx.fillRect(0, 0, g.width, bevel);
    ctx.fillStyle = 'rgba(0,0,0,.38)';
    ctx.fillRect(0, g.height - bevel, g.width, bevel);
  }

  drawHeader(ctx, g, appearance, palette);

  // One continuous opening per run of flaps, so modules read as a rack and not as separate buttons.
  const lip = Math.max(1, u * 0.1);
  const occupied = Array.from({ length: layout.rows }, () => new Array<boolean>(layout.cols).fill(false));
  for (const m of layout.modules) occupied[m.row]!.fill(true, m.col, m.col + m.span);
  const openings: Rect[] = [];
  occupied.forEach((cells, row) => {
    for (let c = 0; c < cells.length; c++) {
      if (!cells[c]) continue;
      const start = c;
      while (c < cells.length && cells[c]) c++;
      const r = cellRect(g, row, start, c - start);
      openings.push({ x: r.x - lip / 2, y: r.y - lip / 2, w: r.w + lip, h: r.h + lip });
    }
  });
  for (const o of openings) {
    ctx.fillStyle = 'rgba(255,255,255,.2)';
    roundRect(ctx, { ...o, y: o.y + lip * 0.42 }, lip * 0.9);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    roundRect(ctx, { ...o, y: o.y - lip * 0.25 }, lip * 0.9);
    ctx.fill();
    const inside = ctx.createLinearGradient(0, o.y, 0, o.y + o.h);
    inside.addColorStop(0, '#020202');
    inside.addColorStop(1, mix('#0b0b0b', palette.case, 0.07));
    ctx.fillStyle = inside;
    roundRect(ctx, o, lip * 0.8);
    ctx.fill();
  }
  for (const m of layout.modules) drawBay(ctx, g, m.row, m.col, m.span, palette);

  for (const label of layout.labels) {
    if (!label.text) continue;
    const r = cellRect(g, label.row, label.col, label.cols, label.rows);
    const size = Math.min(u * 0.74, r.h * 0.7);
    ctx.font = `500 ${size}px ${FLAP_FONT}`;
    ctx.letterSpacing = `${size * 0.03}px`;
    ctx.textAlign = label.align;
    ctx.textBaseline = 'alphabetic';
    const x =
      label.align === 'left'
        ? r.x + u * 0.08
        : label.align === 'right'
          ? r.x + r.w - u * 0.08
          : r.x + r.w / 2;
    const color =
      label.tone === 'accent' && Math.abs(luminance(palette.accent) - luminance(palette.case)) > 0.12
        ? palette.accent
        : palette.print;
    print(ctx, label.text, x, r.y + r.h - u * 0.3, color, Math.max(0.5, u * 0.018));
  }
  ctx.textAlign = 'left';
  ctx.letterSpacing = '0px';

  for (const lamp of layout.lamps) {
    const r = cellRect(g, lamp.row, lamp.col, lamp.span);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const radius = lampRadius(g);
    const ring = ctx.createLinearGradient(0, cy - radius * 1.4, 0, cy + radius * 1.4);
    ring.addColorStop(0, '#d9d6cc');
    ring.addColorStop(0.5, '#7e7b73');
    ring.addColorStop(1, '#3a3833');
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = u * 0.12;
    ctx.shadowOffsetY = u * 0.05;
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#0c0b0a';
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.06, 0, Math.PI * 2);
    ctx.fill();
  }

  // Screws only where there is metal to put them in.
  const margin = Math.min(g.field.x, g.height - g.field.y - g.field.h);
  if (appearance.frame === 'full' && margin > u * 0.7) {
    const r = u * 0.17;
    const inset = Math.min(margin * 0.5, u * 0.62);
    const bottom = g.height - inset;
    const count = Math.max(2, Math.round((g.width - inset * 2) / (u * 13)) + 1);
    for (let i = 0; i < count; i++) {
      const x = inset + ((g.width - inset * 2) * i) / (count - 1);
      screw(ctx, x, bottom, r, i + 1, palette.case);
      screw(ctx, x, inset, r, i + 40, palette.case);
    }
  }
  return canvas;
}

export const lampRadius = (g: Geometry): number => g.unit * 0.3;
