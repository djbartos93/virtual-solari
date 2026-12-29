import type { Item } from '@solari/core';
import { z } from 'zod';
import { requestJson } from '../http.ts';
import { defineProvider, WebhookError } from './provider.ts';
import { items, noise, requireSignature } from './util.ts';

const QUERY = `query Board($first: Int!, $filter: IssueFilter) {
  issues(first: $first, filter: $filter, orderBy: updatedAt) {
    nodes {
      identifier title priority priorityLabel dueDate updatedAt
      state { name type }
      assignee { displayName }
      team { key }
      project { name }
    }
  }
}`;

interface Issue {
  identifier: string;
  title: string;
  priority: number;
  priorityLabel: string;
  dueDate: string | null;
  updatedAt: string;
  state: { name: string; type: string };
  assignee: { displayName: string } | null;
  team: { key: string };
  project: { name: string } | null;
}

const STATES = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const;

const toItem = (issue: Issue): Item => ({
  id: issue.identifier,
  title: issue.title,
  state: issue.state.name,
  stateType: issue.state.type,
  priority: issue.priority || 5,
  priorityLabel: issue.priorityLabel,
  assignee: issue.assignee?.displayName ?? '',
  team: issue.team.key,
  project: issue.project?.name ?? '',
  due: issue.dueDate ?? '',
  updatedAt: issue.updatedAt,
  level:
    issue.state.type === 'completed'
      ? 'ok'
      : issue.priority === 1
        ? 'error'
        : issue.priority === 2
          ? 'warn'
          : issue.state.type === 'started'
            ? 'info'
            : 'off',
});

export const linear = defineProvider({
  type: 'linear',
  name: 'Linear issues',
  description: 'Issues from Linear. Add a webhook to update the moment something changes.',
  config: z.object({
    apiKey: z.string().max(200).default('').describe('Personal API key. Read access is enough.'),
    team: z.string().max(20).default('').describe('Team key, such as LAB. Empty means every team.'),
    assignedToMe: z.boolean().default(false),
    states: z.array(z.enum(STATES)).default(['started', 'unstarted']),
    limit: z.number().int().min(1).max(100).default(25),
    webhookSecret: z
      .string()
      .max(200)
      .default('')
      .describe('Signing secret of a Linear webhook, to update at once.'),
    url: z.string().default('https://api.linear.app/graphql'),
  }),
  secrets: ['apiKey', 'webhookSecret'],
  fields: {
    id: 'LAB-42',
    title: 'Replace the UPS battery',
    state: 'In Progress',
    stateType: 'started',
    priority: '1 urgent to 5 none',
    priorityLabel: 'High',
    assignee: 'sam',
    team: 'LAB',
    project: 'Power',
    due: '2026-07-01',
    updatedAt: '2026-06-18T07:00:00Z',
    level: 'warn',
  },
  defaults: { refreshSec: 120 },
  poll: async ({ config, signal }) => {
    if (!config.apiKey) throw new Error('Add a Linear API key');
    const filter: Record<string, unknown> = {};
    if (config.states.length > 0) filter.state = { type: { in: config.states } };
    if (config.team) filter.team = { key: { eq: config.team } };
    if (config.assignedToMe) filter.assignee = { isMe: { eq: true } };
    const result = await requestJson<{
      data?: { issues: { nodes: Issue[] } };
      errors?: { message: string }[];
    }>(config.url, {
      method: 'POST',
      signal,
      headers: { authorization: config.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { first: config.limit, filter } }),
    });
    if (result.errors?.[0]) throw new Error(`Linear: ${result.errors[0].message}`);
    if (!result.data) throw new Error('Linear sent no data');
    return items(result.data.issues.nodes.map(toItem));
  },
  webhook: ({ config, now }, request) => {
    if (!config.webhookSecret) throw new WebhookError(403, 'Set webhookSecret to accept Linear webhooks');
    requireSignature(request, 'linear-signature', config.webhookSecret);
    // The signed body carries its time, so an old recording cannot be sent again later.
    const sent = Number((request.json as { webhookTimestamp?: number } | undefined)?.webhookTimestamp);
    if (!(Math.abs(now() - sent) < 5 * 60_000)) throw new WebhookError(401, 'The webhook is too old');
    return 'refresh';
  },
  mock: ({ config, now }) => {
    const t = now();
    const rows: [string, number][] = [
      ['Replace the UPS battery', 1],
      ['Move DNS to the new host', 2],
      ['Label the patch panel', 4],
      ['Test restore from backup', 2],
      ['Upgrade the hypervisor', 3],
      ['Document VLAN layout', 4],
      ['Alert when disks run hot', 3],
      ['Retire the old switch', 0],
    ];
    return items(
      rows.slice(0, config.limit).map(([title, priority], i) => {
        const type = noise(Math.floor(t / 90_000) * 7 + i) > 0.55 ? 'started' : 'unstarted';
        return toItem({
          identifier: `LAB-${40 + i}`,
          title,
          priority,
          priorityLabel: ['None', 'Urgent', 'High', 'Medium', 'Low'][priority]!,
          dueDate: null,
          updatedAt: new Date(t - i * 2_400_000).toISOString(),
          state: { name: type === 'started' ? 'In Progress' : 'Todo', type },
          assignee: { displayName: ['sam', 'alex', 'kim'][i % 3]! },
          team: { key: 'LAB' },
          project: null,
        });
      }),
    );
  },
});
