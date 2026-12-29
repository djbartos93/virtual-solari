import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from './browser.mjs';
import { startServer } from './server.mjs';

let browser;
let server;
let page;
const errors = [];
before(async () => {
  [browser, server] = await Promise.all([launch(), startServer()]);
  page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => errors.push(e.message));
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

test('signing in needs the right token', async () => {
  await page.goto(`${server.url}/admin/`);
  await page.getByLabel('Management token').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').getByText('not right').waitFor();
  await page.getByLabel('Management token').fill('admin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Boards', exact: true }).waitFor();
});

test('a board made from a template can be edited and saved', async () => {
  await page.getByRole('button', { name: /Homelab operations/ }).click();
  await page.waitForURL(/#\/boards\/homelab/);
  await page.getByRole('tab', { name: 'Hardware' }).click();
  const width = page.getByLabel('Width').first();
  await width.fill('56');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Saved' }).waitFor();
  assert.equal((await server.api('GET', '/boards/homelab')).hardware.cols, 56);
});

test('a board that is not valid cannot be saved, and the page says why', async () => {
  await page.getByLabel('Width').first().fill('4');
  await page.getByRole('alert').first().waitFor();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  if (await save.isEnabled()) await save.click();
  await page.waitForTimeout(500);
  assert.equal((await server.api('GET', '/boards/homelab')).hardware.cols, 56);
  await page.getByLabel('Width').first().fill('56');
});

test('a region can be moved with the keyboard', async () => {
  await page.getByRole('tab', { name: 'Content' }).click();
  const part = page.locator('[aria-label*="Arrow keys move it"]').last();
  const before = await part.getAttribute('aria-label');
  await part.focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  assert.notEqual(
    await page.locator('[aria-label*="Arrow keys move it"]').last().getAttribute('aria-label'),
    before,
  );
});

test('a message posted here reaches an open display', async () => {
  const display = await browser.newPage();
  await display.goto(`${server.url}/b/homelab?name=rack`);
  await display.getByRole('img', { name: /Living room/i }).waitFor();
  await page.goto(`${server.url}/admin/#/messages`);
  await page.getByRole('button', { name: 'New message' }).click();
  await page.getByLabel('Message', { exact: true }).fill('COFFEE IS READY');
  await page.getByText('Over everything').click();
  await page.getByRole('button', { name: 'Post message' }).click();
  await display.getByRole('img', { name: 'COFFEE IS READY' }).waitFor({ timeout: 5000 });
  await page.goto(`${server.url}/admin/#/displays`);
  await page.getByRole('cell', { name: 'rack' }).waitFor();
  await display.close();
});

test('nothing went wrong in the page along the way', () => assert.deepEqual(errors, []));
