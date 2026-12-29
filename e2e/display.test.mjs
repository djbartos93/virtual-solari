import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import { launch } from './browser.mjs';
import { startServer } from './server.mjs';

let browser;
let server;
before(async () => {
  [browser, server] = await Promise.all([launch(), startServer()]);
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

const board = (text) => ({
  id: 'hall',
  name: 'Hall',
  hardware: { cols: 16, rows: 3 },
  pages: [{ id: 'p', regions: [{ type: 'text', row: 1, col: 0, cols: 16, text }] }],
});
const reads = (page, text) => page.getByRole('img', { name: text }).waitFor({ timeout: 10_000 });

/** Two equal pictures 400 ms apart mean every flap has landed. */
async function settled(page) {
  let last = await page.screenshot();
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(400);
    const next = await page.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error('The board never came to rest');
}

for (const renderer of ['webgl2', 'canvas2d']) {
  test(`a board turns to new text, using ${renderer}`, async () => {
    await server
      .api('PUT', '/boards/hall', board('FIRST'))
      .catch(() => server.api('POST', '/boards', board('FIRST')));
    const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(`${server.url}/b/hall?motion=full&renderer=${renderer}`);
    await reads(page, 'FIRST');
    const at = await settled(page);
    await server.api('PUT', '/boards/hall', board('SECOND'));
    await reads(page, 'SECOND');
    await page.waitForTimeout(400);
    const turning = await page.screenshot();
    const done = await settled(page);
    assert.notDeepEqual(turning, at);
    assert.notDeepEqual(done, turning);
    assert.notDeepEqual(done, at);
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('a display keeps its board while the server is away, and catches up after', async () => {
  await server
    .api('PUT', '/boards/hall', board('BEFORE'))
    .catch(() => server.api('POST', '/boards', board('BEFORE')));
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  await page.goto(`${server.url}/b/hall`);
  await reads(page, 'BEFORE');
  await server.down();
  await page.waitForTimeout(1500);
  await reads(page, 'BEFORE');
  await server.up();
  await server.api('PUT', '/boards/hall', board('AFTER'));
  await reads(page, 'AFTER');
  await page.close();
});

test('a board that does not exist says so, and appears once it is made', async () => {
  const page = await browser.newPage();
  await page.goto(`${server.url}/b/future`);
  await page.getByRole('status').waitFor();
  await server.api('POST', '/boards', { ...board('HERE NOW'), id: 'future' });
  await reads(page, 'HERE NOW');
  assert.equal(await page.getByRole('status').isVisible(), false);
  await page.close();
});

test('losing the graphics context does not lose the board', async () => {
  await server
    .api('PUT', '/boards/hall', board('STEADY'))
    .catch(() => server.api('POST', '/boards', board('STEADY')));
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  // Without preserveDrawingBuffer the screenshot is the only honest view of the canvas.
  await page.goto(`${server.url}/b/hall?motion=still&renderer=webgl2`);
  await reads(page, 'STEADY');
  await page.waitForTimeout(500);
  const good = await page.screenshot();
  await page.evaluate(async () => {
    const lose = [...document.querySelectorAll('canvas')]
      .map((c) => c.getContext('webgl2'))
      .find(Boolean)
      .getExtension('WEBGL_lose_context');
    lose.loseContext();
    await new Promise((r) => setTimeout(r, 200));
    lose.restoreContext();
  });
  await page.waitForTimeout(1500);
  assert.deepEqual(await page.screenshot(), good);
  await page.close();
});

test('flaps click when sound is on, from a recording if there is one', async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  await page.addInitScript(() => {
    window.clicks = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.clicks.push(this.buffer?.duration);
      return start.apply(this, args);
    };
  });
  const sound = (pack, text) => ({ ...board(text), id: 'loud', sound: { enabled: true, volume: 0.5, pack } });
  await server.api('POST', '/boards', sound('builtin', 'CLICK'));
  await page.goto(`${server.url}/b/loud?motion=full`);
  await page.waitForFunction(() => window.clicks.length > 10);

  // A quarter of a second of silence as WAV, which no synthesised click lasts.
  const samples = 2000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  const put = await fetch(`${server.url}/api/v1/sounds/mine/flap-1.wav`, {
    method: 'PUT',
    headers: { authorization: 'Bearer admin', 'content-type': 'audio/wav' },
    body: wav,
  });
  assert.equal(put.status, 201);
  await server.api('PUT', '/boards/loud', sound('mine', 'CLACK'));
  await page.waitForFunction(() => window.clicks.some((d) => Math.abs(d - 0.25) < 0.01));
  await page.close();
});

test('the shader and the TypeScript motion code agree', async () => {
  const vite = await createServer({
    configFile: new URL('../bench/vite.config.ts', import.meta.url).pathname,
    logLevel: 'error',
    server: { port: 0, strictPort: false },
  });
  await vite.listen();
  try {
    const page = await browser.newPage();
    await page.goto(`${vite.resolvedUrls.local[0]}shader.html`);
    await page.waitForFunction('window.ready');
    const result = await page.evaluate(() => window.shaderMismatches(2000));
    assert.equal(result.compared, 2000);
    assert.ok(result.airborne > 500, `only ${result.airborne} flaps were in the air`);
    assert.deepEqual(result.wrong, []);
    await page.close();
  } finally {
    await vite.close();
  }
});
