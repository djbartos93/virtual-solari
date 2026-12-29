import { z } from 'zod';
import { resolveCharset } from './charset.ts';
import { checkTemplate } from './template.ts';
import { isTimezone } from './time.ts';

export const LEVELS = ['off', 'ok', 'info', 'warn', 'error'] as const;
export const LevelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof LevelSchema>;

/** Print colours available on the flaps. The position in this list is the value sent in a frame. */
export const INKS = ['default', 'accent', 'ok', 'warn', 'error', 'info', 'dim', 'highlight'] as const;
export const InkSchema = z.enum(INKS);
export type Ink = z.infer<typeof InkSchema>;

export const FINISHES = ['graphite', 'petrol', 'signal', 'bakelite', 'alpine'] as const;

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Use lower case letters, digits and dashes, up to 63 characters');
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour such as #f2c230');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24 hour time such as 07:30');
const instant = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Use an ISO date and time');
const timezone = z.string().refine(isTimezone, 'Use an IANA time zone such as Europe/Rome');
const template = z
  .string()
  .max(2000)
  .superRefine((value, ctx) => {
    try {
      checkTemplate(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  });

export const ScheduleSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).optional().describe('0 is Sunday. Empty means every day.'),
  from: hhmm.optional().describe('Daily start time.'),
  to: hhmm.optional().describe('Daily end time. Earlier than the start means it runs past midnight.'),
  start: instant.optional().describe('Not before this moment.'),
  end: instant.optional().describe('Not after this moment.'),
});

const area = {
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  rows: z.number().int().min(1).default(1),
  cols: z.number().int().min(1),
};

/* ---------- Hardware: what is physically bolted into the case ---------- */

export const WordFlapSchema = z.object({
  text: z.string().max(40),
  match: z.array(z.string().max(80)).optional().describe('Other texts that should select this flap.'),
  ink: InkSchema.optional(),
  background: color.optional(),
});

export const ZoneSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('charset'), ...area, charset: z.string().min(1).max(400) }),
  z.object({ kind: z.literal('words'), ...area, words: z.array(WordFlapSchema).min(1).max(80) }),
  z.object({
    kind: z.literal('label'),
    ...area,
    text: z.string().max(120).default(''),
    align: z.enum(['left', 'center', 'right']).default('left'),
    tone: z.enum(['plain', 'accent']).default('plain'),
  }),
  z.object({ kind: z.literal('lamp'), ...area, cols: z.number().int().min(1).default(1) }),
]);
export type Zone = z.infer<typeof ZoneSchema>;

export const HardwareSchema = z
  .object({
    cols: z.number().int().min(4).max(160).default(40),
    rows: z.number().int().min(1).max(60).default(10),
    charset: z
      .string()
      .min(1)
      .max(400)
      .default('standard')
      .describe('A preset (standard, compact, numeric, european, chips) or the literal characters to fit.'),
    zones: z.array(ZoneSchema).max(200).default([]),
  })
  .superRefine((hw, ctx) => {
    const taken = new Map<number, number>();
    hw.zones.forEach((zone, index) => {
      if (zone.row + zone.rows > hw.rows || zone.col + zone.cols > hw.cols) {
        ctx.addIssue({ code: 'custom', path: ['zones', index], message: 'Zone does not fit on the board' });
        return;
      }
      for (let r = zone.row; r < zone.row + zone.rows; r++) {
        for (let c = zone.col; c < zone.col + zone.cols; c++) {
          const other = taken.get(r * hw.cols + c);
          if (other !== undefined) {
            ctx.addIssue({ code: 'custom', path: ['zones', index], message: `Zone overlaps zone ${other}` });
            return;
          }
          taken.set(r * hw.cols + c, index);
        }
      }
    });
    if (resolveCharset(hw.charset).length < 2) {
      ctx.addIssue({ code: 'custom', path: ['charset'], message: 'Fit at least one character' });
    }
  });
export type Hardware = z.infer<typeof HardwareSchema>;

/* ---------- Content: what is written on it ---------- */

const align = z.enum(['left', 'center', 'right']).default('left');
const source = id.describe('Data source that supplies the items.');

export const ConditionSchema = z.object({
  field: z.string().min(1),
  op: z.enum(['eq', 'ne', 'in', 'contains', 'gt', 'lt', 'exists']).default('eq'),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});

export const ColumnSchema = z.object({
  template: template.describe('For example {{start | time:HH:mm}}'),
  cols: z.number().int().min(1),
  align,
  ink: template.optional().describe('Ink name, or a template that produces an ink or status level.'),
  as: z.enum(['text', 'lamp']).default('text'),
});

const regionBase = {
  id: id.optional(),
  ...area,
};

const query = {
  where: z.array(ConditionSchema).max(10).default([]),
  sort: z.object({ by: z.string().min(1), order: z.enum(['asc', 'desc']).default('asc') }).optional(),
};

export const RegionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    ...regionBase,
    text: template,
    source: source.optional(),
    align,
    valign: z.enum(['top', 'middle', 'bottom']).default('top'),
    ink: template.default('default'),
    rotateSec: z.number().min(2).max(3600).default(10).describe('Time per item when a source has several.'),
    ...query,
    emptyText: z.string().max(400).default(''),
    unavailableText: z.string().max(400).default('NO SIGNAL'),
  }),
  z.object({
    type: z.literal('table'),
    ...regionBase,
    source,
    columns: z.array(ColumnSchema).min(1).max(30),
    gap: z.number().int().min(0).max(10).default(1),
    ...query,
    limit: z.number().int().min(1).max(500).default(100),
    pageSec: z.number().min(3).max(3600).default(12).describe('Time per page when the items do not fit.'),
    ink: template.default('default'),
    emptyText: z.string().max(400).default(''),
    unavailableText: z.string().max(400).default('NO SIGNAL'),
  }),
  z.object({
    type: z.literal('clock'),
    ...regionBase,
    format: z.string().min(1).max(60).default('HH:mm'),
    timezone: timezone.optional(),
    align,
    ink: InkSchema.default('default'),
  }),
  z.object({
    type: z.literal('lamp'),
    ...regionBase,
    cols: z.number().int().min(1).default(1),
    source,
    level: template
      .default('{{source.worst}}')
      .describe('Template that produces off, ok, info, warn or error.'),
  }),
]);
export type Region = z.infer<typeof RegionSchema>;

export const PageSchema = z.object({
  id,
  name: z.string().max(80).default(''),
  durationSec: z.number().min(5).max(86400).default(30),
  schedule: ScheduleSchema.optional(),
  regions: z.array(RegionSchema).max(100).default([]),
});
export type Page = z.infer<typeof PageSchema>;

/* ---------- Board ---------- */

export const AppearanceSchema = z.object({
  finish: z.enum(FINISHES).default('graphite'),
  title: z.string().max(60).default('').describe('Printed on the header panel. Empty hides the header.'),
  subtitle: z.string().max(80).default(''),
  nameplate: z.string().max(30).default(''),
  frame: z.enum(['full', 'slim', 'none']).default('full'),
  wear: z.number().min(0).max(1).default(0.35).describe('How aged the flaps look.'),
  colors: z
    .object({ flap: color, ink: color, accent: color, case: color })
    .partial()
    .default({})
    .describe('Overrides for individual colours of the finish.'),
});
export type Appearance = z.infer<typeof AppearanceSchema>;

export const MotionSchema = z.object({
  flapsPerSecond: z.number().min(2).max(40).default(15),
  fallMs: z.number().min(40).max(600).default(105).describe('Time one flap takes to drop.'),
  stagger: z.enum(['none', 'sweep', 'random']).default('sweep'),
  staggerMs: z.number().min(0).max(3000).default(260).describe('Spread of start times across the board.'),
  maxFlaps: z
    .number()
    .int()
    .min(0)
    .max(500)
    .default(0)
    .describe('Longest run of flaps for one change. 0 always turns the whole way, like the real thing.'),
});
export type Motion = z.infer<typeof MotionSchema>;

export const BoardSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(''),
  timezone: timezone.optional(),
  hardware: HardwareSchema.prefault({}),
  appearance: AppearanceSchema.prefault({}),
  motion: MotionSchema.prefault({}),
  sound: z
    .object({
      enabled: z.boolean().default(false),
      volume: z.number().min(0).max(1).default(0.5),
      pack: z
        .string()
        .max(63)
        .default('builtin')
        .describe('"builtin" or the name of an uploaded sound pack.'),
    })
    .prefault({}),
  pages: z.array(PageSchema).min(1).max(30),
  hours: z
    .object({
      schedule: ScheduleSchema.optional().describe('When the board runs. Leave out to run all day.'),
      outside: z.enum(['blank', 'dim']).default('blank'),
    })
    .prefault({}),
  announcements: z
    .object({
      enabled: z.boolean().default(true),
      area: z.object(area).optional().describe('Where takeover messages appear. Defaults to the flap area.'),
    })
    .prefault({}),
});
export type Board = z.infer<typeof BoardSchema>;
export type BoardInput = z.input<typeof BoardSchema>;

/* ---------- Messages ---------- */

export const MessageSchema = z.object({
  id,
  text: z.string().min(1).max(2000),
  level: LevelSchema.default('info'),
  boards: z.array(id).default([]).describe('Empty means every board.'),
  mode: z
    .enum(['feed', 'takeover'])
    .default('feed')
    .describe('feed adds it to the "messages" source. takeover also covers the board.'),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(0).max(100).default(50),
  schedule: ScheduleSchema.optional(),
  durationSec: z.number().int().min(5).max(86400).optional().describe('How long each takeover lasts.'),
  repeatSec: z.number().int().min(10).max(604800).optional().describe('Show the takeover again this often.'),
  createdAt: z.string().optional(),
});
export type Message = z.infer<typeof MessageSchema>;

/* ---------- Data sources ---------- */

export const SourceSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  type: z.string().min(1).max(60),
  enabled: z.boolean().default(true),
  mock: z.boolean().default(false).describe('Serve simulated data and never contact the real service.'),
  refreshSec: z.number().min(1).max(86400).optional().describe('Defaults to what suits the provider.'),
  staleAfterSec: z.number().min(5).max(604800).optional().describe('Age at which data counts as stale.'),
  expireAfterSec: z
    .number()
    .min(5)
    .max(2592000)
    .optional()
    .describe('Age at which boards stop showing the data and say it is unavailable.'),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type SourceConfig = z.infer<typeof SourceSchema>;

export type Item = Record<string, unknown>;
/** What every provider produces. `level` on an item is understood by lamps and inks. */
export interface Dataset {
  items: Item[];
  meta?: Record<string, unknown>;
}

export type SourceHealth = 'starting' | 'live' | 'stale' | 'expired' | 'disabled';

export interface SourceState {
  health: SourceHealth;
  data?: Dataset | undefined;
  updatedAt?: number | undefined;
  error?: string | undefined;
}
