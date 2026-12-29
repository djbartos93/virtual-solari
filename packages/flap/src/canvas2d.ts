import { makeCanvas, printTile } from './atlas.ts';
import { lampRadius, paintCase } from './case.ts';
import { cellRect, flapRect, type Rect } from './geometry.ts';
import { fallAngle, flapAt, flapState, type Run, runEnd } from './motion.ts';
import { mix, rgb } from './palette.ts';
import type { LampState, Renderer, Scene } from './renderer.ts';
import { lampColor } from './webgl.ts';

/**
 * Canvas 2D renderer. For browsers without WebGL2, and for thumbnails, where a page may show more boards
 * than the browser allows WebGL contexts. Repaints only modules that are moving.
 */
export class Canvas2DRenderer implements Renderer {
  readonly name = 'canvas2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private scene: Scene | undefined;
  private runs: readonly Run[] = [];
  private lamps: readonly LampState[] = [];
  private background = makeCanvas(1, 1);
  private faces = new Map<string, HTMLCanvasElement>();
  private dirty = new Set<number>();
  private everything = true;
  private brightness = 1;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.canvas = canvas;
    this.ctx = ctx;
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    this.faces.clear();
    this.canvas.width = scene.geometry.width;
    this.canvas.height = scene.geometry.height;
    paintCase(scene.layout, scene.geometry, scene.appearance, scene.palette, this.background);
    this.everything = true;
  }

  setRuns(runs: readonly Run[]): void {
    runs.forEach((run, i) => {
      if (run !== this.runs[i]) this.dirty.add(i);
    });
    this.runs = [...runs];
  }

  setLamps(lamps: readonly LampState[]): void {
    this.lamps = lamps;
  }

  /** A whole printed face, lit as if hanging still. */
  private face(reelId: number, index: number, ink: number, size: Rect): HTMLCanvasElement {
    const key = `${reelId}:${index}:${ink}`;
    let canvas = this.faces.get(key);
    if (canvas) return canvas;
    const { layout, palette, geometry } = this.scene!;
    const tile = layout.reels[reelId]!.tiles[index]!;
    canvas = makeCanvas(size.w, size.h);
    const { width: w, height: h } = canvas;
    const ctx = canvas.getContext('2d')!;
    printTile(ctx, tile, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = palette.inks[ink]!;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle =
      (tile.kind === 'chip'
        ? palette.chips[tile.color]
        : tile.kind === 'word'
          ? tile.background
          : undefined) ?? palette.flap;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Math.min(geometry.unit * 0.07, h * 0.1));
    ctx.fill();
    ctx.globalCompositeOperation = 'source-atop';
    const light = ctx.createLinearGradient(0, 0, 0, h);
    light.addColorStop(0, 'rgba(0,0,0,.34)');
    light.addColorStop(0.09, 'rgba(255,255,255,.05)');
    light.addColorStop(0.49, 'rgba(0,0,0,.06)');
    light.addColorStop(0.51, `rgba(0,0,0,${h < 60 ? 0.12 : 0.28})`);
    light.addColorStop(0.56, 'rgba(255,255,255,.04)');
    light.addColorStop(1, 'rgba(0,0,0,.08)');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    // Same reasoning as in the shader: thin and faint when small.
    const slit = h * 0.013;
    ctx.fillRect(0, h / 2 - slit / 2, w, slit);
    this.faces.set(key, canvas);
    return canvas;
  }

  private drawModule(i: number, now: number): boolean {
    const { geometry: g, layout, timing } = this.scene!;
    const module = layout.modules[i]!;
    const run = this.runs[i];
    if (!run) return false;
    const { ctx } = this;
    const length = module.reel.tiles.length;
    const r = flapRect(g, module.row, module.col, module.span);
    const cell = cellRect(g, module.row, module.col, module.span);
    const half = r.h / 2;
    const hinge = r.y + half;
    ctx.drawImage(this.background, cell.x, cell.y, cell.w, cell.h, cell.x, cell.y, cell.w, cell.h);

    const at = (step: number) =>
      this.face(module.reel.id, flapAt(run, step, length), step < run.inkSwitch ? run.inkFrom : run.inkTo, r);
    const { released, landed } = flapState(run, now, timing.fall);
    const top = at(released);
    ctx.drawImage(top, 0, 0, top.width, top.height / 2, r.x, r.y, r.w, half);
    const bottom = at(landed);
    ctx.drawImage(bottom, 0, bottom.height / 2, bottom.width, bottom.height / 2, r.x, hinge, r.w, half);

    const flying: { k: number; theta: number }[] = [];
    for (let k = landed; k < released; k++) {
      flying.push({
        k,
        theta: fallAngle(now - run.start - k * run.period, timing.fall, k === run.steps - 1),
      });
    }
    if (flying.length === 2 && flying[1]!.theta < Math.PI / 2) flying.reverse();
    for (const { k, theta } of flying) {
      const upper = theta < Math.PI / 2;
      const height = Math.abs(Math.cos(theta)) * half;
      const lean = Math.sin(theta);
      const grow = r.w * lean * 0.05;
      const shadow = Math.min(half, half * Math.max(0, 1.08 * lean - Math.cos(theta)));
      if (shadow > 0) {
        ctx.fillStyle = `rgba(0,0,0,${0.45 * lean})`;
        ctx.fillRect(r.x, hinge, r.w, shadow);
      }
      const image = at(upper ? k : k + 1);
      const y = upper ? hinge - height : hinge;
      ctx.drawImage(
        image,
        0,
        upper ? 0 : image.height / 2,
        image.width,
        image.height / 2,
        r.x - grow / 2,
        y,
        r.w + grow,
        height,
      );
      ctx.fillStyle = upper
        ? `rgba(0,0,0,${0.7 * lean})`
        : `rgba(255,248,230,${0.13 * Math.max(0, Math.sin(theta * 1.3 - 1.1))})`;
      ctx.fillRect(r.x - grow / 2, y, r.w + grow, height);
    }
    if (this.brightness < 1) {
      ctx.fillStyle = `rgba(0,0,0,${1 - this.brightness})`;
      ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
    }
    return now < runEnd(run, timing.fall);
  }

  draw(now: number, brightness: number): void {
    if (!this.scene) return;
    const { ctx } = this;
    const { geometry: g, layout } = this.scene;
    if (brightness !== this.brightness) this.everything = true;
    this.brightness = brightness;
    if (this.everything) {
      ctx.drawImage(this.background, 0, 0);
      if (brightness < 1) {
        ctx.fillStyle = `rgba(0,0,0,${1 - brightness})`;
        ctx.fillRect(0, 0, g.width, g.height);
      }
      for (let i = 0; i < layout.modules.length; i++) this.dirty.add(i);
      this.everything = false;
    }
    for (const i of this.dirty) if (!this.drawModule(i, now)) this.dirty.delete(i);

    layout.lamps.forEach((socket, i) => {
      const r = cellRect(g, socket.row, socket.col, socket.span);
      const [cr, cg, cb] = lampColor(this.lamps[i], now, this.scene!).map((v) => Math.round(v * 255));
      const on = Math.max(cr!, cg!, cb!) / 255;
      const [x, y, radius] = [r.x + r.w / 2, r.y + r.h / 2, lampRadius(g)];
      const lens = ctx.createRadialGradient(x, y, 0, x, y, radius);
      const glass = rgb(mix('#24211e', '#000000', 1 - brightness)).map((v) => Math.round(v * 255));
      const color = on > 0.02 ? `rgb(${cr},${cg},${cb})` : `rgb(${glass})`;
      lens.addColorStop(0, on > 0.02 ? '#fffbe8' : color);
      lens.addColorStop(0.55, color);
      lens.addColorStop(1, color);
      ctx.fillStyle = lens;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  dispose(): void {
    this.faces.clear();
  }
}
