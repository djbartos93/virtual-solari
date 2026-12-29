import { createHmac, timingSafeEqual } from 'node:crypto';
import { type Dataset, getPath, type Item, render, type TemplateContext, toLevel } from '@solari/core';
import { z } from 'zod';
import { WebhookError, type WebhookRequest } from './provider.ts';

export const MAX_ITEMS = 500;

/** A repeatable number in [0, 1) for a seed. Mocks use it so that data is lively but not random. */
export const noise = (seed: number): number => {
  let x = Math.imul(Math.floor(seed) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 2 ** 32;
};

export const pick = <T>(list: readonly T[], seed: number): T => list[Math.floor(noise(seed) * list.length)]!;

export const levelsField = z
  .string()
  .max(1000)
  .optional()
  .describe('How values map to status levels, for example "on=ok,off=error" or ">80=error,>60=warn,*=ok".');

/** Reads the notation described by `levelsField`. */
export function levelFor(value: unknown, rules: string | undefined): string | undefined {
  if (!rules) return undefined;
  const text = String(value ?? '').toLowerCase();
  for (const rule of rules.split(',')) {
    const at = rule.lastIndexOf('=');
    if (at < 0) continue;
    const test = rule.slice(0, at).trim().toLowerCase();
    const level = rule.slice(at + 1).trim();
    const n = Number(value);
    const numeric = text !== '' && !Number.isNaN(n);
    if (
      test === '*' ||
      (test.startsWith('>') && numeric && n > Number(test.slice(1))) ||
      (test.startsWith('<') && numeric && n < Number(test.slice(1))) ||
      test === text
    ) {
      return level;
    }
  }
  return undefined;
}

export const mappingFields = {
  itemsPath: z
    .string()
    .max(200)
    .default('')
    .describe('Path to the list in the response, such as data.items. Empty uses the whole response.'),
  fields: z
    .record(z.string().max(60), z.string().max(500))
    .default({})
    .describe('New fields, as templates. For example title = {{name | upper}}.'),
  levelField: z.string().max(200).default('').describe('Field to turn into a status level.'),
  levels: levelsField,
};

export type Mapping = z.infer<z.ZodObject<typeof mappingFields>>;

/** Turns any JSON into items. Values that are not objects become `{ value }`. */
export function mapItems(
  json: unknown,
  mapping: Mapping,
  ctx: Pick<TemplateContext, 'now' | 'timezone'>,
): Item[] {
  const found = mapping.itemsPath ? getPath(json, mapping.itemsPath) : json;
  if (found === undefined) throw new Error(`Nothing at "${mapping.itemsPath}" in the response`);
  const list = Array.isArray(found) ? found : [found];
  return list.slice(0, MAX_ITEMS).map((entry) => {
    const item: Item =
      entry && typeof entry === 'object' && !Array.isArray(entry) ? { ...entry } : { value: entry };
    const extra: Item = {};
    for (const [name, template] of Object.entries(mapping.fields))
      extra[name] = render(template, { ...ctx, item });
    Object.assign(item, extra);
    const level = mapping.levelField
      ? levelFor(getPath(item, mapping.levelField), mapping.levels)
      : undefined;
    if (level) item.level = level;
    if (item.level !== undefined) item.level = toLevel(item.level);
    return item;
  });
}

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const header = (request: WebhookRequest, name: string): string => {
  const value = request.headers[name.toLowerCase()];
  return (Array.isArray(value) ? value[0] : value) ?? '';
};

/** Accepts a shared token in X-Webhook-Token or as a bearer token. */
export function requireToken(request: WebhookRequest, token: string): void {
  const given =
    header(request, 'x-webhook-token') || header(request, 'authorization').replace(/^Bearer /i, '');
  if (!given || !same(given, token)) throw new WebhookError(401, 'The webhook token is missing or wrong');
}

/** Checks an HMAC SHA-256 of the raw body, as sent by GitHub, Linear and many others. */
export function requireSignature(request: WebhookRequest, headerName: string, secret: string): void {
  const given = header(request, headerName)
    .replace(/^sha256=/, '')
    .toLowerCase();
  const expected = createHmac('sha256', secret).update(request.raw).digest('hex');
  if (!given || !same(given, expected))
    throw new WebhookError(401, 'The webhook signature is missing or wrong');
}

export const LEVEL_RANK: Record<string, number> = { error: 0, warn: 1, info: 2, off: 3, ok: 4 };

export const titleCase = (s: string): string =>
  s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const items = (list: Item[], meta?: Record<string, unknown>): Dataset => ({
  items: list.slice(0, MAX_ITEMS),
  ...(meta ? { meta } : {}),
});
