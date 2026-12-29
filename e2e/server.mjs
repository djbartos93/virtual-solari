import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** The built server in its own process and its own data folder. Run `npm run build` first. */
export async function startServer(extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'solari-e2e-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let child;
  const up = async () => {
    child = spawn(process.execPath, [new URL('../apps/server/dist/main.mjs', import.meta.url).pathname], {
      env: {
        ...process.env,
        SOLARI_HOST: '127.0.0.1',
        SOLARI_PORT: String(port),
        SOLARI_DATA_DIR: dir,
        SOLARI_ADMIN_TOKEN: 'admin',
        SOLARI_LOG_LEVEL: 'warn',
        ...extra,
      },
      stdio: 'inherit',
    });
    for (let i = 0; i < 100; i++) {
      if (
        await fetch(`${url}/api/v1/health`).then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('The server did not start');
  };
  const down = () =>
    new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill('SIGTERM');
    });
  await up();
  return {
    url,
    up,
    down,
    stop: async () => {
      await down();
      await rm(dir, { recursive: true, force: true });
    },
    api: async (method, path, body) => {
      const r = await fetch(`${url}/api/v1${path}`, {
        method,
        headers: { authorization: 'Bearer admin', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    },
  };
}
