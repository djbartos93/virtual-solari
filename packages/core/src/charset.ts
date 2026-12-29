/**
 * Character reels.
 *
 * A reel is the ordered set of flaps fitted to one module. Order matters: a module only turns
 * forwards, so the reel order decides how many flaps fall between two characters.
 */

/** Solid colour flaps live in the Unicode private use area, one code unit each. */
export const CHIP_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white'] as const;
export type ChipColor = (typeof CHIP_COLORS)[number];

const CHIP_BASE = 0xe000;

export const chipChar = (color: ChipColor): string =>
  String.fromCharCode(CHIP_BASE + CHIP_COLORS.indexOf(color));

export const chipColor = (ch: string): ChipColor | undefined => CHIP_COLORS[ch.charCodeAt(0) - CHIP_BASE];

const CHIP_TOKEN = new RegExp(`\\{(${CHIP_COLORS.join('|')})\\}`, 'g');

/** Replaces `{red}` style tokens with the private use character for that colour flap. */
export const expandChips = (text: string): string =>
  text.replace(CHIP_TOKEN, (_, color: ChipColor) => chipChar(color));

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const PUNCTUATION = `.,:;-/'"!?&+%°#@()=→↑↓←`;
const CHIPS = CHIP_COLORS.map(chipChar).join('');

export const CHARSETS = {
  /** General purpose. 26 letters, digits, punctuation and colour flaps. */
  standard: ` ${LETTERS}${DIGITS}${PUNCTUATION}${CHIPS}`,
  /** Fewest flaps that still set ordinary text, so it settles soonest. */
  compact: ` ${LETTERS}${DIGITS}.:-/`,
  /** Times, gates and quantities. */
  numeric: ` ${DIGITS}:.-+%°`,
  /** Western European accents. */
  european: ` ${LETTERS}ÄÅÆÇÉÈÊËÍÎÑÓÔÖØŒÚÛÜ${DIGITS}${PUNCTUATION}${CHIPS}`,
  /** Colour flaps only, for pictures and level bars. */
  chips: ` ${CHIPS}`,
} as const;

export type CharsetName = keyof typeof CHARSETS;

/** Resolves a preset name or a literal string of characters to a reel string starting with a blank. */
export function resolveCharset(spec: string): string {
  const preset = (CHARSETS as Record<string, string>)[spec];
  if (preset) return preset;
  const seen = new Set<string>([' ']);
  for (const ch of expandChips(spec)) if (ch.length === 1) seen.add(ch);
  return [...seen].join('');
}

const FALLBACKS: Record<string, string> = {
  '–': '-',
  '—': '-',
  '−': '-',
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '\u00a0': ' ',
  '\t': ' ',
  _: '-',
  '[': '(',
  ']': ')',
  '{': '(',
  '}': ')',
  '|': '/',
  '\\': '/',
  '*': '+',
  '·': '.',
  '•': '-',
  ß: 'S',
  Æ: 'A',
  Ø: 'O',
  Œ: 'O',
  Ł: 'L',
  Đ: 'D',
};

/**
 * Finds the flap index for a character. Tries the character, its upper case form, a typographic
 * equivalent, then the letter without its accent. Anything else shows a blank flap.
 */
export function reelIndex(reel: string, ch: string): number {
  let i = reel.indexOf(ch);
  if (i >= 0) return i;
  const upper = ch.toUpperCase();
  i = reel.indexOf(upper);
  if (i >= 0) return i;
  const fallback = FALLBACKS[upper] ?? FALLBACKS[ch];
  if (fallback !== undefined) {
    i = reel.indexOf(fallback);
    if (i >= 0) return i;
  }
  const bare = upper.normalize('NFD').charAt(0);
  i = reel.indexOf(bare);
  return Math.max(i, 0);
}

/**
 * Prepares arbitrary text for a character grid: expands colour tokens and guarantees one UTF-16 unit
 * per cell, so string offsets and cell offsets are the same thing everywhere else.
 */
export function toCells(text: string): string {
  let out = '';
  for (const ch of expandChips(text).normalize('NFC')) {
    if (ch.length > 1) continue; // emoji and other astral characters have no flap
    const code = ch.charCodeAt(0);
    if (code === 0xfe0f || code === 0x200d) continue;
    out += code < 0x20 && ch !== '\n' ? ' ' : ch;
  }
  return out;
}
