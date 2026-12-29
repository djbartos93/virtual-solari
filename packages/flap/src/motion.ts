/**
 * The mechanics of one split-flap module.
 *
 * A module is a drum of hinged flaps that only turns forwards. Each change of character is a "run": a
 * number of flaps released at a fixed rate, each taking `fall` seconds to drop. Release is faster than
 * the fall, so two flaps are normally in the air at once. That overlap is what makes the real thing
 * shimmer instead of looking like a slide show.
 *
 * A run is described completely by a handful of numbers, and the position of every flap is a pure
 * function of those numbers and the time. The vertex shader evaluates the same function, so nothing has
 * to be uploaded while a board is moving. `flapState` below is the reference; keep the GLSL in
 * webgl.ts in step with it (e2e/display.test.mjs compares the two).
 */

export interface Run {
  /** Seconds, on the clock of the board. */
  start: number;
  /** Seconds between releases. */
  period: number;
  steps: number;
  /** Flap showing before the first release. */
  from: number;
  /** Flap `s` steps in is `base + s`, modulo the reel length. Differs from `from` when a run skips. */
  base: number;
  inkFrom: number;
  inkTo: number;
  /** First step printed in `inkTo`. */
  inkSwitch: number;
}

export interface MotionTiming {
  /** Seconds between releases. */
  period: number;
  /** Seconds for one flap to drop. Capped below two periods, so at most two are in the air. */
  fall: number;
}

/** Seconds the last flap spends rattling against the stack before it is still. */
export const SETTLE = 0.24;

const mod = (n: number, m: number) => ((n % m) + m) % m;

export const timing = (flapsPerSecond: number, fallMs: number): MotionTiming => {
  const period = 1 / flapsPerSecond;
  return { period, fall: Math.min(fallMs / 1000, period * 1.95) };
};

/** Angle of a flap: 0 is standing upright, PI is hanging down. Slow to tip over, fast to land. */
export function fallAngle(sinceRelease: number, fall: number, last: boolean): number {
  const t = sinceRelease / fall;
  if (t <= 0) return 0;
  if (t < 1) return Math.PI * (0.16 * t + 0.84 * t ** 2.2);
  if (!last) return Math.PI;
  const after = sinceRelease - fall;
  if (after >= SETTLE) return Math.PI;
  return Math.PI - 0.24 * Math.abs(Math.sin(after * 26)) * Math.exp(-after * 13) * (1 - after / SETTLE);
}

export const flapAt = (run: Run, step: number, length: number): number =>
  mod(step === 0 ? run.from : run.base + step, length);

export interface FlapState {
  /** Flaps let go so far. The standing half shows this step. */
  released: number;
  /** Flaps that have come to rest. The hanging half shows this step. */
  landed: number;
}

export function flapState(run: Run, now: number, fall: number): FlapState {
  const t = now - run.start;
  if (t < 0 || run.steps === 0) return { released: 0, landed: 0 };
  const released = Math.min(Math.floor(t / run.period) + 1, run.steps);
  let landed = Math.min(Math.max(Math.floor((t - fall) / run.period) + 1, 0), run.steps);
  if (landed === run.steps && t < (run.steps - 1) * run.period + fall + SETTLE) landed = run.steps - 1;
  return { released, landed };
}

/** When the last flap has stopped rattling. */
export const runEnd = (run: Run, fall: number): number =>
  run.steps === 0 ? run.start : run.start + (run.steps - 1) * run.period + fall + SETTLE;

export const restingRun = (index = 0, ink = 0): Run => ({
  start: 0,
  period: 1,
  steps: 0,
  from: index,
  base: index,
  inkFrom: ink,
  inkTo: ink,
  inkSwitch: 0,
});

export interface Target {
  index: number;
  ink: number;
}

export interface Drum {
  /** Number of flaps on the reel. */
  length: number;
  /** Longest run allowed, 0 for no limit. */
  maxFlaps: number;
}

export const currentTarget = (run: Run, length: number): Target => ({
  index: flapAt(run, run.steps, length),
  ink: run.steps === 0 ? run.inkFrom : run.inkTo,
});

/**
 * Sends a module to a new flap. Called in the middle of a run it keeps the flaps already in the air
 * exactly where they are and only changes how far the drum goes on turning.
 */
export function retarget(
  run: Run,
  target: Target,
  now: number,
  delay: number,
  drum: Drum,
  time: MotionTiming,
): Run {
  const { length } = drum;
  const current = currentTarget(run, length);
  if (current.index === target.index && current.ink === target.ink) return run;

  const end = runEnd(run, time.fall);
  const lastRelease = run.start + (run.steps - 1) * run.period;
  const idle = run.steps === 0 || now >= lastRelease;

  if (idle || now < run.start) {
    const from = idle ? current.index : flapAt(run, 0, length);
    const ink = idle ? current.ink : run.inkFrom;
    // The same letter in another colour is a different flap, a whole turn away.
    let steps = mod(target.index - from, length) || (target.ink === ink ? 0 : length);
    if (drum.maxFlaps > 0) steps = Math.min(steps, drum.maxFlaps);
    if (steps === 0) return restingRun(from, ink);
    return {
      start: idle ? Math.max(now + delay, run.steps === 0 ? 0 : end) : run.start,
      period: time.period,
      steps,
      from,
      base: target.index - steps,
      inkFrom: ink,
      inkTo: target.ink,
      inkSwitch: 1,
    };
  }

  // Turning. Rebase on the older of the two flaps that can be airborne and extend from there.
  const latest = Math.floor((now - run.start) / run.period);
  const keep = Math.min(latest, 1);
  const first = latest - keep;
  const upright = flapAt(run, latest + 1, length);
  const inkNow = latest + 1 >= run.inkSwitch ? run.inkTo : run.inkFrom;
  const ahead = mod(target.index - upright, length) || (target.ink === inkNow ? 0 : length);
  return {
    start: run.start + first * run.period,
    period: run.period,
    steps: keep + 1 + ahead,
    from: flapAt(run, first, length),
    base: upright - (keep + 1),
    inkFrom: inkNow,
    inkTo: ahead === 0 ? inkNow : target.ink,
    inkSwitch: keep + 2,
  };
}

/** Flaps that hit the stack in the interval (from, to]. Drives the sound. */
export function landingsBetween(run: Run, from: number, to: number, fall: number): number {
  if (run.steps === 0) return 0;
  const count = (t: number) =>
    Math.min(Math.max(Math.floor((t - run.start - fall) / run.period) + 1, 0), run.steps);
  return count(to) - count(from);
}

/** Cheap stable noise in [0, 1) so that every module has its own quirks. */
export const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
