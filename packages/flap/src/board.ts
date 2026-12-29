import {
  type Appearance,
  type BoardFace,
  buildLayout,
  type Frame,
  type Layout,
  type Level,
  targetFor,
  withClocks,
} from '@solari/core';
import { FLAP_FONT, FLAP_WEIGHT, sampleText } from './atlas.ts';
import { Canvas2DRenderer } from './canvas2d.ts';
import { computeGeometry, type Geometry } from './geometry.ts';
import {
  currentTarget,
  hash,
  landingsBetween,
  type MotionTiming,
  type Run,
  restingRun,
  retarget,
  runEnd,
  timing,
} from './motion.ts';
import { paletteFor } from './palette.ts';
import type { LampState, Renderer } from './renderer.ts';
import type { FlapSound } from './sound.ts';
import { LAMP_FADE, WebGLRenderer } from './webgl.ts';

export interface FlapBoardOptions {
  renderer?: 'auto' | 'webgl2' | 'canvas2d';
  /** Upper bound on device pixels per CSS pixel. 4K panels on small computers benefit from 1. */
  maxPixelRatio?: number;
  /** Go straight to each frame without turning flaps. For thumbnails and reduced motion. */
  still?: boolean;
  sound?: FlapSound;
  /** Corrects a display clock that is off. Added to Date.now(). */
  clockOffset?: () => number;
}

export interface BoardStats {
  renderer: string;
  fps: number;
  /** Mean CPU time spent per drawn frame, milliseconds. */
  cpuMs: number;
  frames: number;
  modules: number;
  turning: boolean;
}

const seconds = () => performance.now() / 1000;
const BRIGHTNESS = { on: 1, dim: 0.32, off: 0 };
const POWER_FADE = 1.4;

/**
 * A split-flap board in a canvas. Give it a face (what it is made of) and frames (what it should say).
 * It draws only while something is moving. A board at rest uses no CPU or GPU time.
 */
export class FlapBoard {
  private container: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private renderer!: Renderer;
  private options: FlapBoardOptions;
  private face: BoardFace | undefined;
  private layout: Layout | undefined;
  private frame: Frame | undefined;
  private runs: Run[] = [];
  private lamps: LampState[] = [];
  private time: MotionTiming = timing(15, 105);
  private power = { from: 1, to: 1, at: -1000 };
  private busyUntil = 0;
  private raf = 0;
  private clockTimer: ReturnType<typeof setTimeout> | undefined;
  private lastDraw = 0;
  private observer: ResizeObserver;
  private stat = { frames: 0, cpu: 0, elapsed: 0 };
  private generation = 0;
  private disposed = false;
  private restoring: ReturnType<typeof setTimeout> | undefined;
  geometry: Geometry | undefined;

  constructor(container: HTMLElement, options: FlapBoardOptions = {}) {
    this.container = container;
    this.options = options;
    this.createCanvas(options.renderer ?? 'auto');
    this.observer = new ResizeObserver(() => this.rebuild());
    this.observer.observe(container);
  }

  private createCanvas(kind: 'auto' | 'webgl2' | 'canvas2d'): void {
    this.canvas?.remove();
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'display:block;width:100%;height:100%';
    this.container.append(this.canvas);
    if (kind === 'canvas2d') {
      this.renderer = new Canvas2DRenderer(this.canvas);
      return;
    }
    try {
      this.renderer = new WebGLRenderer(this.canvas);
    } catch (error) {
      if (kind === 'webgl2') throw error;
      console.warn('Falling back to Canvas 2D:', (error as Error).message);
      this.createCanvas('canvas2d');
      return;
    }
    // Drivers do reset on machines that run for months. Start again on a new canvas, and give up on
    // WebGL if a context does not come back.
    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      if (this.disposed || this.restoring) return;
      this.restoring = setTimeout(() => {
        this.restoring = undefined;
        this.createCanvas('auto');
        this.rebuild();
      }, 1000);
    });
  }

  get rendererName(): Renderer['name'] {
    return this.renderer.name;
  }

  async setFace(face: BoardFace): Promise<void> {
    const generation = ++this.generation;
    const layout = buildLayout(face.hardware);
    const text = `${sampleText(layout)}${face.appearance.title}${face.appearance.subtitle}`;
    // The atlas is a picture of the font, so the font has to be there first. Carry on without it if it
    // cannot be loaded; a board in Arial Narrow beats no board.
    await Promise.race([
      Promise.allSettled([500, FLAP_WEIGHT].map((w) => document.fonts.load(`${w} 40px ${FLAP_FONT}`, text))),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (generation !== this.generation || this.disposed) return;

    // Modules that are still in the same place keep their position, so an edit does not reset the board.
    const before = new Map<string, Run>();
    this.layout?.modules.forEach((m, i) => {
      before.set(`${m.row},${m.col},${m.span},${m.reel.tiles.length}`, this.runs[i]!);
    });
    this.face = face;
    this.layout = layout;
    this.time = timing(face.motion.flapsPerSecond, face.motion.fallMs);
    this.runs = layout.modules.map((m) => {
      const run = before.get(`${m.row},${m.col},${m.span},${m.reel.tiles.length}`);
      if (!run) return restingRun();
      const { index, ink } = currentTarget(run, m.reel.tiles.length);
      return restingRun(index, ink);
    });
    this.lamps = layout.lamps.map(() => ({ level: 'off', previous: 'off', changedAt: -1000 }));
    this.rebuild();
    if (this.frame) this.setFrame(this.frame);
  }

  private rebuild(): void {
    if (!this.layout || !this.face || this.disposed) return;
    const ratio = Math.min(devicePixelRatio || 1, this.options.maxPixelRatio ?? 2);
    const width = Math.round(this.container.clientWidth * ratio);
    const height = Math.round(this.container.clientHeight * ratio);
    if (width < 2 || height < 2) return;
    this.geometry = computeGeometry(this.layout, this.face.appearance, width, height);
    this.renderer.setScene({
      layout: this.layout,
      appearance: this.face.appearance as Appearance,
      palette: paletteFor(this.face.appearance),
      geometry: this.geometry,
      timing: this.time,
    });
    this.renderer.setRuns(this.runs, seconds());
    this.renderer.setLamps(this.lamps);
    this.wake(0.05);
  }

  setFrame(frame: Frame): void {
    this.frame = frame;
    if (!this.layout || !this.face) return;
    const now = seconds();
    const target = BRIGHTNESS[frame.power];
    if (target !== this.power.to) {
      this.power = { from: this.brightness(now), to: target, at: now };
      this.wake(POWER_FADE + 0.1);
    }
    this.apply(now);
    this.scheduleClock();
  }

  private wallClock(): number {
    return Date.now() + (this.options.clockOffset?.() ?? 0);
  }

  /** Points every module at what the current frame says. */
  private apply(now: number): void {
    const { frame, layout, face } = this;
    if (!frame || !layout || !face) return;
    const wanted = { text: withClocks(frame, this.wallClock()), ink: frame.ink };
    const { stagger, staggerMs, maxFlaps } = face.motion;
    let changed = false;
    let until = this.busyUntil;
    layout.modules.forEach((m, i) => {
      const run = this.runs[i]!;
      const length = m.reel.tiles.length;
      const { index, ink } = targetFor(m, wanted);
      const plain = index === 0 || m.reel.tiles[index]!.kind !== 'char';
      const current = currentTarget(run, length);
      // Ink on a blank or a colour flap cannot be seen, so it is no reason to turn.
      const target = { index, ink: plain && index === current.index ? current.ink : ink };
      const seed = hash(m.row * 211 + m.col);
      if (this.options.still) {
        if (current.index !== target.index || current.ink !== target.ink) {
          this.runs[i] = restingRun(target.index, target.ink);
          changed = true;
        }
        return;
      }
      const spread =
        stagger === 'none'
          ? 0
          : stagger === 'random'
            ? seed
            : (m.col / layout.cols) * 0.8 + (m.row / layout.rows) * 0.2;
      // No two motors run at quite the same speed.
      const time = { ...this.time, period: this.time.period * (0.97 + seed * 0.06) };
      const next = retarget(
        run,
        target,
        now,
        (spread * staggerMs) / 1000 + seed * 0.03,
        { length, maxFlaps },
        time,
      );
      if (next !== run) {
        this.runs[i] = next;
        changed = true;
        until = Math.max(until, runEnd(next, this.time.fall));
      }
    });

    layout.lamps.forEach((socket, i) => {
      const level: Level =
        frame.lamps.find((l) => l.row === socket.row && l.col === socket.col)?.level ?? 'off';
      const lamp = this.lamps[i]!;
      if (lamp.level === level) return;
      this.lamps[i] = { level, previous: lamp.level, changedAt: this.options.still ? -1000 : now };
      until = Math.max(until, now + LAMP_FADE);
      changed = true;
    });

    if (!changed) return;
    this.renderer.setRuns(this.runs, now);
    this.renderer.setLamps(this.lamps);
    this.wake(until - now + 0.05);
  }

  private scheduleClock(): void {
    clearTimeout(this.clockTimer);
    if (!this.frame?.clocks.length || this.disposed) return;
    const each = this.frame.clocks.some((c) => c.format.includes('s')) ? 1000 : 60_000;
    // Land a few milliseconds after the change, never before it.
    this.clockTimer = setTimeout(
      () => {
        this.apply(seconds());
        this.scheduleClock();
      },
      Math.min(each - (this.wallClock() % each) + 8, 15_000),
    );
  }

  /** Turns every module through one full revolution, as a service engineer would. */
  exercise(): void {
    const now = seconds();
    this.runs = this.layout!.modules.map((m, i) => {
      const run = this.runs[i]!;
      const length = m.reel.tiles.length;
      if (runEnd(run, this.time.fall) > now) return run;
      const { index, ink } = currentTarget(run, length);
      return {
        start: now + hash(i) * 0.4,
        period: this.time.period * (0.97 + hash(i) * 0.06),
        steps: length,
        from: index,
        base: index,
        inkFrom: ink,
        inkTo: ink,
        inkSwitch: 0,
      };
    });
    this.renderer.setRuns(this.runs, now);
    this.wake(Math.max(...this.runs.map((r) => runEnd(r, this.time.fall))) - now + 0.05);
  }

  private brightness(now: number): number {
    if (this.options.still) return this.power.to;
    const t = Math.min(Math.max((now - this.power.at) / POWER_FADE, 0), 1);
    return this.power.from + (this.power.to - this.power.from) * t * t * (3 - 2 * t);
  }

  private wake(duration: number): void {
    this.busyUntil = Math.max(this.busyUntil, seconds() + duration);
    if (!this.raf) {
      this.lastDraw = seconds();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  private tick = (): void => {
    const now = seconds();
    const elapsed = now - this.lastDraw;
    this.renderer.draw(now, this.brightness(now));
    this.stat.cpu += seconds() - now;
    this.stat.elapsed += elapsed;
    this.stat.frames++;
    const { sound } = this.options;
    if (sound?.running) this.playLandings(sound, now, elapsed);
    this.lastDraw = now;
    if (now < this.busyUntil) this.raf = requestAnimationFrame(this.tick);
    else {
      this.raf = 0;
      sound?.setTurning(false);
    }
  };

  private playLandings(sound: FlapSound, now: number, elapsed: number): void {
    let count = 0;
    let where = 0;
    this.layout!.modules.forEach((m, i) => {
      const landed = landingsBetween(this.runs[i]!, this.lastDraw, now, this.time.fall);
      count += landed;
      where += landed * m.col;
    });
    sound.setTurning(true);
    if (count > 0) sound.land(count, (where / count / this.layout!.cols) * 2 - 1, elapsed);
  }

  /** Figures since the last call. */
  stats(): BoardStats {
    const { frames, cpu, elapsed } = this.stat;
    this.stat = { frames: 0, cpu: 0, elapsed: 0 };
    return {
      renderer: this.renderer.name,
      fps: elapsed > 0 ? frames / elapsed : 0,
      cpuMs: frames > 0 ? (cpu / frames) * 1000 : 0,
      frames,
      modules: this.layout?.modules.length ?? 0,
      turning: this.raf !== 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.clockTimer);
    clearTimeout(this.restoring);
    this.observer.disconnect();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
