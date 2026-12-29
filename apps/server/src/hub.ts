import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type AdminEvent,
  type Board,
  type ClientMessage,
  type DisplayInfo,
  faceOf,
  type ServerMessage,
} from '@solari/core';
import { type WebSocket, WebSocketServer } from 'ws';
import { tokenMatches } from './auth.ts';
import type { Bus } from './bus.ts';
import type { FrameService } from './frames.ts';
import type { SourceManager } from './sources.ts';
import type { Logger } from './store.ts';

const BEAT_MS = 10_000;
/** A display this far behind is not keeping up. Drop it and let it reconnect to the current frame. */
const MAX_BUFFERED = 1_000_000;

export interface HubDeps {
  bus: Bus;
  log: Logger;
  frames: FrameService;
  sources: SourceManager;
  boards: { get(id: string): Board | undefined };
  adminToken: string | undefined;
  displayToken: string | undefined;
  version: string;
}

interface Display {
  socket: WebSocket;
  info: DisplayInfo;
  unsubscribe?: () => void;
  face: string;
}

/** WebSocket endpoints: /ws/display for boards on walls, /ws/admin for the management interface. */
export class Hub {
  private deps: HubDeps;
  private server = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private displays = new Set<Display>();
  private admins = new Set<WebSocket>();
  private alive = new WeakSet<WebSocket>();
  private beat: ReturnType<typeof setInterval>;
  private nextId = 1;
  private announcing: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: HubDeps) {
    this.deps = deps;
    this.beat = setInterval(() => this.heartbeat(), BEAT_MS);
    deps.bus.on('boards', () => this.refreshFaces());
    deps.bus.on('source', (id) => {
      const status = deps.sources.status(id);
      if (status) this.toAdmins({ type: 'source', status });
    });
    for (const type of ['boards', 'sources', 'messages'] as const)
      deps.bus.on(type, () => this.toAdmins({ type }));
  }

  attach(http: Server): void {
    http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const { pathname } = new URL(request.url ?? '/', 'http://localhost');
      if (pathname !== '/ws/display' && pathname !== '/ws/admin') {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      this.server.handleUpgrade(request, socket, head, (ws) => {
        this.alive.add(ws);
        ws.on('pong', () => this.alive.add(ws));
        ws.on('error', () => ws.terminate());
        if (pathname === '/ws/admin') this.acceptAdmin(ws);
        else this.acceptDisplay(ws, request.socket.remoteAddress ?? '');
      });
    });
  }

  private send(socket: WebSocket, message: ServerMessage | AdminEvent): void {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED) {
      socket.terminate();
      return;
    }
    socket.send(JSON.stringify(message));
  }

  private acceptDisplay(socket: WebSocket, address: string): void {
    const display: Display = {
      socket,
      face: '',
      info: { id: String(this.nextId++), name: '', board: '', connectedAt: Date.now(), address },
    };
    socket.on('message', (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(String(raw));
      } catch {
        this.send(socket, { type: 'error', code: 'bad-request', message: 'Send JSON' });
        return;
      }
      if (message?.type === 'subscribe') this.subscribe(display, message);
      else if (message?.type === 'report' && this.displays.has(display)) {
        const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);
        Object.assign(display.info, {
          renderer: String(message.renderer).slice(0, 20),
          fps: n(message.fps),
          width: n(message.width),
          height: n(message.height),
        });
        this.displaysChanged();
      }
    });
    socket.on('close', () => {
      display.unsubscribe?.();
      if (this.displays.delete(display)) this.displaysChanged();
    });
  }

  private subscribe(display: Display, message: Extract<ClientMessage, { type: 'subscribe' }>): void {
    const { displayToken, adminToken } = this.deps;
    const allowed =
      !displayToken ||
      tokenMatches(message.token, displayToken) ||
      (adminToken !== undefined && tokenMatches(message.token, adminToken));
    if (!allowed) {
      this.send(display.socket, {
        type: 'error',
        code: 'unauthorized',
        message: 'This display needs a valid token',
      });
      return;
    }
    display.unsubscribe?.();
    display.unsubscribe = undefined;
    display.face = '';
    display.info.board = String(message.board);
    display.info.name = String(message.display ?? '').slice(0, 60);
    this.displays.add(display);
    this.connect(display);
    this.displaysChanged();
  }

  private connect(display: Display): void {
    const board = this.deps.boards.get(display.info.board);
    if (!board) {
      display.unsubscribe?.();
      display.unsubscribe = undefined;
      display.face = '';
      this.send(display.socket, {
        type: 'error',
        code: 'not-found',
        message: `There is no board called "${display.info.board}"`,
      });
      return;
    }
    const face = JSON.stringify(faceOf(board));
    if (face !== display.face) {
      display.face = face;
      this.send(display.socket, {
        type: 'board',
        board: faceOf(board),
        now: Date.now(),
        version: this.deps.version,
      });
    }
    display.unsubscribe ??= this.deps.frames.subscribe(board, (frame) => {
      this.send(display.socket, { type: 'frame', frame, now: Date.now() });
    });
  }

  /** After an edit: new hardware or colours go out, and displays waiting for a missing board get it. */
  private refreshFaces(): void {
    for (const display of this.displays) this.connect(display);
  }

  private acceptAdmin(socket: WebSocket): void {
    const join = () => {
      this.admins.add(socket);
      this.send(socket, { type: 'displays', displays: this.connected() });
      for (const status of this.deps.sources.statuses()) this.send(socket, { type: 'source', status });
    };
    socket.on('close', () => this.admins.delete(socket));
    if (!this.deps.adminToken) {
      join();
      return;
    }
    const timeout = setTimeout(() => socket.close(4401, 'No token'), 5000);
    socket.once('message', (raw) => {
      clearTimeout(timeout);
      let token: string | undefined;
      try {
        token = JSON.parse(String(raw)).token;
      } catch {}
      if (tokenMatches(token, this.deps.adminToken!)) join();
      else socket.close(4401, 'Wrong token');
    });
  }

  private toAdmins(event: AdminEvent): void {
    for (const socket of this.admins) this.send(socket, event);
  }

  private displaysChanged(): void {
    this.announcing ??= setTimeout(() => {
      this.announcing = undefined;
      this.toAdmins({ type: 'displays', displays: this.connected() });
    }, 100);
  }

  connected(): DisplayInfo[] {
    return [...this.displays].map((d) => d.info);
  }

  /** Returns how many displays it went to. */
  command(command: 'reload' | 'identify' | 'exercise', filter: { board?: string; display?: string }): number {
    let count = 0;
    for (const { socket, info } of this.displays) {
      if (filter.board && info.board !== filter.board) continue;
      if (filter.display && info.id !== filter.display) continue;
      this.send(socket, { type: 'command', command });
      count++;
    }
    return count;
  }

  private heartbeat(): void {
    for (const socket of this.server.clients) {
      if (!this.alive.has(socket)) {
        socket.terminate();
        continue;
      }
      this.alive.delete(socket);
      socket.ping();
    }
    for (const { socket } of this.displays) this.send(socket, { type: 'beat', now: Date.now() });
  }

  stop(): void {
    clearInterval(this.beat);
    clearTimeout(this.announcing);
    for (const socket of this.server.clients) socket.close(1001, 'Server is stopping');
    this.server.close();
  }
}
