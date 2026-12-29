import type { Schedule } from '@solari/core';
import { INKS } from '@solari/core';
import type { ComponentChildren } from 'preact';
import { createContext } from 'preact';
import { useContext, useId, useState } from 'preact/hooks';
import type { FieldError, JsonSchema } from './api.ts';
import { Button } from './ui.tsx';

/**
 * Builds forms from JSON Schema. Providers and boards describe their settings once, in zod, and get a
 * form, validation and API documentation from that.
 */

export interface FormContext {
  errors: FieldError[];
  /** Data sources to offer wherever a field is called "source". */
  sources: { id: string; name: string }[];
  secrets: string[];
}
export const FormSettings = createContext<FormContext>({ errors: [], sources: [], secrets: [] });

const LABELS: Record<string, string> = {
  cols: 'Width',
  rows: 'Height',
  row: 'Row',
  col: 'Column',
  valign: 'Vertical',
  ink: 'Colour',
  as: 'Shows',
  pageSec: 'Seconds per page',
  rotateSec: 'Seconds per item',
  durationSec: 'Seconds shown',
  emptyText: 'When empty',
  unavailableText: 'When unavailable',
  flapsPerSecond: 'Flaps per second',
  fallMs: 'Fall time (ms)',
  staggerMs: 'Stagger (ms)',
  maxFlaps: 'Most flaps per change',
  url: 'Address',
  urls: 'Addresses',
  apiKey: 'API key',
  apiToken: 'API token',
  where: 'Only items where',
  op: 'Is',
  sort: 'Order',
  by: 'Field',
  gap: 'Gap between columns',
  template: 'Text',
  charset: 'Characters',
  itemsPath: 'Path to the list',
  levelField: 'Status from field',
  ttlSec: 'Forget after (s)',
  slowMs: 'Slow above (ms)',
  timeoutMs: 'Give up after (ms)',
  durationMin: 'Minutes',
  aheadDays: 'Days ahead',
  hmacSecret: 'Signing secret',
  hmacHeader: 'Signature header',
  id: 'Name (id)',
  outside: 'Outside these hours',
  nameplate: 'Name plate',
  wear: 'Wear',
  finish: 'Finish',
  meta: 'Totals',
};

export const label = (key: string): string =>
  LABELS[key] ??
  key
    .replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`)
    .replace(/^./, (c) => c.toUpperCase());

type Change = (value: unknown) => void;
type Values = Record<string, unknown>;

/** Follows a union to the branch a value belongs to, by its `type` or `kind`. */
export function branch(schema: JsonSchema, value: unknown): JsonSchema {
  const options = schema.oneOf ?? schema.anyOf;
  if (!options) return schema;
  if (value && typeof value === 'object') {
    for (const key of ['type', 'kind']) {
      const tag = (value as Values)[key];
      const hit = tag === undefined ? undefined : options.find((o) => o.properties?.[key]?.const === tag);
      if (hit) return hit;
    }
  }
  return options[0] ?? {};
}

function starter(schema: JsonSchema): unknown {
  if (schema.default !== undefined) return structuredClone(schema.default);
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        (schema.required ?? []).map((key) => [key, starter(schema.properties?.[key] ?? {})]),
      );
    case 'array':
      return [];
    case 'boolean':
      return false;
    case 'integer':
    case 'number':
      return schema.minimum ?? 0;
    default:
      return '';
  }
}

function Row({
  name,
  hint,
  error,
  children,
  id,
}: {
  name: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: ComponentChildren;
  id: string;
}) {
  return (
    <div class={`field${error ? ' wrong' : ''}`}>
      <label for={id}>{name}</label>
      <div>
        {children}
        {error ? <p class="error">{error}</p> : hint ? <p class="hint">{hint}</p> : null}
      </div>
    </div>
  );
}

function Group({
  name,
  hint,
  children,
}: {
  name: string;
  hint?: string | undefined;
  children: ComponentChildren;
}) {
  return (
    <fieldset>
      <legend>{name}</legend>
      {hint ? <p class="hint">{hint}</p> : null}
      {children}
    </fieldset>
  );
}

export function Field({
  name,
  schema: raw,
  value,
  onChange,
  path,
  required,
}: {
  name: string;
  schema: JsonSchema;
  value: unknown;
  onChange: Change;
  path: string;
  required?: boolean;
}) {
  const id = useId();
  const { errors, sources, secrets } = useContext(FormSettings);
  const error = errors.find((e) => e.path === path)?.message;
  const schema = branch(raw, value);
  const hint = raw.description ?? schema.description;
  const text = label(name);
  const fallback = schema.default;
  const row = (children: ComponentChildren) => (
    <Row name={text} hint={hint} error={error} id={id}>
      {children}
    </Row>
  );
  const input = (e: Event) => (e.target as HTMLInputElement).value;
  const optional = (v: string) => onChange(v === '' && !required ? undefined : v);

  if (name === 'schedule') {
    return (
      <Group name="Schedule">
        <ScheduleEditor value={value as Schedule | undefined} onChange={onChange} />
      </Group>
    );
  }
  if (name === 'source') {
    return row(
      <select id={id} value={(value as string) ?? ''} onChange={(e) => optional(input(e))}>
        {required ? null : <option value="">None</option>}
        {required && !sources.some((s) => s.id === value) ? (
          <option value={(value as string) ?? ''}>{value ? `${value} (missing)` : 'Choose'}</option>
        ) : null}
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>,
    );
  }
  if (name === 'days' && schema.type === 'array') {
    return row(
      <Days value={(value as number[]) ?? []} onChange={(v) => onChange(v.length ? v : undefined)} />,
    );
  }
  if (schema.enum) {
    return row(
      <select id={id} value={String(value ?? fallback ?? '')} onChange={(e) => onChange(input(e))}>
        {schema.enum.map((option) => (
          <option key={String(option)} value={String(option)}>
            {String(option)}
          </option>
        ))}
      </select>,
    );
  }
  if (schema.type === 'boolean') {
    return row(
      <input
        id={id}
        type="checkbox"
        checked={(value as boolean) ?? (fallback as boolean) ?? false}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />,
    );
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return row(
      <input
        id={id}
        type="number"
        class="short"
        value={(value as number) ?? ''}
        placeholder={fallback === undefined ? '' : String(fallback)}
        step={schema.type === 'integer' ? 1 : 'any'}
        min={schema.minimum}
        max={schema.maximum !== undefined && schema.maximum < 1e9 ? schema.maximum : undefined}
        onInput={(e) => {
          const v = input(e);
          onChange(v === '' ? undefined : Number(v));
        }}
      />,
    );
  }
  if (schema.type === 'array' && schema.items) {
    const list = Array.isArray(value) ? value : [];
    const set = (i: number, v: unknown) => onChange(list.map((old, j) => (j === i ? v : old)));
    const element = schema.items;
    const simple = element.type === 'string' && !element.enum;
    const secret = secrets.includes(`${name}.*`);
    const options = element.enum;
    if (options) {
      return row(
        <div class="choices">
          {options.map((option) => (
            <label key={String(option)}>
              <input
                type="checkbox"
                checked={list.includes(option)}
                onChange={() =>
                  onChange(options.filter((o) => (o === option ? !list.includes(o) : list.includes(o))))
                }
              />
              {String(option)}
            </label>
          ))}
        </div>,
      );
    }
    return (
      <Group name={text} hint={hint}>
        {list.map((item, i) => (
          // Order is the only identity these have.
          <div class={simple ? 'item line' : 'item'} key={i}>
            {simple ? (
              <input
                type={(secret ? 'password' : 'text') as 'text'}
                autocomplete="off"
                value={item as string}
                aria-label={`${text} ${i + 1}`}
                onInput={(e) => set(i, input(e))}
              />
            ) : (
              <Fields
                schema={branch(element, item)}
                value={(item ?? {}) as Values}
                onChange={(v) => set(i, v)}
                path={`${path}.${i}`}
              />
            )}
            <div class="item-tools">
              {i > 0 && !simple ? (
                <Button
                  kind="quiet"
                  onClick={() =>
                    onChange(list.map((v, j) => (j === i - 1 ? item : j === i ? list[i - 1] : v)))
                  }
                >
                  Move up
                </Button>
              ) : null}
              <Button kind="quiet" onClick={() => onChange(list.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
          </div>
        ))}
        <Button onClick={() => onChange([...list, starter(branch(element, undefined))])}>Add</Button>
        {error ? <p class="error">{error}</p> : null}
      </Group>
    );
  }
  if (schema.type === 'object' && !schema.properties && schema.additionalProperties) {
    return (
      <Group name={text} hint={hint}>
        <Pairs
          value={(value as Record<string, string>) ?? {}}
          onChange={onChange}
          secret={secrets.includes(`${name}.*`)}
        />
      </Group>
    );
  }
  if (schema.type === 'object' && schema.properties) {
    const isSet = value !== undefined;
    if (!required && raw.default === undefined && !isSet) {
      return row(<Button onClick={() => onChange(starter(schema))}>Set</Button>);
    }
    return (
      <Group name={text} hint={hint}>
        <Fields schema={schema} value={(value ?? {}) as Values} onChange={onChange} path={path} />
        {!required && raw.default === undefined ? (
          <Button kind="quiet" onClick={() => onChange(undefined)}>
            Clear
          </Button>
        ) : null}
      </Group>
    );
  }

  const shown = typeof value === 'object' ? JSON.stringify(value) : ((value as string) ?? '');
  if (schema.pattern?.startsWith('^#')) {
    return row(
      <div class="line">
        <input id={id} type="color" value={shown || '#888888'} onInput={(e) => onChange(input(e))} />
        {shown ? (
          <Button kind="quiet" onClick={() => onChange(undefined)}>
            Use the finish
          </Button>
        ) : (
          <span class="hint">From the finish</span>
        )}
      </div>,
    );
  }
  if (secrets.includes(name)) {
    return row(
      <input id={id} type="password" autocomplete="off" value={shown} onInput={(e) => onChange(input(e))} />,
    );
  }
  const code = name === 'template' || name === 'text' || name === 'level' || name === 'body';
  const long = name === 'text' || name === 'body';
  if (long) {
    return row(
      <textarea
        id={id}
        rows={2}
        class={code ? 'code' : ''}
        value={shown}
        onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
      />,
    );
  }
  return row(
    <>
      <input
        id={id}
        type="text"
        class={code ? 'code' : ''}
        value={shown}
        placeholder={fallback === undefined ? '' : String(fallback)}
        list={name === 'ink' ? `${id}-inks` : undefined}
        onInput={(e) => optional(input(e))}
      />
      {name === 'ink' ? (
        <datalist id={`${id}-inks`}>
          {INKS.map((ink) => (
            <option key={ink} value={ink} />
          ))}
        </datalist>
      ) : null}
    </>,
  );
}

/** All fields of an object. `order` puts the ones people reach for first. */
export function Fields({
  schema,
  value,
  onChange,
  path = '',
  hide = [],
  only,
}: {
  schema: JsonSchema;
  value: Values;
  onChange: (value: Values) => void;
  path?: string;
  hide?: string[];
  only?: string[];
}) {
  const properties = Object.entries(schema.properties ?? {}).filter(
    ([key, s]) => s.const === undefined && !hide.includes(key) && (!only || only.includes(key)),
  );
  const [first, later] = [
    properties.filter(([k]) => !ADVANCED.has(k)),
    properties.filter(([k]) => ADVANCED.has(k)),
  ];
  const field = ([key, s]: [string, JsonSchema]) => (
    <Field
      key={key}
      name={key}
      schema={s}
      value={value[key]}
      path={path ? `${path}.${key}` : key}
      required={schema.required?.includes(key) ?? false}
      onChange={(v) => {
        const next = { ...value, [key]: v };
        if (v === undefined) delete next[key];
        onChange(next);
      }}
    />
  );
  return (
    <>
      {first.map(field)}
      {later.length > 0 ? (
        <details>
          <summary>More settings</summary>
          {later.map(field)}
        </details>
      ) : null}
    </>
  );
}

const ADVANCED = new Set([
  'forecastUrl',
  'alertsUrl',
  'emptyText',
  'unavailableText',
  'where',
  'sort',
  'limit',
  'gap',
  'hmacHeader',
  'timeoutMs',
  'keepPassed',
  'match',
  'refreshSec',
  'staleAfterSec',
  'expireAfterSec',
]);

function Pairs({
  value,
  onChange,
  secret,
}: {
  value: Record<string, string>;
  onChange: Change;
  secret: boolean;
}) {
  // Kept as a list while editing, so that a half-typed name does not swallow its neighbour.
  const [rows, setRows] = useState(() => Object.entries(value));
  const update = (next: [string, string][]) => {
    setRows(next);
    onChange(Object.fromEntries(next.filter(([k]) => k !== '')));
  };
  return (
    <>
      {rows.map(([k, v], i) => (
        <div class="item line" key={i}>
          <input
            aria-label="Name"
            placeholder="Name"
            value={k}
            onInput={(e) =>
              update(rows.map((r, j) => (j === i ? [(e.target as HTMLInputElement).value, v] : r)))
            }
          />
          <input
            aria-label="Value"
            placeholder="Value"
            class="code"
            type={(secret ? 'password' : 'text') as 'text'}
            autocomplete="off"
            value={v}
            onInput={(e) =>
              update(rows.map((r, j) => (j === i ? [k, (e.target as HTMLInputElement).value] : r)))
            }
          />
          <Button kind="quiet" onClick={() => update(rows.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      <Button onClick={() => setRows([...rows, ['', '']])}>Add</Button>
    </>
  );
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function Days({ value, onChange }: { value: number[]; onChange: (value: number[]) => void }) {
  return (
    <div class="days">
      {[1, 2, 3, 4, 5, 6, 0].map((day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((d) => d !== day) : [...value, day].sort())}
          >
            {DAY_NAMES[day]}
          </button>
        );
      })}
    </div>
  );
}

const toLocal = (iso: string | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function ScheduleEditor({ value, onChange }: { value: Schedule | undefined; onChange: Change }) {
  const id = useId();
  const schedule = value ?? {};
  const set = (key: keyof Schedule, v: unknown) => {
    const next = { ...schedule, [key]: v || undefined };
    for (const k of Object.keys(next) as (keyof Schedule)[]) if (next[k] === undefined) delete next[k];
    onChange(Object.keys(next).length ? next : undefined);
  };
  const v = (e: Event) => (e.target as HTMLInputElement).value;
  const instant = (e: Event) => (v(e) ? new Date(v(e)).toISOString() : undefined);
  return (
    <>
      <Row name="Days" id={`${id}-d`} hint="None selected means every day.">
        <Days value={schedule.days ?? []} onChange={(d) => set('days', d.length ? d : undefined)} />
      </Row>
      <Row name="Between" id={`${id}-f`} hint="An end before the start runs past midnight.">
        <div class="line">
          <input id={`${id}-f`} type="time" value={schedule.from ?? ''} onInput={(e) => set('from', v(e))} />
          and
          <input
            aria-label="End time"
            type="time"
            value={schedule.to ?? ''}
            onInput={(e) => set('to', v(e))}
          />
        </div>
      </Row>
      <Row name="Not before" id={`${id}-s`}>
        <input
          id={`${id}-s`}
          type="datetime-local"
          value={toLocal(schedule.start)}
          onInput={(e) => set('start', instant(e))}
        />
      </Row>
      <Row name="Not after" id={`${id}-e`}>
        <input
          id={`${id}-e`}
          type="datetime-local"
          value={toLocal(schedule.end)}
          onInput={(e) => set('end', instant(e))}
        />
      </Row>
    </>
  );
}

export const TextField = ({
  name,
  value,
  onInput,
  hint,
  error,
  type = 'text',
}: {
  name: string;
  value: string;
  onInput: (value: string) => void;
  hint?: string;
  error?: string | undefined;
  type?: string;
}) => {
  const id = useId();
  return (
    <Row name={name} id={id} hint={hint} error={error}>
      <input
        id={id}
        type={type as 'text'}
        value={value}
        onInput={(e) => onInput((e.target as HTMLInputElement).value)}
      />
    </Row>
  );
};
