import { agentSwarm } from './agent-swarm.ts';
import { calendar } from './calendar.ts';
import { rest, webhook } from './custom.ts';
import { homeAssistant } from './home-assistant.ts';
import { linear } from './linear.ts';
import { mqtt } from './mqtt.ts';
import type { Provider } from './provider.ts';
import { countdown, maintenance, messages, staticText } from './simple.ts';
import { timetable } from './timetable.ts';
import { uptime, uptimeKuma } from './uptime.ts';
import { weather } from './weather.ts';

/** Add new providers here. See docs/providers.md. */
const ALL: Provider[] = [
  messages,
  calendar,
  countdown,
  weather,
  homeAssistant,
  mqtt,
  linear,
  agentSwarm,
  uptime,
  uptimeKuma,
  maintenance,
  rest,
  webhook,
  staticText,
  timetable,
];

export const PROVIDERS: ReadonlyMap<string, Provider> = new Map(ALL.map((p) => [p.type, p]));
