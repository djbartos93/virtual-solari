// Runs the server from source with both web apps on Vite. Ctrl-C stops all three.
import { spawn } from 'node:child_process';

const port = process.env.SOLARI_PORT ?? '8080';
const env = {
  SOLARI_AUTH: 'off',
  SOLARI_SEED: 'demo',
  SOLARI_HOST: '127.0.0.1',
  ...process.env,
  SOLARI_PORT: port,
  SOLARI_DEV: '1',
  SOLARI_DEV_SERVER: `http://127.0.0.1:${port}`,
};
const root = new URL('..', import.meta.url).pathname;
const children = [
  spawn(process.execPath, ['--watch', '--watch-preserve-output', 'apps/server/src/main.ts'], {
    cwd: root,
    env,
    stdio: 'inherit',
  }),
  ...['display', 'admin'].map((app) =>
    spawn(
      process.execPath,
      ['node_modules/vite/bin/vite.js', `apps/${app}`, '--config', `apps/${app}/vite.config.ts`],
      { cwd: root, env, stdio: 'inherit' },
    ),
  ),
];
let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
};
for (const child of children) child.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
console.log('Boards on http://localhost:5173/ and management on http://localhost:5174/admin/');
