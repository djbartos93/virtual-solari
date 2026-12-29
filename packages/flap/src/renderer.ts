import type { Appearance, Layout, Level } from '@solari/core';
import type { Geometry } from './geometry.ts';
import type { MotionTiming, Run } from './motion.ts';
import type { Palette } from './palette.ts';

export interface LampState {
  level: Level;
  /** Level before the last change, so the filament can fade. */
  previous: Level;
  changedAt: number;
}

export interface Scene {
  layout: Layout;
  appearance: Appearance;
  palette: Palette;
  geometry: Geometry;
  timing: MotionTiming;
}

/** A way of drawing a scene. Implementations keep no motion state of their own. */
export interface Renderer {
  readonly name: 'webgl2' | 'canvas2d';
  /** New board, size or font. Rebuilds textures. */
  setScene(scene: Scene): void;
  /** One run per module, in layout order. Called when a target changes, not every frame. */
  setRuns(runs: readonly Run[], now: number): void;
  setLamps(lamps: readonly LampState[]): void;
  draw(now: number, brightness: number): void;
  dispose(): void;
}
