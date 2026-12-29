import { type Board, compose, type Frame, type Message } from '@solari/core';
import type { Bus } from './bus.ts';
import type { SourceManager } from './sources.ts';
import type { Logger } from './store.ts';

/** Changes that arrive together, such as several entities of one device, become one frame. */
const GATHER_MS = 30;

export interface FrameDeps {
  bus: Bus;
  log: Logger;
  sources: SourceManager;
  boards: { all(): Board[]; get(id: string): Board | undefined };
  messages: { all(): Message[] };
  timezone: string;
}

/**
 * Turns boards and data into frames and tells listeners when one changes.
 *
 * Runs on events, with a pass every second for things that change with the clock: page turns, schedules,
 * countdowns. Composing is cheap (well under a millisecond a board), and a frame is only sent when it is
 * different, so the once-a-second pass costs next to nothing.
 */
export class FrameService {
  private deps: FrameDeps;
  private last = new Map<string, { json: string; frame: Frame }>();
  private listeners = new Map<string, Set<(frame: Frame) => void>>();
  private pending: ReturnType<typeof setTimeout> | undefined;
  private clock: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private failing = new Set<string>();

  constructor(deps: FrameDeps) {
    this.deps = deps;
    const soon = () => {
      this.pending ??= setTimeout(() => {
        this.pending = undefined;
        this.update();
      }, GATHER_MS);
    };
    for (const event of ['source', 'sources', 'boards', 'messages'] as const) deps.bus.on(event, soon);
    this.tick();
  }

  private tick(): void {
    if (this.stopped) return;
    this.update();
    // Just after each whole second, so that schedules and page turns happen on the second.
    this.clock = setTimeout(() => this.tick(), 1005 - (Date.now() % 1000));
  }

  render(board: Board, now = Date.now()): Frame {
    return compose({
      board,
      sources: this.deps.sources.states(),
      messages: this.deps.messages.all(),
      now,
      timezone: this.deps.timezone,
    });
  }

  private update(): void {
    const now = Date.now();
    for (const [id, listeners] of this.listeners) {
      const board = this.deps.boards.get(id);
      if (!board) continue;
      try {
        const frame = this.render(board, now);
        const json = JSON.stringify(frame);
        this.failing.delete(id);
        if (this.last.get(id)?.json === json) continue;
        this.last.set(id, { json, frame });
        for (const listener of listeners) listener(frame);
      } catch (error) {
        // Displays keep the frame they have, and the other boards carry on.
        if (!this.failing.has(id))
          this.deps.log.error({ board: id, error: (error as Error).message }, 'Could not compose a board');
        this.failing.add(id);
      }
    }
  }

  /** Calls back with the current frame at once, and with every different one after that. */
  subscribe(board: Board, listener: (frame: Frame) => void): () => void {
    let set = this.listeners.get(board.id);
    if (!set) this.listeners.set(board.id, (set = new Set()));
    set.add(listener);
    try {
      const frame = this.render(board);
      this.last.set(board.id, { json: JSON.stringify(frame), frame });
      listener(frame);
    } catch (error) {
      this.deps.log.error({ board: board.id, error: (error as Error).message }, 'Could not compose a board');
    }
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(board.id) === set) {
        this.listeners.delete(board.id);
        this.last.delete(board.id);
      }
    };
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.clock);
    clearTimeout(this.pending);
  }
}
