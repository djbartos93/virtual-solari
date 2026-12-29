import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { z } from 'zod';

export interface Logger {
  info(obj: object | string, msg?: string): void;
  warn(obj: object | string, msg?: string): void;
  error(obj: object | string, msg?: string): void;
  debug(obj: object | string, msg?: string): void;
}

let sequence = 0;

/** Writes to a temporary file first, so a power cut leaves either the old file or the new one. */
export async function writeAtomic(file: string, content: string | Uint8Array): Promise<void> {
  const temporary = `${file}.${process.pid}.${++sequence}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, file);
}

/**
 * A directory of JSON files, one per record, held in memory. Plain files are easy to back up, diff and
 * manage from a Git repository, and there is never enough configuration here to need a database.
 */
export class Collection<T extends { id: string }> {
  private records = new Map<string, T>();
  private directory: string;
  private schema: z.ZodType<T>;
  private log: Logger;

  constructor(directory: string, schema: z.ZodType<T>, log: Logger) {
    this.directory = directory;
    this.schema = schema;
    this.log = log;
  }

  /** A file that does not parse is reported and skipped. One bad board must not stop the others. */
  async load(): Promise<this> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const name of (await readdir(this.directory)).sort()) {
      if (!name.endsWith('.json')) continue;
      try {
        const parsed = this.schema.safeParse(JSON.parse(await readFile(join(this.directory, name), 'utf8')));
        if (!parsed.success)
          throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        if (`${parsed.data.id}.json` !== name)
          throw new Error(`id "${parsed.data.id}" does not match the file name`);
        this.records.set(parsed.data.id, parsed.data);
      } catch (error) {
        this.log.error(
          { file: join(this.directory, name), error: (error as Error).message },
          'Skipped a file that is not valid',
        );
      }
    }
    return this;
  }

  all(): T[] {
    return [...this.records.values()];
  }

  get(id: string): T | undefined {
    return this.records.get(id);
  }

  /** The record must already have been validated. The id pattern keeps it inside the directory. */
  async put(record: T): Promise<void> {
    await writeAtomic(join(this.directory, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
    this.records.set(record.id, record);
  }

  async delete(id: string): Promise<boolean> {
    if (!this.records.has(id)) return false;
    await rm(join(this.directory, `${id}.json`), { force: true });
    return this.records.delete(id);
  }
}
