import {
  type Board,
  BoardSchema,
  type Message,
  MessageSchema,
  type SourceConfig,
  SourceSchema,
} from '@solari/core';
import { TEMPLATES } from '@solari/core/templates';
import type { Collection } from './store.ts';

/** One board per template with simulated data, and a few messages. Only for an empty data directory. */
export async function seedDemo(
  boards: Collection<Board>,
  sources: Collection<SourceConfig>,
  messages: Collection<Message>,
): Promise<void> {
  for (const template of TEMPLATES) {
    for (const source of template.sources)
      if (!sources.get(source.id)) await sources.put(SourceSchema.parse(source));
    await boards.put(BoardSchema.parse({ ...template.board, id: template.id }));
  }
  const texts: [string, string, string[]][] = [
    ['bins', 'BINS OUT TONIGHT\n{green} {green} {yellow}\nRECYCLING AND GARDEN', ['household']],
    ['dinner', 'DINNER AT 19:30\nWHO IS COOKING?', ['household']],
    ['plants', 'WATER THE PLANTS\n{green}{green}{green}', ['household']],
    ['baggage', 'PLEASE KEEP YOUR BAGGAGE WITH YOU', ['departures']],
  ];
  for (const [id, text, only] of texts) {
    await messages.put(MessageSchema.parse({ id, text, boards: only, createdAt: new Date().toISOString() }));
  }
}
