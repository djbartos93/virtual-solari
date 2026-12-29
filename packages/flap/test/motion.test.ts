import { BoardSchema, buildLayout } from '@solari/core';
import { describe, expect, it } from 'vitest';
import { cellAt, cellRect, computeGeometry } from '../src/geometry.ts';
import {
  currentTarget,
  type Drum,
  fallAngle,
  flapAt,
  flapState,
  landingsBetween,
  type Run,
  restingRun,
  retarget,
  runEnd,
  SETTLE,
  timing,
} from '../src/motion.ts';

const time = timing(15, 105);
const drum: Drum = { length: 40, maxFlaps: 0 };
const go = (run: Run, index: number, now: number, d = drum, ink = 0) =>
  retarget(run, { index, ink }, now, 0, d, time);

/** What a viewer sees: the standing half, the hanging half, and each flap in the air with its angle. */
function look(run: Run, now: number, length = drum.length) {
  const { released, landed } = flapState(run, now, time.fall);
  const air = [];
  for (let k = landed; k < released; k++) {
    air.push({
      front: flapAt(run, k, length),
      back: flapAt(run, k + 1, length),
      // Rounded, because rebasing a run adds and subtracts the same periods in another order.
      angle: Number(fallAngle(now - run.start - k * run.period, time.fall, k === run.steps - 1).toFixed(9)),
    });
  }
  return { top: flapAt(run, released, length), bottom: flapAt(run, landed, length), air };
}

describe('one run', () => {
  it('turns forwards through every flap in between', () => {
    const run = go(restingRun(38), 3, 100);
    expect(run.steps).toBe(5);
    expect([0, 1, 2, 3, 4, 5].map((s) => flapAt(run, s, 40))).toEqual([38, 39, 0, 1, 2, 3]);
    expect(look(run, 99)).toEqual({ top: 38, bottom: 38, air: [] });
    expect(look(run, runEnd(run, time.fall) + 1e-6)).toEqual({ top: 3, bottom: 3, air: [] });
  });
  it('never has more than two flaps in the air, and usually has two', () => {
    const run = go(restingRun(0), 39, 0);
    let two = 0;
    for (let t = 0; t < runEnd(run, time.fall); t += 0.004) {
      const { air } = look(run, t);
      expect(air.length).toBeLessThanOrEqual(2);
      if (air.length === 2) {
        two++;
        expect(air[0]!.angle).toBeGreaterThan(air[1]!.angle);
      }
    }
    expect(two).toBeGreaterThan(100);
  });
  it('falls without going backwards, then rattles and stops', () => {
    let last = 0;
    for (let t = 0; t <= time.fall; t += 0.001) {
      const a = fallAngle(t, time.fall, true);
      expect(a).toBeGreaterThanOrEqual(last);
      last = a;
    }
    expect(fallAngle(time.fall + 0.05, time.fall, true)).toBeLessThan(Math.PI);
    expect(fallAngle(time.fall + SETTLE, time.fall, true)).toBe(Math.PI);
    expect(fallAngle(time.fall + 0.05, time.fall, false)).toBe(Math.PI);
  });
  it('caps the fall so that flaps cannot pile up', () => {
    expect(timing(30, 600).fall).toBeLessThan(2 / 30);
  });
});

describe('changing target', () => {
  it('returns the same object when there is nothing to do', () => {
    const run = go(restingRun(4), 9, 0);
    expect(go(run, 9, 0.1)).toBe(run);
    expect(go(run, 9, 100)).toBe(run);
  });
  it('does not move anything already in the air', () => {
    for (let now = 0.001; now < 1.2; now += 0.0137) {
      const run = go(restingRun(5), 20, 0);
      for (const target of [7, 20, 21, 4, 12]) {
        const next = go(run, target, now);
        // The last flap may only be known to be the last after the change, so compare the fall itself.
        if (now < run.start + (run.steps - 1) * run.period) expect(look(next, now)).toEqual(look(run, now));
        expect(currentTarget(next, 40).index).toBe(target);
        expect(flapAt(next, next.steps, 40)).toBe(target);
      }
    }
  });
  it('survives a long series of changes and still ends in the right place', () => {
    let run = restingRun(0);
    let now = 0;
    let wanted = 0;
    for (let i = 1; i < 2000; i++) {
      now += (i % 17) * 0.021;
      wanted = (i * 7919) % 40;
      run = go(run, wanted, now);
      expect(run.steps).toBeLessThanOrEqual(42);
    }
    expect(look(run, runEnd(run, time.fall) + 0.001)).toEqual({ top: wanted, bottom: wanted, air: [] });
  });
  it('waits for the last flap to settle before starting again', () => {
    const run = go(restingRun(0), 2, 0);
    const next = go(run, 5, run.start + run.period + 0.05);
    expect(next.start).toBeCloseTo(runEnd(run, time.fall));
  });
  it('makes a whole turn for the same letter in another colour', () => {
    const run = go(restingRun(4), 4, 0, drum, 3);
    expect(run.steps).toBe(40);
    expect(currentTarget(run, 40)).toEqual({ index: 4, ink: 3 });
  });
  it('can be told to take a short cut', () => {
    const run = go(restingRun(1), 31, 0, { length: 40, maxFlaps: 6 });
    expect(run.steps).toBe(6);
    expect([0, 1, 5, 6].map((s) => flapAt(run, s, 40))).toEqual([1, 26, 30, 31]);
  });
});

it('counts every landing exactly once, however frames fall', () => {
  const run = go(restingRun(0), 25, 0);
  let total = 0;
  for (let t = 0; t < 5; t += 0.0171) total += landingsBetween(run, t, t + 0.0171, time.fall);
  expect(total).toBe(25);
});

describe('geometry', () => {
  const board = BoardSchema.parse({
    id: 'b',
    name: 'B',
    hardware: { cols: 50, rows: 12 },
    appearance: { title: 'T' },
    pages: [{ id: 'p' }],
  });
  const layout = buildLayout(board.hardware);
  it.each([
    [1920, 1080],
    [3840, 2160],
    [1080, 1920],
    [420, 236],
    [64, 36],
  ])('fits %i by %i', (w, h) => {
    const g = computeGeometry(layout, board.appearance, w, h);
    const last = cellRect(g, 11, 49);
    expect(g.field.x).toBeGreaterThanOrEqual(0);
    expect(g.header!.y).toBeGreaterThanOrEqual(-1);
    expect(last.x + last.w).toBeLessThanOrEqual(w);
    expect(last.y + last.h).toBeLessThanOrEqual(h);
  });
  it('finds the cell under a point', () => {
    const g = computeGeometry(layout, board.appearance, 1920, 1080);
    const r = cellRect(g, 3, 17);
    expect(cellAt(g, r.x + r.w / 2, r.y + r.h / 2)).toEqual({ row: 3, col: 17 });
  });
});
