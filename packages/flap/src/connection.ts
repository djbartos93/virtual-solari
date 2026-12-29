import type { BoardFace, ClientMessage, Frame, ServerMessage } from '@solari/core';

export interface ConnectionHandlers {
  board(face: BoardFace, version: string): void;
  frame(frame: Frame): void;
  command?(command: 'reload' | 'identify' | 'exercise'): void;
  /** The board does not exist or the token is wrong. Retrying continues in case that gets fixed. */
  problem?(code: 'not-found' | 'unauthorized' | 'bad-request', message: string): void;
  /** False when the server cannot be heard, true again when it can. */
  link?(up: boolean): void;
}

/** Longer than two missed beats. */
const SILENCE_MS = 25_000;

/** Subscribes to a board and stays subscribed, through restarts and network trouble. */
export class BoardConnection {
  private socket: WebSocket | undefined;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setInterval>;
  private heardAt = performance.now();
  private closed = false;
  private up = false;
  /** Server time minus local time, in milliseconds. */
  clockOffset = 0;
  private board: string;
  private handlers: ConnectionHandlers;
  private options: { name?: string; token?: string };

  constructor(board: string, handlers: ConnectionHandlers, options: { name?: string; token?: string } = {}) {
    this.board = board;
    this.handlers = handlers;
    this.options = options;
    // A dead Wi-Fi link can look open for minutes. Go by whether anything arrives.
    this.watchdog = setInterval(() => {
      if (performance.now() - this.heardAt > SILENCE_MS && this.socket) this.drop();
    }, 5000);
    this.open();
  }

  private open(): void {
    if (this.closed) return;
    this.heardAt = performance.now();
    const socket = new WebSocket(
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/display`,
    );
    this.socket = socket;
    socket.onopen = () => {
      this.send({
        type: 'subscribe',
        board: this.board,
        ...(this.options.name ? { display: this.options.name } : {}),
        ...(this.options.token ? { token: this.options.token } : {}),
      });
    };
    socket.onmessage = (event) => {
      if (socket === this.socket) this.receive(JSON.parse(String(event.data)));
    };
    socket.onclose = () => {
      if (socket === this.socket) this.drop();
    };
  }

  private receive(message: ServerMessage): void {
    this.heardAt = performance.now();
    this.attempts = 0;
    if ('now' in message) this.clockOffset = message.now - Date.now();
    if (!this.up) {
      this.up = true;
      this.handlers.link?.(true);
    }
    if (message.type === 'board') this.handlers.board(message.board, message.version);
    else if (message.type === 'frame') this.handlers.frame(message.frame);
    else if (message.type === 'command') this.handlers.command?.(message.command);
    else if (message.type === 'error') this.handlers.problem?.(message.code, message.message);
  }

  private drop(): void {
    const { socket } = this;
    this.socket = undefined;
    socket?.close();
    if (this.closed) return;
    if (this.up) {
      this.up = false;
      this.handlers.link?.(false);
    }
    // Up to 15 seconds, spread out so a wall of displays does not return in the same instant.
    const wait = Math.min(1000 * 2 ** this.attempts++, 15_000) * (0.6 + Math.random() * 0.4);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.open(), wait);
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.watchdog);
    this.socket?.close();
    this.socket = undefined;
  }
}
