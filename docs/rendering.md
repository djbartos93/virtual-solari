# Rendering

## What has to be drawn

A flap module is not a character with a flip effect. It shows the upper half of the _next_ flap and the
lower half of the _current_ one, with up to two flaps falling between them. A 60 by 12 board has 720
modules, each turning through up to 60 flaps, and every module is at a different point of its fall.

## What was compared

|                            |                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------- |
| DOM with CSS 3D transforms | The usual way to do this. Six elements per cell.                                       |
| Canvas 2D                  | Falling flaps drawn as vertically squashed images from a sheet of characters.          |
| WebGL2                     | One instanced draw call. The vertex shader works out every flap's angle from the time. |

All three use the same motion code. `npm run bench` turns **every** flap without pause, the worst case, for
2.5 seconds per row. These figures are from an Apple M1 Max with Chrome at 60 Hz, run on 24 December 2026:

| Board   | Screen      | CPU        | Renderer   | Frames/s | Script per frame | Main thread busy | Late frames |
| ------- | ----------- | ---------- | ---------- | -------: | ---------------: | ---------------: | ----------: |
| 40 × 10 | 1920 × 1080 | full speed | **WebGL2** |       60 |          0.04 ms |               2% |          0% |
|         |             |            | Canvas 2D  |       60 |           2.1 ms |              21% |          0% |
|         |             |            | DOM        |        6 |           2.6 ms |              40% |        100% |
| 80 × 24 | 1920 × 1080 | full speed | **WebGL2** |       60 |          0.04 ms |               2% |          0% |
|         |             |            | Canvas 2D  |       60 |           8.5 ms |              91% |          0% |
|         |             |            | DOM        |        1 |            15 ms |        over 100% |        100% |
| 80 × 24 | 3840 × 2160 | full speed | **WebGL2** |       60 |          0.05 ms |               2% |          0% |
|         |             |            | Canvas 2D  |       46 |            13 ms |              65% |         28% |
|         |             |            | DOM        |  under 1 |            20 ms |        over 100% |        100% |
| 80 × 24 | 1920 × 1080 | 6× slower  | **WebGL2** |       60 |           0.1 ms |               7% |          0% |
|         |             |            | Canvas 2D  |        9 |            68 ms |        over 100% |        100% |
|         |             |            | DOM        |  under 1 |           173 ms |        over 100% |        100% |

"6× slower" is Chrome's processor throttling. It does not slow the graphics chip, so it says little about
the fill rate of a small computer such as a Raspberry Pi. That has not been measured. If a board is not
smooth there, start with `?ratio=1` in the address, which draws fewer pixels.

"Over 100%" means the measuring period was overrun by unfinished work.

WebGL2 is the default. Canvas 2D takes over when WebGL2 is missing and draws the small pictures in the
management interface. The DOM version exists only in `bench/dom.ts`.

## How WebGL2 stays cheap

- **Motion is a function of time, not a simulation.** When a target changes, the display writes one short
  record per module: when it starts, how long each flap takes, how many flaps, and from which character.
  Everything else follows from the clock. Between changes the processor sets one number per frame, and a
  slow frame never makes a board fall behind.
- **Characters are printed once** into a texture when the board is set up, at the size they will be shown.
- **The case is a still picture** beneath the flaps.
- **A board at rest draws nothing.** The loop stops when the last flap has settled.

The formulas exist twice, in `packages/flap/src/motion.ts` (sound, Canvas 2D, retargeting) and in the
shader. A browser test runs the real shader on 2000 cases and compares the results.

## What makes it look mechanical

- Reels turn forwards only, through every flap in between, so A to C takes two flaps and C to A nearly a
  whole turn.
- At normal speed the next flap is released before the last one lands. Two are often in the air.
- A flap accelerates as it falls. The last one rattles briefly on its stop.
- Module speeds differ slightly, so a row does not finish in step.
- Changing the target halfway never moves a flap that is already falling. The reel just stops somewhere
  else.
- The light comes from above: a falling flap brightens and darkens with its angle and throws a shadow on
  the one below. Flaps have thickness, uneven wear and visible axle pins.
- The same letter in another colour is a different flap, so it takes a full turn.
- Status words are printed whole on wide flaps, as on airport boards, and lamps fade like filaments.

`packages/flap/src/webgl.ts` has the shaders, `case.ts` paints the case, and `motion.ts` has the timing.
