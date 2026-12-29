import { FLAP_VS, fallAngle, flapAt, flapState, type Run, timing } from '@solari/flap';

/** Runs the real vertex shader on given runs and times and reports what each quad shows. */
export function shaderMismatches(count: number): { compared: number; airborne: number; wrong: unknown[] } {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, FLAP_VS],
    [gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float;out vec4 c;void main(){c=vec4(1);}'],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader) ?? 'compile');
    gl.attachShader(program, shader);
  }
  gl.transformFeedbackVaryings(
    program,
    ['v_theta', 'v_tile', 'v_ink', 'gl_Position'],
    gl.INTERLEAVED_ATTRIBS,
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? 'link');
  gl.useProgram(program);
  gl.uniform2f(gl.getUniformLocation(program, 'u_size'), 1000, 1000);
  const out = gl.createBuffer();
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, out);
  gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 7 * 4, gl.STREAM_READ);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, gl.createTransformFeedback());
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
  gl.enable(gl.RASTERIZER_DISCARD);

  const length = 60;
  const firstTile = 100;
  const { period, fall } = timing(15, 105);
  const wrong: unknown[] = [];
  let compared = 0;
  let airborne = 0;
  for (let i = 0; i < count; i++) {
    const steps = i % 7 === 0 ? 0 : 1 + (i % 23);
    const run: Run = {
      start: 5 + (i % 11) / 10,
      period,
      steps,
      from: (i * 7) % length,
      base: (i * 13) % length,
      inkFrom: 1,
      inkTo: 4,
      inkSwitch: Math.min(steps, i % 5),
    };
    // The irrational step keeps times away from the exact moments where float and double may disagree.
    const now = run.start - 0.1 + ((i * 0.6180339) % 1) * (steps * period + fall + 0.5);
    gl.uniform1f(gl.getUniformLocation(program, 'u_time'), now);
    gl.uniform1f(gl.getUniformLocation(program, 'u_fall'), fall);
    gl.vertexAttrib4f(1, 500, 500, 20, 20);
    gl.vertexAttrib4f(2, run.start, run.period, run.steps, run.from);
    gl.vertexAttrib4f(3, run.base, run.inkFrom, run.inkTo, run.inkSwitch);
    gl.vertexAttrib4f(4, firstTile, length, 0.5, 0);

    const seen: [number, number, number][] = [];
    for (let slot = 0; slot < 4; slot++) {
      gl.vertexAttrib4f(0, 0, 0.5, slot, 0);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, 1);
      gl.endTransformFeedback();
      const data = new ArrayBuffer(28);
      gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, new Uint8Array(data));
      const f = new Float32Array(data);
      const n = new Int32Array(data);
      if (f[3] === 2 && f[4] === 2) continue; // moved off screen
      seen.push([f[0]!, n[1]! - firstTile, n[2]!]);
    }

    const { released, landed } = flapState(run, now, fall);
    const ink = (s: number) => (s < run.inkSwitch ? run.inkFrom : run.inkTo);
    const expected: [number, number, number][] = [
      [0, flapAt(run, released, length), ink(released)],
      [Math.PI, flapAt(run, landed, length), ink(landed)],
    ];
    for (let k = landed; k < released; k++) {
      const angle = fallAngle(now - run.start - k * run.period, fall, k === run.steps - 1);
      const step = angle < Math.PI / 2 ? k : k + 1;
      expected.push([angle, flapAt(run, step, length), ink(step)]);
    }
    const order = (list: [number, number, number][]) => [
      list[0]!,
      list[1]!,
      ...list.slice(2).sort((a, b) => a[0] - b[0]),
    ];
    const a = order(seen);
    const b = order(expected);
    airborne += released - landed;
    compared++;
    const same =
      a.length === b.length &&
      a.every((v, j) => Math.abs(v[0] - b[j]![0]) < 0.002 && v[1] === b[j]![1] && v[2] === b[j]![2]);
    if (!same) wrong.push({ run, now, shader: a, code: b });
  }
  return { compared, airborne, wrong: wrong.slice(0, 3) };
}
Object.assign(window, { shaderMismatches, ready: true });
