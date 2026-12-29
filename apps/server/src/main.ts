import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.ts';
import { startServer } from './server.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Bundled, the web files sit next to this file. From source, they are in the dist folders of the apps.
const config = loadConfig(process.env, resolve(here, process.env.SOLARI_DEV ? '../dist/web' : 'web'));
const server = await startServer(config);
const { log } = server.app;

log.info(`Boards at ${server.address}/ and management at ${server.address}/admin/`);
if (config.generatedToken)
  log.info(`Management token (kept in ${config.dataDir}/admin-token): ${config.adminToken}`);
if (!config.adminToken)
  log.warn('Management is open to anyone who can reach this address, because SOLARI_AUTH is off');

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    setTimeout(() => process.exit(1), 8000).unref();
    server.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
