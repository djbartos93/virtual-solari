import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BoardSchema,
  compose,
  type Item,
  MessageSchema,
  SourceSchema,
  type SourceState,
  scheduleActive,
} from '@solari/core';
import { describe, expect, it } from 'vitest';
import { printer } from '../../../examples/provider/printer.ts';
import { PROVIDERS } from '../src/providers/index.ts';
import { contextFor, fakeHttp } from './helpers.ts';

const root = join(import.meta.dirname, '../../../examples');
const read = (folder: string, kind: string) => {
  const dir = join(root, folder, kind);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {}
  return names.map((name) => ({ name, json: JSON.parse(readFileSync(join(dir, name), 'utf8')) }));
};

describe.each(['homelab', 'family'])('the %s example', (folder) => {
  const sources = read(folder, 'sources').map(({ name, json }) => {
    const source = SourceSchema.strict().parse(json);
    expect(`${source.id}.json`).toBe(name);
    return source;
  });
  const now = Date.parse('2026-06-17T08:00:00Z');

  it('has valid sources, with every setting known to its provider', () => {
    for (const source of sources) {
      const parsed = PROVIDERS.get(source.type)!.config.parse(source.config) as object;
      for (const key of Object.keys(source.config)) expect(Object.keys(parsed), source.id).toContain(key);
    }
  });

  it('has boards whose fields exist in the data', () => {
    const states = new Map<string, SourceState>();
    for (const source of sources) {
      const provider = PROVIDERS.get(source.type)!;
      const data = provider.mock?.(contextFor(provider, source.config, now)) ?? { items: [] };
      states.set(source.id, { health: 'live', data, updatedAt: now });
    }
    for (const { json } of read(folder, 'boards')) {
      const board = BoardSchema.parse(json);
      for (const page of board.pages) {
        for (const region of page.regions) {
          if (!('source' in region) || !region.source) continue;
          expect(states.has(region.source), region.source).toBe(true);
          const items = states.get(region.source)!.data!.items;
          const written = JSON.stringify(region).matchAll(/\{\{\s*([\w]+)/g);
          for (const [, field] of written) {
            if (items.length > 0)
              expect(
                items.some((i: Item) => field! in i),
                `${region.source}.${field}`,
              ).toBe(true);
          }
        }
      }
      const frame = compose({ board, sources: states, messages: [], now });
      expect(frame.text.join('')).not.toContain('NO SIGNAL');
    }
  });

  it('has valid messages', () => {
    for (const { json } of read(folder, 'messages')) {
      const message = MessageSchema.parse(json);
      expect(typeof scheduleActive(message.schedule, now)).toBe('boolean');
    }
  });
});

it('the example provider from the guide works', async () => {
  const server = await fakeHttp((req) => ({
    body:
      req.headers['x-api-key'] === 'k' ? [{ id: 1, file: 'a.gcode', progress: 0.5, state: 'failed' }] : [],
  }));
  const data = await printer.poll!(contextFor(printer, { url: server.url, apiKey: 'k' }));
  await server.close();
  expect(data.items[0]).toMatchObject({ title: 'a', percent: 50, state: 'FAILED', level: 'error' });
  expect(printer.mock!(contextFor(printer, {})).items).toHaveLength(2);
});
