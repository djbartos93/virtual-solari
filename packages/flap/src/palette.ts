import type { Appearance } from '@solari/core';

export interface Palette {
  case: string;
  /** Text printed on the case. */
  print: string;
  flap: string;
  accent: string;
  /** In the order of INKS, then white for words on a coloured flap. */
  inks: string[];
  chips: Record<string, string>;
  lamps: Record<string, string>;
  light: boolean;
}

const DARK_INKS = { ok: '#8fd694', warn: '#ffb938', error: '#ff6450', info: '#8ccdf5' };
const LIGHT_INKS = { ok: '#1c6b36', warn: '#a85a00', error: '#b3121f', info: '#0f5a94' };

const FINISHES: Record<
  Appearance['finish'],
  { case: string; print: string; flap: string; ink: string; accent: string }
> = {
  graphite: { case: '#34363a', print: '#e9e4d6', flap: '#1d1e20', ink: '#f1ebda', accent: '#f5bd1f' },
  petrol: { case: '#0f4a50', print: '#f2ead3', flap: '#17191a', ink: '#f4efe0', accent: '#ff9a4d' },
  signal: { case: '#e0ae17', print: '#17150f', flap: '#191816', ink: '#f8f3e4', accent: '#ffcf33' },
  bakelite: { case: '#4d2c1d', print: '#f0d9b0', flap: '#231915', ink: '#f6e3bf', accent: '#f0953a' },
  alpine: { case: '#c9ccca', print: '#1a1c1e', flap: '#efeee8', ink: '#1a1b1d', accent: '#c4122b' },
};

export const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Channels in 0..1. */
export function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x
    .map((v, i) =>
      Math.round((v + (y[i]! - v) * t) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function paletteFor(appearance: Appearance): Palette {
  const finish = FINISHES[appearance.finish];
  const colors = { ...finish, ...appearance.colors };
  const light = luminance(colors.flap) > 0.45;
  const levels = light ? LIGHT_INKS : DARK_INKS;
  return {
    case: colors.case,
    print: appearance.colors.case ? (luminance(colors.case) > 0.4 ? '#17171a' : '#efe9da') : finish.print,
    flap: colors.flap,
    accent: colors.accent,
    inks: [
      colors.ink,
      colors.accent,
      levels.ok,
      levels.warn,
      levels.error,
      levels.info,
      mix(colors.ink, colors.flap, 0.45),
      light ? '#000000' : '#ffffff',
      '#ffffff',
    ],
    chips: {
      red: '#c8321f',
      orange: '#e0701c',
      yellow: '#eeb71c',
      green: '#2f8a4c',
      blue: '#2468a8',
      violet: '#70468f',
      white: '#ece7d9',
    },
    lamps: { off: '#000000', ok: '#4dff7c', info: '#66c2ff', warn: '#ffab1f', error: '#ff3a24' },
    light,
  };
}
