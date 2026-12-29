import { type Item, zoned } from '@solari/core';
import { z } from 'zod';
import { requestJson } from '../http.ts';
import { defineProvider } from './provider.ts';
import { items, noise } from './util.ts';

/** WMO weather codes: words short enough for flaps, and how much attention they deserve. */
const CODES: Record<number, [string, string]> = {
  0: ['Clear', 'ok'],
  1: ['Fair', 'ok'],
  2: ['Part cloudy', 'ok'],
  3: ['Overcast', 'ok'],
  45: ['Fog', 'info'],
  48: ['Icy fog', 'warn'],
  51: ['Drizzle', 'info'],
  53: ['Drizzle', 'info'],
  55: ['Drizzle', 'info'],
  56: ['Icy drizzle', 'warn'],
  57: ['Icy drizzle', 'warn'],
  61: ['Light rain', 'info'],
  63: ['Rain', 'info'],
  65: ['Heavy rain', 'warn'],
  66: ['Icy rain', 'warn'],
  67: ['Icy rain', 'warn'],
  71: ['Light snow', 'info'],
  73: ['Snow', 'info'],
  75: ['Heavy snow', 'warn'],
  77: ['Snow grains', 'info'],
  80: ['Showers', 'info'],
  81: ['Showers', 'info'],
  82: ['Heavy showers', 'warn'],
  85: ['Snow showers', 'info'],
  86: ['Snow showers', 'warn'],
  95: ['Thunder', 'warn'],
  96: ['Thunder, hail', 'error'],
  99: ['Thunder, hail', 'error'],
};

const condition = (code: number) => CODES[code] ?? ['Unknown', 'off'];

interface Forecast {
  current: Record<string, number>;
  daily: Record<string, (number | string)[]>;
}

export const weather = defineProvider({
  type: 'weather',
  name: 'Weather',
  description:
    'Current conditions and daily forecast from Open-Meteo, with optional US National Weather Service alerts.',
  config: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    units: z.enum(['metric', 'imperial']).default('metric'),
    days: z.number().int().min(1).max(14).default(5),
    alerts: z.enum(['none', 'nws']).default('none').describe('nws covers the United States only.'),
    forecastUrl: z.string().default('https://api.open-meteo.com/v1/forecast'),
    alertsUrl: z.string().default('https://api.weather.gov/alerts/active'),
  }),
  fields: {
    kind: 'now, day or alert',
    temperature: '21.4',
    condition: 'Part cloudy',
    wind: '12',
    humidity: '48',
    high: '24',
    low: '13',
    rain: '20',
    start: '2026-06-18',
    title: 'Alert title',
    level: 'ok',
  },
  defaults: { refreshSec: 900 },
  poll: async ({ config, signal, log, host }) => {
    // Two decimals is about a kilometre: plenty for a forecast, and it does not give away an address.
    const place = { latitude: config.latitude.toFixed(2), longitude: config.longitude.toFixed(2) };
    const url = new URL(config.forecastUrl);
    url.search = new URLSearchParams({
      ...place,
      current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      forecast_days: String(config.days),
      timezone: host.timezone,
      ...(config.units === 'imperial' ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph' } : {}),
    }).toString();
    const alerts = async (): Promise<Item[]> => {
      if (config.alerts === 'none') return [];
      try {
        const data = await requestJson<{ features: { id: string; properties: Record<string, string> }[] }>(
          `${config.alertsUrl}?point=${place.latitude},${place.longitude}`,
          { signal },
        );
        return data.features.map(({ id, properties: p }) => ({
          id,
          kind: 'alert',
          title: p.event,
          detail: p.headline ?? '',
          end: p.ends ?? p.expires,
          level: p.severity === 'Extreme' || p.severity === 'Severe' ? 'error' : 'warn',
        }));
      } catch (error) {
        if (signal.aborted) throw error;
        // A forecast without alerts is still worth showing, but say so rather than implying all is well.
        log.warn({ error: (error as Error).message }, 'Weather alerts are unavailable');
        return [
          { id: 'alerts-unavailable', kind: 'alert-status', title: 'Alerts unavailable', level: 'warn' },
        ];
      }
    };
    const [forecast, alertItems] = await Promise.all([requestJson<Forecast>(url.href, { signal }), alerts()]);
    const { current: c, daily: d } = forecast;
    if (!c || !d?.time) throw new Error('The forecast is missing expected fields');
    const [nowText, nowLevel] = condition(c.weather_code!);
    return items(
      [
        {
          id: 'now',
          kind: 'now',
          temperature: c.temperature_2m,
          humidity: c.relative_humidity_2m,
          wind: c.wind_speed_10m,
          condition: nowText,
          level: nowLevel,
          high: d.temperature_2m_max?.[0],
          low: d.temperature_2m_min?.[0],
        },
        ...d.time.map((start, i) => {
          const [text, level] = condition(d.weather_code?.[i] as number);
          return {
            id: `day-${i}`,
            kind: 'day',
            start,
            condition: text,
            level,
            high: d.temperature_2m_max?.[i],
            low: d.temperature_2m_min?.[i],
            rain: d.precipitation_probability_max?.[i],
          };
        }),
        ...alertItems,
      ],
      { units: config.units, alerts: alertItems.filter((a) => a.kind === 'alert').length },
    );
  },
  mock: ({ config, now, host }) => {
    const t = now();
    const codes = [0, 2, 3, 61, 80, 1, 95];
    const day = Math.floor(t / 86_400_000);
    const convert = (celsius: number) => (config.units === 'imperial' ? celsius * 1.8 + 32 : celsius);
    const hour = zoned(t, host.timezone).hour;
    const swing = Math.sin(((hour - 9) / 24) * Math.PI * 2) * 5;
    const [text, level] = condition(codes[Math.floor(noise(Math.floor(t / 1_800_000)) * codes.length)]!);
    const temperature = convert(16 + swing + noise(Math.floor(t / 300_000)) * 2);
    return items([
      {
        id: 'now',
        kind: 'now',
        temperature,
        humidity: 48,
        wind: 12,
        condition: text,
        level,
        high: convert(24),
        low: convert(12),
      },
      ...Array.from({ length: config.days }, (_, i) => {
        const [dayText, dayLevel] = condition(codes[Math.floor(noise(day + i) * codes.length)]!);
        const high = convert(18 + noise(day + i + 50) * 9);
        return {
          id: `day-${i}`,
          kind: 'day',
          start: new Date(t + i * 86_400_000).toISOString(),
          condition: dayText,
          level: dayLevel,
          high,
          low: high - 9,
          rain: Math.round(noise(day + i + 99) * 100),
        };
      }),
    ]);
  },
});
