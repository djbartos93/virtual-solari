import { EventEmitter } from 'node:events';

/** Everything that can make a board look different, plus what the management interface watches. */
export interface Events {
  /** New data, or the health of a source changed. */
  source: [id: string];
  /** A source was added, edited or removed. */
  sources: [];
  boards: [];
  messages: [];
  displays: [];
}

export class Bus {
  private emitter = new EventEmitter().setMaxListeners(0);

  on<K extends keyof Events>(event: K, listener: (...args: Events[K]) => void): () => void {
    this.emitter.on(event, listener as (...args: unknown[]) => void);
    return () => this.emitter.off(event, listener as (...args: unknown[]) => void);
  }

  emit<K extends keyof Events>(event: K, ...args: Events[K]): void {
    this.emitter.emit(event, ...args);
  }
}
