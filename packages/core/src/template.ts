import { countdown, formatDate, relativeTime, shortAge, toMillis } from './time.ts';

/**
 * Field templates: `{{ path | filter:arg | filter }}`.
 *
 * Deliberately not a language. There is no evaluation of user code, only property lookup and a fixed
 * list of filters, so a board definition from someone else cannot run anything.
 */

export interface TemplateContext {
  now: number;
  timezone?: string | undefined;
  [key: string]: unknown;
}

export type Filter = (value: unknown, args: string[], ctx: TemplateContext) => unknown;

const text = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

const dated =
  (fn: (ms: number, args: string[], ctx: TemplateContext) => string): Filter =>
  (v, args, ctx) => {
    const ms = toMillis(v);
    return ms === undefined ? '' : fn(ms, args, ctx);
  };

export const FILTERS: Record<string, Filter> = {
  upper: (v) => text(v).toUpperCase(),
  lower: (v) => text(v).toLowerCase(),
  trim: (v) => text(v).trim(),
  default: (v, [fallback = '']) => (text(v) === '' ? fallback : v),
  // Formats contain colons themselves, so put the arguments back together.
  time: dated((ms, args, ctx) => formatDate(ms, args.join(':') || 'HH:mm', ctx.timezone)),
  date: dated((ms, args, ctx) => formatDate(ms, args.join(':') || 'ddd D MMM', ctx.timezone)),
  relative: dated((ms, [style], ctx) => (style === 'short' ? shortAge : relativeTime)(ms, ctx.now)),
  countdown: dated((ms, _args, ctx) => countdown(ms, ctx.now)),
  minutes: dated((ms, _args, ctx) => String(Math.max(0, Math.ceil((ms - ctx.now) / 60_000)))),
  round: (v, [digits = '0']) => {
    const n = Number(v);
    return text(v) === '' || Number.isNaN(n) ? '' : n.toFixed(Number(digits) || 0);
  },
  pad: (v, [width = '2', fill = '0']) => (text(v) === '' ? '' : text(v).padStart(Number(width), fill)),
  left: (v, [n = '10']) => text(v).slice(0, Number(n)),
  prefix: (v, [p = '']) => (text(v) === '' ? '' : p + text(v)),
  suffix: (v, [s = '']) => (text(v) === '' ? '' : text(v) + s),
  replace: (v, [from = '', to = '']) => (from ? text(v).replaceAll(from, to) : v),
  /** `map:on=OPEN,off=SHUT,*=UNKNOWN` */
  map: (v, args) => {
    const key = text(v).toLowerCase();
    let otherwise: string | undefined;
    for (const pair of args.join(':').split(',')) {
      const at = pair.indexOf('=');
      if (at < 0) continue;
      const from = pair.slice(0, at).trim().toLowerCase();
      if (from === key) return pair.slice(at + 1);
      if (from === '*') otherwise = pair.slice(at + 1);
    }
    return otherwise ?? v;
  },
  /** `above:80=error,60=warn,0=ok` picks the first threshold the number reaches. */
  above: (v, args) => {
    const n = Number(v);
    if (text(v) === '' || Number.isNaN(n)) return '';
    for (const pair of args.join(':').split(',')) {
      const [limit, result = ''] = pair.split('=');
      if (n >= Number(limit)) return result;
    }
    return '';
  },
};

/** Reads `a.b.0.c` without touching the prototype chain. */
export function getPath(root: unknown, path: string): unknown {
  let current = root;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

interface Expression {
  path: string;
  filters: { fn: Filter; args: string[] }[];
}
type Part = string | Expression;

/** Splits on a separator, ignoring any inside quotes. */
function splitOutsideQuotes(input: string, separator: string): string[] {
  const out: string[] = [];
  let quote = '';
  let current = '';
  for (const ch of input) {
    if (quote) {
      if (ch === quote) quote = '';
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === separator) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out;
}

const unquote = (s: string): string => {
  const t = s.trim();
  const q = t[0];
  return t.length > 1 && (q === '"' || q === "'") && t.at(-1) === q ? t.slice(1, -1) : t;
};

const cache = new Map<string, Part[]>();

function parse(template: string): Part[] {
  const hit = cache.get(template);
  if (hit) return hit;
  const parts: Part[] = [];
  let last = 0;
  for (const m of template.matchAll(/\{\{(.*?)\}\}/g)) {
    if (m.index > last) parts.push(template.slice(last, m.index));
    last = m.index + m[0].length;
    const [path = '', ...rest] = splitOutsideQuotes(m[1]!, '|');
    parts.push({
      path: path.trim(),
      filters: rest.map((f) => {
        const [name = '', ...args] = splitOutsideQuotes(f, ':');
        const fn = Object.hasOwn(FILTERS, name.trim()) ? FILTERS[name.trim()] : undefined;
        if (!fn) throw new Error(`Unknown template filter "${name.trim()}"`);
        return { fn, args: args.map(unquote) };
      }),
    });
  }
  if (last < template.length) parts.push(template.slice(last));
  if (cache.size > 2000) cache.clear();
  cache.set(template, parts);
  return parts;
}

/** Throws with a readable message when a template uses a filter that does not exist. */
export const checkTemplate = (template: string): void => void parse(template);

function evaluate(expression: Expression, ctx: TemplateContext): unknown {
  let value = getPath(ctx, expression.path);
  if (value === undefined) value = getPath(ctx.item, expression.path);
  for (const { fn, args } of expression.filters) value = fn(value, args, ctx);
  return value;
}

export function render(template: string, ctx: TemplateContext): string {
  let out = '';
  for (const part of parse(template)) out += typeof part === 'string' ? part : text(evaluate(part, ctx));
  return out;
}

/** Like render, but a template that is a single expression keeps its type. Used for sorting and filters. */
export function renderValue(template: string, ctx: TemplateContext): unknown {
  const parts = parse(template);
  return parts.length === 1 && typeof parts[0] === 'object' ? evaluate(parts[0], ctx) : render(template, ctx);
}
