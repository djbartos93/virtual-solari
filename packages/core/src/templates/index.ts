import type { z } from 'zod';
import type { BoardInput, SourceSchema } from '../schema.ts';
import { panel, rig } from './rig.ts';

export interface Template {
  id: string;
  name: string;
  description: string;
  board: Omit<BoardInput, 'id'>;
  /** Data sources the board expects. Created as mocks if they do not exist yet. */
  sources: z.input<typeof SourceSchema>[];
}

const flights = rig({
  row: 0,
  rows: 10,
  source: 'flights',
  columns: [
    { label: 'Time', cols: 5, charset: 'numeric', template: '{{time | time:HH:mm}}' },
    { label: 'Flight', cols: 7, template: '{{service}}', charset: 'compact' },
    { label: 'To', cols: 19, template: '{{place}}' },
    { label: 'Gate', cols: 3, template: '{{gate}}', charset: 'compact' },
    {
      label: 'Remarks',
      cols: 10,
      template: '{{status}}',
      words: [
        { text: 'ON TIME' },
        { text: 'BOARDING', ink: 'ok' },
        { text: 'LAST CALL', ink: 'warn' },
        { text: 'GATE CLOSED', ink: 'dim' },
        { text: 'DEPARTED', ink: 'dim' },
        { text: 'DELAYED', ink: 'accent' },
        { text: 'CANCELLED', ink: 'highlight', background: '#a3231a' },
      ],
    },
    { lamp: true, template: '{{lamp}}' },
  ],
  table: { sort: { by: 'time' } },
});

const departures: Template = {
  id: 'departures',
  name: 'Airport departures',
  description: 'Times, flights, destinations and gates, with whole-word flaps for remarks.',
  sources: [
    { id: 'flights', name: 'Flights', type: 'timetable', config: { kind: 'flights' } },
    { id: 'messages', name: 'Messages', type: 'messages' },
  ],
  board: {
    name: 'Airport departures',
    hardware: {
      cols: flights.cols,
      rows: 12,
      zones: [...flights.zones, panel(11, 42, 3)],
    },
    appearance: { finish: 'graphite', title: 'Departures', subtitle: 'Partenze', nameplate: 'VS 70' },
    pages: [
      {
        id: 'main',
        regions: [
          flights.region,
          {
            type: 'text',
            row: 11,
            col: 0,
            cols: 42,
            source: 'messages',
            text: '{{text}}',
            ink: 'accent',
            unavailableText: '',
            emptyText: 'PLEASE KEEP YOUR BAGGAGE WITH YOU',
          },
          { type: 'clock', row: 11, col: 45, cols: 5, format: 'HH:mm', ink: 'highlight' },
        ],
      },
    ],
  },
};

const trains = rig({
  row: 0,
  rows: 8,
  source: 'trains',
  columns: [
    { label: 'Due', cols: 5, charset: 'numeric', template: '{{time | time:HH:mm}}' },
    { label: 'From', cols: 17, template: '{{place}}', charset: 'european' },
    { label: 'Calling at', cols: 16, template: '{{via}}', ink: 'dim', charset: 'european' },
    { label: 'Plat.', cols: 2, template: '{{gate}}', align: 'right', charset: 'numeric', labelAlign: 'left' },
    {
      label: 'Expected',
      cols: 8,
      template: '{{status}}',
      words: [
        { text: 'ON TIME' },
        { text: 'ARRIVED', ink: 'ok' },
        { text: '5 LATE', ink: 'accent' },
        { text: '10 LATE', ink: 'accent' },
        { text: '15 LATE', ink: 'accent' },
        { text: '20 LATE', ink: 'accent' },
        { text: '30 LATE', ink: 'accent' },
        { text: 'DELAYED', ink: 'accent' },
        { text: 'CANCELLED', ink: 'highlight', background: '#a3231a' },
      ],
    },
  ],
  table: { sort: { by: 'time' } },
});

const arrivals: Template = {
  id: 'arrivals',
  name: 'Railway arrivals',
  description: 'Trains due, where they come from, and how late they are running.',
  sources: [{ id: 'trains', name: 'Trains', type: 'timetable', config: { kind: 'trains' } }],
  board: {
    name: 'Railway arrivals',
    hardware: { cols: trains.cols, rows: 9, zones: trains.zones },
    appearance: { finish: 'petrol', title: 'Arrivals', subtitle: 'Main line', nameplate: 'VS 70' },
    motion: { flapsPerSecond: 13, stagger: 'random', staggerMs: 500 },
    pages: [{ id: 'main', regions: [trains.region] }],
  },
};

const services = rig({
  row: 0,
  rows: 8,
  source: 'services',
  columns: [
    { lamp: true, template: '{{level}}' },
    { label: 'Service', cols: 16, template: '{{title}}', charset: 'compact' },
    {
      label: 'ms',
      cols: 4,
      template: '{{latencyMs}}',
      align: 'right',
      charset: 'numeric',
      labelAlign: 'right',
    },
    {
      label: 'State',
      cols: 6,
      template: '{{status}}',
      words: [
        { text: 'UP', ink: 'ok' },
        { text: 'SLOW', ink: 'warn' },
        { text: 'DOWN', ink: 'highlight', background: '#a3231a' },
        { text: 'MAINT', ink: 'info' },
        { text: 'WAIT', match: ['PENDING'], ink: 'dim' },
      ],
    },
  ],
  table: { sort: { by: 'rank' }, pageSec: 15 },
});
const sensors = rig({
  row: 0,
  col: services.cols + 2,
  rows: 8,
  source: 'house',
  columns: [
    { label: 'House', cols: 14, template: '{{title}}', charset: 'compact' },
    {
      cols: 7,
      template: '{{state | upper}}{{unit}}',
      align: 'right',
      ink: '{{level}}',
      charset: ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-%°',
    },
  ],
  table: { ink: 'default' },
});
const homelabCols = services.cols + 2 + sensors.cols;

const homelab: Template = {
  id: 'homelab',
  name: 'Homelab operations',
  description: 'Service health with lamps, sensor readings, and the next maintenance window.',
  sources: [
    { id: 'services', name: 'Service checks', type: 'uptime', mock: true, config: { targets: [] } },
    {
      id: 'house',
      name: 'House sensors',
      type: 'home-assistant',
      mock: true,
      config: { url: '', entities: [] },
    },
    {
      id: 'maintenance',
      name: 'Maintenance windows',
      type: 'maintenance',
      config: {
        windows: [
          { title: 'Storage scrub', days: [0], time: '02:00', durationMin: 240 },
          { title: 'Hypervisor patches', days: [3], time: '23:00', durationMin: 90 },
        ],
      },
    },
  ],
  board: {
    name: 'Homelab operations',
    hardware: {
      cols: homelabCols,
      rows: 11,
      zones: [
        ...services.zones,
        ...sensors.zones,
        panel(0, services.cols, 2, 9),
        panel(9, 0, homelabCols, 1, 'Maintenance'),
        { kind: 'lamp', row: 10, col: 0 },
        panel(10, 1, 1),
      ],
    },
    appearance: { finish: 'graphite', title: 'Operations', subtitle: 'Lab status', nameplate: 'VS 70' },
    pages: [
      {
        id: 'main',
        regions: [
          services.region,
          sensors.region,
          { type: 'lamp', row: 10, col: 0, source: 'maintenance', level: '{{level}}' },
          {
            type: 'text',
            row: 10,
            col: 2,
            cols: homelabCols - 2,
            source: 'maintenance',
            text: '{{title}}  {{start | date:ddd D MMM HH:mm}}  {{state}}',
            where: [{ field: 'state', op: 'in', value: 'ACTIVE,UPCOMING' }],
            sort: { by: 'start' },
            emptyText: 'NONE PLANNED',
          },
        ],
      },
    ],
  },
};

const tasks = rig({
  row: 2,
  rows: 8,
  source: 'agents',
  columns: [
    { lamp: true, template: '{{level}}' },
    { label: 'Agent', cols: 10, template: '{{agent}}', charset: 'compact' },
    { label: 'Task', cols: 30, template: '{{title}}' },
    {
      label: 'Age',
      cols: 4,
      template: '{{updatedAt | relative:short}}',
      align: 'right',
      charset: 'compact',
      labelAlign: 'right',
    },
    {
      label: 'State',
      cols: 8,
      template: '{{status}}',
      words: [
        { text: 'RUNNING', ink: 'info' },
        { text: 'QUEUED', ink: 'dim' },
        { text: 'REVIEW', ink: 'accent' },
        { text: 'PAUSED', ink: 'accent' },
        { text: 'DONE', ink: 'ok' },
        { text: 'FAILED', ink: 'highlight', background: '#a3231a' },
        { text: 'CANCELLED', ink: 'dim' },
      ],
    },
  ],
  table: { sort: { by: 'rank' }, emptyText: 'NO TASKS' },
});

const agents: Template = {
  id: 'agents',
  name: 'AI agent tasks',
  description: 'What each agent in a swarm is doing, with totals along the top.',
  sources: [{ id: 'agents', name: 'Agent swarm', type: 'agent-swarm', mock: true, config: { url: '' } }],
  board: {
    name: 'AI agent tasks',
    hardware: {
      cols: tasks.cols,
      rows: 11,
      zones: [
        ...['Running', 'Queued', 'Failed', 'Agents busy'].flatMap((text, i) => [
          panel(0, i * 14, 14, 1, text),
          { kind: 'charset' as const, row: 1, col: i * 14, cols: 5, charset: 'numeric' },
          panel(1, i * 14 + 5, 9),
        ]),
        panel(0, 56, tasks.cols - 56, 2),
        ...tasks.zones,
      ],
    },
    appearance: { finish: 'bakelite', title: 'Agents', subtitle: 'Task execution', nameplate: 'VS 70' },
    pages: [
      {
        id: 'main',
        regions: [
          ...['running', 'queued', 'failed', 'busy'].map((key, i) => ({
            type: 'text' as const,
            row: 1,
            col: i * 14,
            cols: 5,
            source: 'agents',
            text: `{{meta.${key}}}`,
            align: 'right' as const,
            unavailableText: '-',
          })),
          tasks.region,
        ],
      },
    ],
  },
};

const events = rig({
  row: 2,
  rows: 6,
  captions: false,
  source: 'calendar',
  columns: [
    { cols: 5, charset: 'numeric', template: '{{start | time:HH:mm}}' },
    {
      cols: 26,
      template: '{{title}}',
      charset: 'european',
      ink: '{{state | map:NOW=ok,NEXT=accent,*=default}}',
    },
    { cols: 9, template: '{{start | relative}}', align: 'right', ink: 'dim', charset: 'compact' },
  ],
  table: {
    sort: { by: 'start' },
    where: [{ field: 'state', op: 'ne', value: 'PAST' }],
    emptyText: 'NOTHING ELSE TODAY',
  },
});

const agenda: Template = {
  id: 'agenda',
  name: 'Daily agenda',
  description: 'The date, what is next, the weather, and days until something you look forward to.',
  sources: [
    { id: 'calendar', name: 'Calendar', type: 'calendar', mock: true, config: { urls: [] } },
    {
      id: 'weather',
      name: 'Weather',
      type: 'weather',
      mock: true,
      config: { latitude: 45.46, longitude: 9.19 },
    },
    {
      id: 'countdowns',
      name: 'Countdowns',
      type: 'countdown',
      config: { events: [{ title: 'New year', date: '01-01' }] },
    },
  ],
  board: {
    name: 'Daily agenda',
    hardware: {
      cols: events.cols,
      rows: 10,
      zones: [panel(1, 0, events.cols), ...events.zones, panel(8, 0, events.cols)],
    },
    appearance: { finish: 'petrol', wear: 0.3 },
    pages: [
      {
        id: 'main',
        regions: [
          { type: 'clock', row: 0, col: 0, cols: 26, format: 'dddd D MMMM' },
          { type: 'clock', row: 0, col: events.cols - 5, cols: 5, format: 'HH:mm', ink: 'accent' },
          events.region,
          {
            type: 'text',
            row: 9,
            col: 0,
            cols: 24,
            source: 'weather',
            text: '{{temperature | round}}° {{condition}}',
            where: [{ field: 'kind', value: 'now' }],
          },
          {
            type: 'text',
            row: 9,
            col: 24,
            cols: events.cols - 24,
            source: 'countdowns',
            text: '{{title}} {{days}}D',
            align: 'right',
            ink: 'accent',
          },
        ],
      },
    ],
  },
};

const household: Template = {
  id: 'household',
  name: 'Household announcements',
  description: 'Large letters for the kitchen wall. Messages rotate; the weather and time stay put.',
  sources: [
    { id: 'messages', name: 'Messages', type: 'messages' },
    {
      id: 'weather',
      name: 'Weather',
      type: 'weather',
      mock: true,
      config: { latitude: 45.46, longitude: 9.19 },
    },
  ],
  board: {
    name: 'Household announcements',
    hardware: { cols: 22, rows: 7, zones: [panel(5, 0, 22)] },
    appearance: { finish: 'signal', frame: 'full', wear: 0.25 },
    motion: { flapsPerSecond: 14, stagger: 'random', staggerMs: 700 },
    pages: [
      {
        id: 'main',
        regions: [
          {
            type: 'text',
            row: 0,
            col: 0,
            rows: 5,
            cols: 22,
            source: 'messages',
            text: '{{text}}',
            align: 'center',
            valign: 'middle',
            rotateSec: 20,
            emptyText: 'WELCOME HOME',
          },
          {
            type: 'text',
            row: 6,
            col: 0,
            cols: 16,
            source: 'weather',
            text: '{{temperature | round}}° {{condition}}',
            where: [{ field: 'kind', value: 'now' }],
          },
          { type: 'clock', row: 6, col: 17, cols: 5, format: 'HH:mm', ink: 'accent' },
        ],
      },
    ],
  },
};

export const TEMPLATES: Template[] = [departures, arrivals, homelab, agents, agenda, household];
export const findTemplate = (id: string): Template | undefined => TEMPLATES.find((t) => t.id === id);
