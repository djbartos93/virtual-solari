import type { Frame } from './compose.ts';
import type { Board, SourceHealth } from './schema.ts';

/** The parts of a board a display needs. Data source names and page definitions stay on the server. */
export type BoardFace = Pick<Board, 'id' | 'name' | 'hardware' | 'appearance' | 'motion' | 'sound'>;

export type ClientMessage =
  | { type: 'subscribe'; board: string; display?: string; token?: string }
  | { type: 'report'; renderer: string; fps: number; width: number; height: number };

export type ServerMessage =
  | { type: 'board'; board: BoardFace; now: number; version: string }
  | { type: 'frame'; frame: Frame; now: number }
  | { type: 'command'; command: 'reload' | 'identify' | 'exercise' }
  | { type: 'beat'; now: number }
  | { type: 'error'; code: 'not-found' | 'unauthorized' | 'bad-request'; message: string };

export interface DisplayInfo {
  id: string;
  name: string;
  board: string;
  connectedAt: number;
  address: string;
  renderer?: string;
  fps?: number;
  width?: number;
  height?: number;
}

export interface SourceStatus {
  id: string;
  name: string;
  type: string;
  mock: boolean;
  health: SourceHealth;
  updatedAt?: number | undefined;
  nextAttemptAt?: number | undefined;
  failures: number;
  error?: string | undefined;
  itemCount: number;
}

export type AdminEvent =
  | { type: 'source'; status: SourceStatus }
  | { type: 'boards' }
  | { type: 'sources' }
  | { type: 'messages' }
  | { type: 'displays'; displays: DisplayInfo[] };

export const faceOf = (board: Board): BoardFace => ({
  id: board.id,
  name: board.name,
  hardware: board.hardware,
  appearance: board.appearance,
  motion: board.motion,
  sound: board.sound,
});
