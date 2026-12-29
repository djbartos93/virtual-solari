import { z } from 'zod';
import { defineProvider } from './provider.ts';
import { items, noise, pick } from './util.ts';

const CARRIERS = ['AZ', 'BA', 'LH', 'KL', 'AF', 'IB', 'LX', 'SK', 'TP', 'OS', 'SN', 'AY', 'EI', 'LO'];
const CITIES = [
  'Milano Linate',
  'London Heathrow',
  'Frankfurt',
  'Amsterdam',
  'Paris CDG',
  'Madrid Barajas',
  'Zurich',
  'Stockholm Arlanda',
  'Lisboa',
  'Wien Schwechat',
  'Bruxelles',
  'Helsinki Vantaa',
  'Dublin',
  'Warszawa Chopin',
  'Athinai',
  'Istanbul',
  'Oslo Gardermoen',
  'Praha',
  'New York JFK',
  'Tokyo Haneda',
  'Reykjavik',
  'Tunis Carthage',
];
const STATIONS: [string, string][] = [
  ['Roma Termini', 'Firenze Bologna'],
  ['Venezia S.L.', 'Padova Verona'],
  ['Torino P. Nuova', 'Novara'],
  ['Genova P.Princ.', 'Pavia Voghera'],
  ['Napoli Centrale', 'Roma Firenze'],
  ['Bern', 'Brig Domodossola'],
  ['Lecce', 'Bari Ancona'],
  ['Bergamo', 'Treviglio'],
  ['Zürich HB', 'Lugano Chiasso'],
  ['Bologna C.le', 'Parma Piacenza'],
  ['Udine', 'Treviso Mestre'],
  ['Trieste C.le', 'Portogruaro'],
  ['Ancona', 'Rimini Bologna'],
  ['Lugano', 'Chiasso Como'],
];
const LEVELS: Record<string, string> = {
  CANCELLED: 'error',
  DELAYED: 'warn',
  'LAST CALL': 'warn',
  BOARDING: 'ok',
};
const SLOT = 7 * 60_000;

/**
 * A made-up airport or station. The whole timetable is a function of the clock, so it needs no state,
 * is the same on every restart, and moves on by itself as flights board and leave.
 */
export const timetable = defineProvider({
  type: 'timetable',
  name: 'Simulated timetable',
  description: 'An imaginary airport or railway station that runs by the clock. For demonstrations.',
  config: z.object({
    kind: z.enum(['flights', 'trains']).default('flights'),
    count: z.number().int().min(1).max(60).default(20).describe('Number of services listed.'),
  }),
  fields: {
    time: '2026-06-18T07:50:00Z',
    service: 'AZ 1784',
    place: 'Milano Linate',
    via: 'Firenze Bologna',
    gate: 'B12',
    status: 'BOARDING',
    lamp: 'ok',
    level: 'ok',
  },
  defaults: { refreshSec: 10 },
  poll: ({ config, now }) => {
    const t = now();
    const first = Math.floor(t / SLOT);
    const list = Array.from({ length: config.count }, (_, i) => {
      const slot = first + i;
      const time = slot * SLOT + Math.floor(noise(slot) * 5) * 60_000 + 60_000;
      const minutes = (time - t) / 60_000;
      const luck = noise(slot + 9001);
      const base = { id: String(slot), time: new Date(time).toISOString() };
      if (config.kind === 'trains') {
        const [place, via] = pick(STATIONS, slot * 3);
        const late = [5, 10, 15, 20, 30][Math.floor(noise(slot + 5) * 5)];
        const status =
          luck < 0.05
            ? 'CANCELLED'
            : luck < 0.3 && minutes < 40
              ? `${late} LATE`
              : minutes < 1
                ? 'ARRIVED'
                : 'ON TIME';
        const level =
          status === 'CANCELLED'
            ? 'error'
            : status.endsWith('LATE')
              ? 'warn'
              : status === 'ARRIVED'
                ? 'ok'
                : 'off';
        return {
          ...base,
          service: `IC ${600 + (slot % 90)}`,
          place,
          via,
          gate: String(1 + Math.floor(noise(slot + 2) * 18)),
          status,
          level,
          lamp: level,
        };
      }
      const status =
        luck < 0.05
          ? 'CANCELLED'
          : luck < 0.17 && minutes < 90
            ? 'DELAYED'
            : minutes < 1
              ? 'DEPARTED'
              : minutes < 5
                ? 'GATE CLOSED'
                : minutes < 11
                  ? 'LAST CALL'
                  : minutes < 26
                    ? 'BOARDING'
                    : 'ON TIME';
      const level = LEVELS[status] ?? 'off';
      return {
        ...base,
        service: `${pick(CARRIERS, slot * 5)} ${String(100 + Math.floor(noise(slot + 1) * 4800)).padStart(4, '0')}`,
        place: pick(CITIES, slot * 7),
        gate: `${pick(['A', 'B', 'C', 'D'], slot + 3)}${String(1 + Math.floor(noise(slot + 4) * 24)).padStart(2, '0')}`,
        status,
        level,
        lamp: level,
      };
    });
    return items(list);
  },
});
