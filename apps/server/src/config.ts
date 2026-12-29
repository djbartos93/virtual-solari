import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  webDir: string;
  timezone: string;
  /** Undefined when management needs no token. */
  adminToken: string | undefined;
  /** True when the token was made up on first start, so the log should say what it is. */
  generatedToken: boolean;
  displayToken: string | undefined;
  secretsDir: string;
  seed: 'demo' | 'none';
  logLevel: string;
  trustProxy: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv, webDir: string): ServerConfig {
  const dataDir = resolve(env.SOLARI_DATA_DIR ?? 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  let adminToken = env.SOLARI_ADMIN_TOKEN || undefined;
  let generatedToken = false;
  if (env.SOLARI_AUTH === 'off') adminToken = undefined;
  else if (!adminToken) {
    const file = join(dataDir, 'admin-token');
    if (existsSync(file)) adminToken = readFileSync(file, 'utf8').trim();
    else {
      adminToken = randomBytes(18).toString('base64url');
      writeFileSync(file, `${adminToken}\n`, { mode: 0o600 });
      generatedToken = true;
    }
  }
  const port = Number(env.SOLARI_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`SOLARI_PORT is not a port: ${env.SOLARI_PORT}`);

  return {
    host: env.SOLARI_HOST ?? '0.0.0.0',
    port,
    dataDir,
    webDir: resolve(env.SOLARI_WEB_DIR ?? webDir),
    timezone: env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    adminToken,
    generatedToken,
    displayToken: env.SOLARI_DISPLAY_TOKEN || undefined,
    secretsDir: env.SOLARI_SECRETS_DIR ?? '/run/secrets',
    seed: env.SOLARI_SEED === 'demo' ? 'demo' : 'none',
    logLevel: env.SOLARI_LOG_LEVEL ?? 'info',
    trustProxy: env.SOLARI_TRUST_PROXY === 'true',
  };
}
