import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Credentials in source configuration.
 *
 * A value may be written literally, or as `${env:SOLARI_SECRET_LINEAR}` or `${file:linear-token}`.
 * Environment names must start with SOLARI_SECRET_ and files must be directly inside the secrets
 * directory, so the management interface cannot be used to read anything else from the host.
 */

export const REDACTED = '••••••••';

const REFERENCE = /\$\{(env|file):([^}]+)\}/g;

export function resolveSecrets<T>(value: T, secretsDir: string, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === 'string') {
    return value.replace(REFERENCE, (_, kind: string, name: string) => {
      if (kind === 'env') {
        if (!name.startsWith('SOLARI_SECRET_'))
          throw new Error(`Environment variable ${name} must start with SOLARI_SECRET_`);
        const found = env[name];
        if (found === undefined) throw new Error(`Environment variable ${name} is not set`);
        return found;
      }
      if (!/^[\w.-]+$/.test(name) || name.startsWith('.'))
        throw new Error(`"${name}" is not a secret file name`);
      try {
        return readFileSync(join(secretsDir, name), 'utf8').trim();
      } catch {
        throw new Error(`Secret file ${name} could not be read`);
      }
    }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => resolveSecrets(v, secretsDir, env)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, resolveSecrets(v, secretsDir, env)]),
    ) as T;
  }
  return value;
}

const isReference = (v: unknown) => typeof v === 'string' && /^\$\{(env|file):[^}]+\}$/.test(v);

type Config = Record<string, unknown>;

/** `headers.*` covers every key of an object, and `urls.*` every entry of a list. */
const mapSecrets = (
  config: Config,
  paths: readonly string[],
  fn: (value: unknown, path: string[]) => unknown,
): Config => {
  const out = structuredClone(config);
  for (const path of paths) {
    const [head = '', tail] = path.split('.');
    if (!Object.hasOwn(out, head)) continue;
    if (tail === undefined) out[head] = fn(out[head], [head]);
    else if (out[head] && typeof out[head] === 'object') {
      const nested = out[head] as Config;
      for (const key of Object.keys(nested)) nested[key] = fn(nested[key], [head, key]);
    }
  }
  return out;
};

/** What the API returns. References are not secret themselves and stay readable. */
export const redact = (config: Config, paths: readonly string[]): Config =>
  mapSecrets(config, paths, (v) =>
    v === '' || v === undefined || v === null || isReference(v) ? v : REDACTED,
  );

/** Puts stored secrets back where an edited configuration still has the placeholder. */
export const unredact = (config: Config, previous: Config | undefined, paths: readonly string[]): Config =>
  mapSecrets(config, paths, (v, path) => {
    if (v !== REDACTED) return v;
    let old: unknown = previous;
    for (const key of path) old = (old as Config | undefined)?.[key];
    if (old === undefined) throw new Error(`Enter a value for ${path.join('.')}`);
    return old;
  });
