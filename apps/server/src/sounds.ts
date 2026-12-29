import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { writeAtomic } from './store.ts';

const KINDS = ['flap', 'chime', 'motor'] as const;
type Kind = (typeof KINDS)[number];
export const SOUND_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

export interface PackInfo {
  name: string;
  files: { file: string; kind: Kind; bytes: number }[];
}

const packPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const filePattern = /^(flap|chime|motor)[a-z0-9-]{0,40}\.(wav|mp3|ogg|m4a|flac)$/;

/** Sound packs are folders of recordings named by what they are: flap-1.wav, chime.mp3, motor.ogg. */
export class SoundLibrary {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  /** Path of a file, or undefined if the names are not ones we would have created. */
  path(pack: string, file: string): string | undefined {
    return packPattern.test(pack) && filePattern.test(file) ? join(this.directory, pack, file) : undefined;
  }

  async list(): Promise<PackInfo[]> {
    await mkdir(this.directory, { recursive: true });
    const folders = (await readdir(this.directory, { withFileTypes: true })).filter(
      (d) => d.isDirectory() && packPattern.test(d.name),
    );
    return Promise.all(folders.map((d) => this.pack(d.name)));
  }

  async pack(name: string): Promise<PackInfo> {
    if (!packPattern.test(name)) return { name, files: [] };
    const names = (await readdir(join(this.directory, name)).catch(() => []))
      .filter((f) => filePattern.test(f))
      .sort();
    const files = await Promise.all(
      names.map(async (file) => ({
        file,
        kind: KINDS.find((k) => file.startsWith(k))!,
        bytes: (await stat(join(this.directory, name, file))).size,
      })),
    );
    return { name, files };
  }

  async save(pack: string, file: string, content: Uint8Array): Promise<boolean> {
    const path = this.path(pack, file);
    if (!path || pack === 'builtin') return false;
    await mkdir(join(this.directory, pack), { recursive: true });
    await writeAtomic(path, content);
    return true;
  }

  async remove(pack: string, file: string): Promise<boolean> {
    const path = this.path(pack, file);
    if (!path) return false;
    await rm(path, { force: true });
    return true;
  }

  contentType(file: string): string {
    return SOUND_TYPES[extname(file)] ?? 'application/octet-stream';
  }
}
