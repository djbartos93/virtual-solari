import type { Tile } from '@solari/core';
import {
  FLAP_FONT,
  fallAngle,
  flapAt,
  flapRect,
  flapState,
  paintCase,
  type Renderer,
  type Run,
  type Scene,
} from '@solari/flap';

/**
 * The obvious way to build this: six elements per cell and CSS 3D transforms. Only here to be measured
 * against the renderers that ship. It uses the same motion code, and touches only cells that moved.
 */
export class DomRenderer implements Renderer {
  readonly name = 'dom' as unknown as 'canvas2d';
  private root: HTMLElement;
  private scene!: Scene;
  private runs: readonly Run[] = [];
  private cells: {
    top: HTMLElement;
    bottom: HTMLElement;
    flaps: { front: HTMLElement; back: HTMLElement; box: HTMLElement }[];
    seen: string;
  }[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    const { layout, geometry: g, palette } = scene;
    this.root.replaceChildren(paintCase(layout, g, scene.appearance, palette));
    const style = document.createElement('style');
    style.textContent = `
      .c{position:absolute;perspective:${g.cellH * 4.5}px;font:600 ${g.cellH * 0.86}px ${FLAP_FONT};text-align:center;contain:strict}
      .h{position:absolute;left:0;right:0;height:50%;overflow:hidden;background:${palette.flap};color:${palette.inks[0]};backface-visibility:hidden}
      .t{top:0;border-radius:3px 3px 0 0}.b{top:50%;border-radius:0 0 3px 3px}
      .h i{position:absolute;left:0;right:0;height:200%;line-height:${g.cellH * 0.92}px;font-style:normal}.t i{top:0}.b i{bottom:0}
      .f{position:absolute;inset:0;transform-style:preserve-3d;will-change:transform}
      .f .b{top:0;transform:rotateX(180deg)}`;
    this.root.append(style);
    const half = (kind: string) => {
      const el = document.createElement('div');
      el.className = `h ${kind}`;
      el.append(document.createElement('i'));
      return el;
    };
    this.cells = layout.modules.map((m) => {
      const r = flapRect(g, m.row, m.col, m.span);
      const cell = document.createElement('div');
      cell.className = 'c';
      cell.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
      const top = half('t');
      const bottom = half('b');
      cell.append(top, bottom);
      const flaps = [0, 1].map(() => {
        const box = document.createElement('div');
        box.className = 'f';
        const front = half('t');
        const back = half('b');
        box.append(front, back);
        cell.append(box);
        return { box, front, back };
      });
      this.root.append(cell);
      return { top, bottom, flaps, seen: '' };
    });
  }

  setRuns(runs: readonly Run[]): void {
    this.runs = runs;
  }

  setLamps(): void {}

  draw(now: number): void {
    const { layout, timing } = this.scene;
    const text = (tile: Tile) => (tile.kind === 'char' ? tile.ch : tile.kind === 'word' ? tile.text : '');
    const write = (el: HTMLElement, tile: Tile) => {
      const next = text(tile);
      if (el.firstElementChild!.textContent !== next) el.firstElementChild!.textContent = next;
    };
    layout.modules.forEach((m, i) => {
      const run = this.runs[i]!;
      const cell = this.cells[i]!;
      const { tiles } = m.reel;
      const { released, landed } = flapState(run, now, timing.fall);
      if (released === landed && cell.seen === `${landed}`) return;
      cell.seen = released === landed ? `${landed}` : '';
      write(cell.top, tiles[flapAt(run, released, tiles.length)]!);
      write(cell.bottom, tiles[flapAt(run, landed, tiles.length)]!);
      cell.flaps.forEach((flap, j) => {
        const k = landed + j;
        if (k >= released) {
          flap.box.style.visibility = 'hidden';
          return;
        }
        const angle = fallAngle(now - run.start - k * run.period, timing.fall, k === run.steps - 1);
        flap.box.style.visibility = 'visible';
        flap.box.style.transform = `rotateX(${(-angle * 180) / Math.PI}deg)`;
        write(flap.front, tiles[flapAt(run, k, tiles.length)]!);
        write(flap.back, tiles[flapAt(run, k + 1, tiles.length)]!);
      });
    });
  }

  dispose(): void {
    this.root.replaceChildren();
  }
}
