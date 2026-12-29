import '@fontsource/barlow-condensed/latin-600.css';
import { BoardSchema, buildLayout } from '@solari/core';
import {
  Canvas2DRenderer,
  computeGeometry,
  FLAP_FONT,
  paletteFor,
  type Renderer,
  type Run,
  restingRun,
  timing,
  WebGLRenderer,
} from '@solari/flap';
import { DomRenderer } from './dom.ts';

export interface BenchResult {
  frames: number;
  seconds: number;
  /** Script time per frame, milliseconds. */
  scriptMs: number;
  /** Frame intervals: median, 95th percentile and share longer than 1.5 screen refreshes. */
  medianMs: number;
  p95Ms: number;
  late: number;
  setupMs: number;
}

/** Every module on the board turning the whole time, which real boards only do for a moment. */
async function bench(
  kind: 'webgl2' | 'canvas2d' | 'dom',
  cols: number,
  rows: number,
  seconds: number,
  moving = true,
): Promise<BenchResult> {
  await document.fonts.load(`600 40px ${FLAP_FONT}`);
  const host = document.getElementById('b')!;
  host.replaceChildren();
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  if (kind !== 'dom') host.append(canvas);
  const renderer: Renderer =
    kind === 'webgl2'
      ? new WebGLRenderer(canvas)
      : kind === 'canvas2d'
        ? new Canvas2DRenderer(canvas)
        : new DomRenderer(host);

  const board = BoardSchema.parse({ id: 'b', name: 'b', hardware: { cols, rows }, pages: [{ id: 'p' }] });
  const layout = buildLayout(board.hardware);
  const time = timing(15, 105);
  const clock = () => performance.now() / 1000;
  const t0 = performance.now();
  renderer.setScene({
    layout,
    appearance: board.appearance,
    palette: paletteFor(board.appearance),
    geometry: computeGeometry(
      layout,
      board.appearance,
      Math.round(innerWidth * devicePixelRatio),
      Math.round(innerHeight * devicePixelRatio),
    ),
    timing: time,
  });
  const runs = layout.modules.map(
    (_, i): Run =>
      moving
        ? {
            start: clock() + (i % 97) / 400,
            period: time.period * (0.97 + (i % 13) / 200),
            steps: 100_000,
            from: i % 60,
            base: i % 60,
            inkFrom: 0,
            inkTo: 0,
            inkSwitch: 0,
          }
        : restingRun(i % 60),
  );
  renderer.setRuns(runs, clock());
  renderer.draw(clock(), 1);
  const setupMs = performance.now() - t0;

  const intervals: number[] = [];
  let script = 0;
  let last = 0;
  const end = clock() + seconds + 0.5;
  const begin = clock() + 0.5;
  await new Promise<void>((resolve) => {
    const tick = (stamp: number) => {
      const start = performance.now();
      renderer.draw(clock(), 1);
      if (clock() > begin) {
        script += performance.now() - start;
        if (last) intervals.push(stamp - last);
        last = stamp;
      }
      if (clock() < end) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  renderer.dispose();
  const sorted = [...intervals].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.floor((sorted.length - 1) * p)] ?? 0;
  return {
    frames: intervals.length,
    seconds,
    setupMs,
    scriptMs: script / Math.max(1, intervals.length),
    medianMs: at(0.5),
    p95Ms: at(0.95),
    late: intervals.filter((v) => v > 25).length / Math.max(1, intervals.length),
  };
}

Object.assign(window, { bench, ready: true });
