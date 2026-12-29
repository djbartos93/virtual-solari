// Compares renderers with every flap turning. Usage: npm run bench [-- --quick]
// Results depend on the machine. The figures in docs/rendering.md say which one they came from.
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { createServer } from 'vite';
import { launch } from '../e2e/browser.mjs';

const seconds = process.argv.includes('--quick') ? 1 : 2.5;
const vite = await createServer({
  configFile: new URL('./vite.config.ts', import.meta.url).pathname,
  logLevel: 'error',
  server: { port: 0, strictPort: false },
});
await vite.listen();
const url = vite.resolvedUrls.local[0];
const browser = await launch();

const scenes = [
  { cols: 40, rows: 10, width: 1920, height: 1080, throttle: 1 },
  { cols: 80, rows: 24, width: 1920, height: 1080, throttle: 1 },
  { cols: 80, rows: 24, width: 3840, height: 2160, throttle: 1 },
  { cols: 80, rows: 24, width: 1920, height: 1080, throttle: 6 },
];
const results = [];
// One at a time on purpose: two boards sharing a GPU would measure each other.
for (const scene of scenes) {
  for (const kind of ['webgl2', 'canvas2d', 'dom']) {
    const page = await browser.newPage({ viewport: { width: scene.width, height: scene.height } });
    const cdp = await page.context().newCDPSession(page);
    await page.goto(url);
    await page.waitForFunction('window.ready');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: scene.throttle });
    await cdp.send('Performance.enable');
    const tasks = async () =>
      (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
    const before = await tasks();
    const r = await page.evaluate(
      ([k, c, ro, s]) => window.bench(k, c, ro, s),
      [kind, scene.cols, scene.rows, seconds],
    );
    const busy = (await tasks()) - before - r.setupMs / 1000;
    results.push({
      ...scene,
      kind,
      cells: scene.cols * scene.rows,
      fps: r.frames / r.seconds,
      mainThread: busy / (r.seconds + 0.5),
      ...r,
    });
    await page.close();
  }
}
await browser.close();
await vite.close();

const table = results.map((r) => ({
  board: `${r.cols}x${r.rows}`,
  screen: `${r.width}x${r.height}`,
  cpu: r.throttle > 1 ? `${r.throttle}x slower` : 'full',
  renderer: r.kind,
  fps: Number(r.fps.toFixed(0)),
  'script ms': Number(r.scriptMs.toFixed(2)),
  'main thread %': Number((r.mainThread * 100).toFixed(0)),
  'p95 ms': Number(r.p95Ms.toFixed(1)),
  'late %': Number((r.late * 100).toFixed(0)),
  'setup ms': Number(r.setupMs.toFixed(0)),
}));
console.log(cpus()[0].model);
console.table(table);
await mkdir(new URL('./results/', import.meta.url), { recursive: true });
await writeFile(
  new URL('./results/latest.json', import.meta.url),
  `${JSON.stringify({ machine: cpus()[0].model, date: new Date().toISOString(), results: table }, null, 2)}\n`,
);
