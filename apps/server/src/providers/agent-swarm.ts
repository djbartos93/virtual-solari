import type { Item } from '@solari/core';
import { z } from 'zod';
import { requestJson } from '../http.ts';
import { defineProvider } from './provider.ts';
import { items, noise } from './util.ts';

interface Task {
  id: string;
  agentId?: string | null;
  title?: string;
  taskPreview?: string;
  task?: string;
  status: string;
  priority?: number;
  progress?: string;
  createdAt: string;
  lastUpdatedAt: string;
  finishedAt?: string;
}
interface Agent {
  id: string;
  name: string;
  isLead?: boolean;
  status: string;
}

/** Every status agent-swarm has, as a word that fits a flap, a level, and an order for the board. */
const STATUS: Record<string, [string, string, number]> = {
  in_progress: ['RUNNING', 'info', 0],
  reviewing: ['REVIEW', 'warn', 1],
  failed: ['FAILED', 'error', 2],
  paused: ['PAUSED', 'warn', 3],
  offered: ['QUEUED', 'off', 4],
  pending: ['QUEUED', 'off', 4],
  unassigned: ['QUEUED', 'off', 5],
  backlog: ['QUEUED', 'off', 6],
  draft: ['QUEUED', 'off', 6],
  completed: ['DONE', 'ok', 7],
  cancelled: ['CANCELLED', 'off', 8],
  superseded: ['CANCELLED', 'off', 8],
  skipped: ['CANCELLED', 'off', 8],
};

const firstLine = (s: string) =>
  s
    .split('\n')
    .find((line) => line.trim())
    ?.replace(/^[#*\s-]+/, '')
    .trim() ?? '';

function build(tasks: Task[], agents: Agent[], now: number, recentHours: number) {
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const list = tasks
    .map((task, order): Item & { rank: number; status: string } => {
      const [status, level, rank] = STATUS[task.status] ?? [task.status.toUpperCase(), 'off', 6];
      return {
        id: task.id,
        agent: (task.agentId && names.get(task.agentId)) || '-',
        title: task.title || firstLine(task.taskPreview ?? task.task ?? '') || 'Untitled',
        progress: firstLine(task.progress ?? ''),
        status,
        level,
        rank: rank * 1000 + order,
        startedAt: task.createdAt,
        updatedAt: task.finishedAt ?? task.lastUpdatedAt,
      };
    })
    // Finished work is news for a while and clutter after that.
    .filter((t) => (t.rank < 7000 ? t.status !== 'FAILED' || recent(t.updatedAt) : recent(t.updatedAt)))
    .sort((a, b) => a.rank - b.rank);
  function recent(at: unknown) {
    return now - Date.parse(String(at)) < recentHours * 3_600_000;
  }
  const count = (status: string) => list.filter((t) => t.status === status).length;
  return items(list, {
    running: count('RUNNING'),
    queued: count('QUEUED'),
    failed: count('FAILED'),
    done: count('DONE'),
    busy: agents.filter((a) => a.status === 'busy').length,
    agents: agents.length,
  });
}

export const agentSwarm = defineProvider({
  type: 'agent-swarm',
  name: 'Agent swarm',
  description: 'Agents and tasks from an agent-swarm server (desplega-ai/agent-swarm).',
  config: z.object({
    url: z.string().max(500).default('').describe('Address of the swarm API, such as http://swarm.lan:3013'),
    apiKey: z.string().max(500).default(''),
    limit: z.number().int().min(1).max(200).default(60),
    recentHours: z.number().min(0.1).max(720).default(12).describe('How long finished tasks stay listed.'),
  }),
  secrets: ['apiKey'],
  fields: {
    agent: 'Coder-1',
    title: 'Fix flaky login test',
    progress: 'Running tests',
    status: 'RUNNING, REVIEW, QUEUED, PAUSED, DONE, FAILED or CANCELLED',
    level: 'info',
    startedAt: '2026-06-18T07:00:00Z',
    updatedAt: '2026-06-18T07:10:00Z',
    rank: '0',
  },
  defaults: { refreshSec: 10 },
  poll: async ({ config, signal, now }) => {
    if (!config.url) throw new Error('Add the address of the swarm API');
    const base = config.url.replace(/\/+$/, '');
    const headers: Record<string, string> = config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {};
    const options = { signal, headers };
    const [tasks, agents] = await Promise.all([
      requestJson<{ tasks: Task[] }>(`${base}/api/tasks?limit=${config.limit}`, options),
      requestJson<{ agents: Agent[] }>(`${base}/api/agents`, options),
    ]);
    if (!Array.isArray(tasks.tasks) || !Array.isArray(agents.agents))
      throw new Error('The swarm API sent something unexpected');
    return build(tasks.tasks, agents.agents, now(), config.recentHours);
  },
  mock: ({ now, config }) => {
    const t = now();
    const agents: Agent[] = ['Lead', 'Coder-1', 'Coder-2', 'Coder-3', 'Research', 'Writer', 'Ops'].map(
      (name, i) => ({
        id: String(i),
        name,
        status: noise(Math.floor(t / 60_000) + i) > 0.4 ? 'busy' : 'idle',
      }),
    );
    const titles = [
      'Triage overnight alerts',
      'Migrate billing jobs to queue',
      'Fix flaky login test',
      'Compare vector stores',
      'Upgrade ingress controller',
      'Release notes 4.2',
      'Rotate staging certificates',
      'Prune old container images',
      'Audit public buckets',
      'Profile the search index',
      'Split the settings page',
      'Backfill missing invoices',
    ];
    const length = 4 * 60_000;
    // A conveyor: each task waits, runs, may be reviewed, then finishes, and a new one joins behind it.
    const belt = Math.floor(t / 40_000);
    const tasks = Array.from({ length: 14 }, (_, i): Task => {
      const n = belt - i + 3;
      const created = n * 40_000;
      const age = t - created;
      const luck = noise(n * 13);
      const run = length * (0.4 + luck);
      const status =
        age < 60_000
          ? 'pending'
          : age < 60_000 + run
            ? age > run && luck > 0.6
              ? 'reviewing'
              : 'in_progress'
            : luck < 0.16
              ? 'failed'
              : 'completed';
      return {
        id: String(n),
        agentId: status === 'pending' ? null : String(n % agents.length),
        title: titles[n % titles.length]!,
        status,
        createdAt: new Date(created).toISOString(),
        lastUpdatedAt: new Date(Math.min(t, Math.max(created, t - (age % 90_000)))).toISOString(),
        ...(age > 60_000 + run ? { finishedAt: new Date(created + 60_000 + run).toISOString() } : {}),
      };
    });
    return build(tasks, agents, t, config.recentHours ?? 12);
  },
});
