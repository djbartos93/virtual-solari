import { getPath, type Item, toMillis } from '@solari/core';
import { z } from 'zod';
import { requestJson } from '../http.ts';
import { defineProvider, WebhookError } from './provider.ts';
import { items, mapItems, mappingFields, noise, requireSignature, requireToken } from './util.ts';

export const rest = defineProvider({
  type: 'rest',
  name: 'REST API',
  description: 'Any address that returns JSON.',
  config: z.object({
    url: z.string().max(2000),
    method: z.enum(['GET', 'POST']).default('GET'),
    headers: z.record(z.string().max(100), z.string().max(4000)).default({}).describe('Treated as secrets.'),
    body: z.string().max(20_000).default('').describe('Sent with POST.'),
    timeoutMs: z.number().int().min(200).max(60_000).default(10_000),
    ...mappingFields,
  }),
  secrets: ['headers.*'],
  fields: { '(from the response)': 'Use Test to see them' },
  defaults: { refreshSec: 60 },
  poll: async ({ config, signal, now, host }) => {
    const json = await requestJson(config.url, {
      method: config.method,
      headers: {
        accept: 'application/json',
        ...(config.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        ...config.headers,
      },
      ...(config.method === 'POST' && config.body ? { body: config.body } : {}),
      timeoutMs: config.timeoutMs,
      signal,
    });
    return items(mapItems(json, config, { now: now(), timezone: host.timezone }));
  },
  mock: ({ now }) => {
    const bucket = Math.floor(now() / 15_000);
    return items(
      ['Alpha', 'Beta', 'Gamma'].map((title, i) => ({
        id: title,
        title,
        value: Math.round(noise(bucket + i) * 1000),
        level: 'ok',
      })),
    );
  },
});

export const webhook = defineProvider({
  type: 'webhook',
  name: 'Webhook',
  description: 'Data that other systems send here. The board updates as soon as it arrives.',
  config: z.object({
    token: z
      .string()
      .max(500)
      .default('')
      .describe('Senders put this in X-Webhook-Token or Authorization: Bearer.'),
    hmacSecret: z
      .string()
      .max(500)
      .default('')
      .describe('Or check an HMAC SHA-256 signature made with this secret.'),
    hmacHeader: z.string().max(100).default('X-Hub-Signature-256'),
    mode: z
      .enum(['replace', 'append', 'upsert'])
      .default('replace')
      .describe(
        'replace: each call is the whole list. append: newest first. upsert: update the item with the same id.',
      ),
    keep: z.number().int().min(1).max(500).default(50).describe('Most items kept by append and upsert.'),
    ttlSec: z
      .number()
      .int()
      .min(0)
      .max(2_592_000)
      .default(0)
      .describe('Forget items after this long. 0 keeps them.'),
    ...mappingFields,
  }),
  secrets: ['token', 'hmacSecret'],
  fields: { '(from the payload)': '', receivedAt: '2026-06-18T07:00:00Z' },
  webhook: ({ config, now, host }, request, current) => {
    if (config.hmacSecret) requireSignature(request, config.hmacHeader, config.hmacSecret);
    else if (config.token) requireToken(request, config.token);
    else throw new WebhookError(403, 'Set a token or a signing secret on this source before sending to it');
    if (request.json === undefined) throw new WebhookError(400, 'Send JSON');

    const t = now();
    const receivedAt = new Date(t).toISOString();
    let incoming: Item[];
    try {
      incoming = mapItems(request.json, config, { now: t, timezone: host.timezone }).map((item) => ({
        ...item,
        receivedAt,
      }));
    } catch (error) {
      throw new WebhookError(422, (error as Error).message);
    }
    if (config.mode === 'replace') return items(incoming);
    const existing = current?.items ?? [];
    if (config.mode === 'append') return items([...incoming.reverse(), ...existing].slice(0, config.keep));
    if (incoming.some((item) => getPath(item, 'id') === undefined))
      throw new WebhookError(422, 'Items need an id to be updated');
    const merged = new Map(existing.map((item) => [String(item.id), item]));
    for (const item of incoming) merged.set(String(item.id), { ...merged.get(String(item.id)), ...item });
    return items([...merged.values()].slice(-config.keep));
  },
  mock: ({ now }) => {
    const bucket = Math.floor(now() / 30_000);
    return items(
      Array.from({ length: 5 }, (_, i) => ({
        id: String(bucket - i),
        title: ['Deploy finished', 'Door bell', 'Parcel delivered', 'Backup complete', 'Build failed'][
          (bucket - i) % 5
        ],
        level: (bucket - i) % 5 === 4 ? 'error' : 'info',
        receivedAt: new Date((bucket - i) * 30_000).toISOString(),
      })),
    );
  },
});

/** Drops webhook items that have outlived `ttlSec`. */
export const expireItems = (list: Item[], ttlSec: number, now: number): Item[] =>
  ttlSec > 0 ? list.filter((item) => now - (toMillis(item.receivedAt) ?? now) < ttlSec * 1000) : list;
