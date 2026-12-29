import {
  type Board,
  BoardSchema,
  compose,
  type Dataset,
  type Frame,
  type Message,
  MessageSchema,
  type SourceState,
} from '@solari/core';
import { findTemplate } from '@solari/core/templates';

/** Fixed data so screenshots and measurements can be repeated. */
const NOW = Date.UTC(2026, 5, 18, 7, 42, 0);
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const flights = [
  ['AZ 1784', 'MILANO LINATE', 'B12', 'BOARDING', 'ok'],
  ['BA 0573', 'LONDON HEATHROW', 'A04', 'LAST CALL', 'warn'],
  ['LH 0231', 'FRANKFURT', 'C21', 'ON TIME', 'off'],
  ['KL 1602', 'AMSTERDAM', 'B07', 'DELAYED', 'warn'],
  ['AF 1105', 'PARIS CDG', 'A11', 'ON TIME', 'off'],
  ['IB 3231', 'MADRID BARAJAS', 'D02', 'CANCELLED', 'error'],
  ['LX 1727', 'ZÜRICH', 'C09', 'ON TIME', 'off'],
  ['SK 4714', 'STOCKHOLM ARLANDA', 'A17', 'ON TIME', 'off'],
  ['TP 0837', 'LISBOA', 'B03', 'ON TIME', 'off'],
  ['OS 0502', 'WIEN SCHWECHAT', 'C14', 'GATE CLOSED', 'off'],
].map(([service, place, gate, status, lamp], i) => ({
  time: at(8 + i * 11),
  service,
  place,
  gate,
  status,
  lamp,
}));

const trains = [
  ['ROMA TERMINI', 'FIRENZE BOLOGNA', '4', 'ON TIME'],
  ['VENEZIA S.L.', 'PADOVA VERONA', '11', '10 LATE'],
  ['TORINO P. NUOVA', 'NOVARA', '2', 'ARRIVED'],
  ['GENOVA P.PRINC.', 'PAVIA VOGHERA', '7', 'ON TIME'],
  ['NAPOLI CENTRALE', 'ROMA FIRENZE', '14', 'CANCELLED'],
  ['BERN', 'BRIG DOMODOSSOLA', '3', 'ON TIME'],
  ['LECCE', 'BARI ANCONA', '9', '30 LATE'],
  ['BERGAMO', 'TREVIGLIO', '16', 'ON TIME'],
].map(([place, via, gate, status], i) => ({ time: at(3 + i * 7), place, via, gate, status }));

const services = [
  ['GATEWAY', 2, 'UP', 'ok'],
  ['DNS PRIMARY', 4, 'UP', 'ok'],
  ['NAS', 11, 'UP', 'ok'],
  ['MEDIA SERVER', 842, 'SLOW', 'warn'],
  ['GIT', 38, 'UP', 'ok'],
  ['PHOTO LIBRARY', '', 'DOWN', 'error'],
  ['HOME AUTOMATION', 21, 'UP', 'ok'],
  ['BACKUP TARGET', '', 'MAINT', 'info'],
].map(([title, latencyMs, status, level], rank) => ({ title, latencyMs, status, level, rank }));

const house = [
  ['LIVING ROOM', 21.4, '°C'],
  ['HUMIDITY', 48, '%'],
  ['FRONT DOOR', 'LOCKED', ''],
  ['GARAGE', 'OPEN', '', 'warn'],
  ['SOLAR', 3.2, 'KW'],
  ['BATTERY', 87, '%'],
  ['WASHER', 'DONE', '', 'ok'],
  ['RACK', 31.8, '°C'],
].map(([title, state, unit, level = 'default']) => ({ title, state, unit, level }));

const tasks = [
  ['LEAD', 'Triage overnight alerts', 'RUNNING', 'info', 2],
  ['CODER-1', 'Migrate billing jobs to queue', 'RUNNING', 'info', 14],
  ['CODER-2', 'Fix flaky login test', 'REVIEW', 'warn', 26],
  ['RESEARCH', 'Compare vector stores', 'RUNNING', 'info', 41],
  ['CODER-3', 'Upgrade ingress controller', 'FAILED', 'error', 55],
  ['WRITER', 'Release notes 4.2', 'QUEUED', 'off', 61],
  ['CODER-1', 'Rotate staging certificates', 'DONE', 'ok', 95],
  ['OPS', 'Prune old container images', 'DONE', 'ok', 180],
].map(([agent, title, status, level, age], rank) => ({
  agent,
  title,
  status,
  level,
  rank,
  updatedAt: at(-(age as number)),
}));

const DATA: Record<string, Dataset> = {
  flights: { items: flights },
  trains: { items: trains },
  services: { items: services },
  house: { items: house },
  maintenance: { items: [{ title: 'Storage scrub', start: at(60 * 42), state: 'UPCOMING', level: 'info' }] },
  agents: { items: tasks, meta: { running: 3, queued: 1, failed: 1, busy: 4 } },
  calendar: {
    items: [
      { title: 'Standup', start: at(18), state: 'NEXT', level: 'accent' },
      { title: 'Dentist, Dr. Müller', start: at(108), state: 'LATER' },
      { title: 'Lunch with Marta', start: at(288), state: 'LATER' },
      { title: 'Roadmap review', start: at(408), state: 'LATER' },
      { title: 'Collect bicycle', start: at(618), state: 'LATER' },
    ],
  },
  weather: { items: [{ kind: 'now', temperature: 23.6, condition: 'Partly cloudy' }] },
  countdowns: { items: [{ title: 'Lisbon', days: 23 }] },
  messages: { items: [{ text: 'BINS OUT TONIGHT\n{green} {green} {yellow}\nDINNER AT 19:30' }] },
};

export function demo(id: string): { board: Board; frame: Frame } {
  const template = findTemplate(id);
  if (!template) throw new Error(`No template ${id}`);
  const board = BoardSchema.parse({ id, timezone: 'Europe/Rome', ...template.board });
  return { board, frame: frameFor(board) };
}

export function frameFor(board: Board, message?: string, now = NOW): Frame {
  const sources = new Map<string, SourceState>(
    Object.entries(DATA).map(([key, data]) => [key, { health: 'live', data, updatedAt: now }]),
  );
  const messages: Message[] = message
    ? [MessageSchema.parse({ id: 'demo', text: message, mode: 'takeover', level: 'info' })]
    : [];
  return compose({ board, sources, messages, now });
}

export const blank = (frame: Frame): Frame => ({
  ...frame,
  text: frame.text.map((r) => ' '.repeat(r.length)),
  lamps: [],
  clocks: [],
});
