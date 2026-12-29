import { chromium } from 'playwright';

/** Uses installed Chrome if there is one, else the Chromium that `npx playwright install` fetches. */
export async function launch() {
  const autoplay = '--autoplay-policy=no-user-gesture-required';
  const args =
    process.platform === 'darwin'
      ? [autoplay, '--use-angle=metal', '--enable-gpu']
      : [autoplay, '--enable-gpu', '--ignore-gpu-blocklist'];
  try {
    return await chromium.launch({ channel: 'chrome', args });
  } catch {
    return chromium.launch({ args });
  }
}
