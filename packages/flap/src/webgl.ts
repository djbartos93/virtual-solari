import { type Atlas, buildAtlas, makeCanvas } from './atlas.ts';
import { lampRadius, paintCase } from './case.ts';
import { cellRect, flapRect } from './geometry.ts';
import { hash, type Run, SETTLE } from './motion.ts';
import { rgb } from './palette.ts';
import type { LampState, Renderer, Scene } from './renderer.ts';

/**
 * WebGL2 renderer. One instanced draw call covers every flap on the board: each module is four quads
 * (standing half, hanging half, and two flaps in the air), and the vertex shader works out from the
 * clock where they are. Per frame the CPU sets one uniform.
 */

const COMMON = `#version 300 es
precision highp float;
precision highp int;
`;

export const FLAP_VS = `${COMMON}
layout(location=0) in vec3 a_corner;   // x 0..1, distance from hinge 0..1, slot 0..3
layout(location=1) in vec4 a_rect;     // centre x, hinge y, width, half height (px, y down)
layout(location=2) in vec4 a_run;      // start, period, steps, from
layout(location=3) in vec4 a_run2;     // base, inkFrom, inkTo, inkSwitch
layout(location=4) in vec3 a_reel;     // first tile, length, seed

uniform float u_time;
uniform float u_fall;
uniform vec2 u_size;

out vec2 v_pos;                        // px across, px from hinge
out vec2 v_face;                       // 0..1 over the whole printed face
flat out int v_tile;
flat out int v_ink;
flat out float v_theta;
flat out vec2 v_shade;                 // angles of the flaps in the air, for shadows
flat out vec2 v_plate;                 // width, half height
flat out float v_seed;
flat out float v_slot;
out vec2 v_board;

const float PI = 3.14159265;
const float SETTLE = ${SETTLE.toFixed(4)};

float flapAt(float s) { return mod(s < 0.5 ? a_run.w : a_run2.x + s, a_reel.y); }
int inkAt(float s) { return int(s < a_run2.w ? a_run2.y : a_run2.z); }

float fallAngle(float since, bool last) {
  float t = since / u_fall;
  if (t <= 0.0) return 0.0;
  if (t < 1.0) return PI * (0.16 * t + 0.84 * pow(t, 2.2));
  if (!last) return PI;
  float after = since - u_fall;
  if (after >= SETTLE) return PI;
  return PI - 0.24 * abs(sin(after * 26.0)) * exp(-after * 13.0) * (1.0 - after / SETTLE);
}

void main() {
  float slot = a_corner.z;
  float steps = a_run.z;
  float t = u_time - a_run.x;
  float released = 0.0;
  float landed = 0.0;
  if (t >= 0.0 && steps > 0.5) {
    released = min(floor(t / a_run.y) + 1.0, steps);
    landed = clamp(floor((t - u_fall) / a_run.y) + 1.0, 0.0, steps);
    if (landed > steps - 0.5 && t < (steps - 1.0) * a_run.y + u_fall + SETTLE) landed = steps - 1.0;
  }
  float airborne = released - landed;
  float older = airborne > 0.5 ? fallAngle(t - landed * a_run.y, landed > steps - 1.5) : PI;
  float newer = airborne > 1.5 ? fallAngle(t - (landed + 1.0) * a_run.y, landed + 1.0 > steps - 1.5) : 0.0;
  v_shade = vec2(older, airborne > 1.5 ? newer : PI);

  float theta;
  float step;
  if (slot < 0.5) { theta = 0.0; step = released; }
  else if (slot < 1.5) { theta = PI; step = landed; }
  else {
    // Painter's order: while the newer flap is still in the upper half it is behind the older one.
    bool drawNewer = (newer < PI * 0.5) == (slot < 2.5);
    if (airborne < (drawNewer ? 1.5 : 0.5)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    theta = drawNewer ? newer : older;
    float k = landed + (drawNewer ? 1.0 : 0.0);
    step = theta < PI * 0.5 ? k : k + 1.0;
  }
  bool upper = theta < PI * 0.5;

  float r = a_corner.y;
  float halfH = a_rect.w;
  float y = cos(theta) * r * halfH;
  float z = sin(theta) * r * halfH;
  // Near camera for the flap itself, distant camera for the board, so tips lean outwards at the edges.
  float s = 1.0 + z / (halfH * 9.0);
  vec2 centre = a_rect.xy;
  vec2 p = vec2((a_corner.x - 0.5) * a_rect.z, -y) * s;
  p += (centre - u_size * 0.5) * z / (max(u_size.x, u_size.y) * 2.2);
  vec2 ndc = (centre + p) / u_size * 2.0 - 1.0;
  float w = 1.0 / s;
  gl_Position = vec4(ndc.x * w, -ndc.y * w, 0.0, w);

  v_pos = vec2(a_corner.x * a_rect.z, r * halfH);
  v_face = vec2(a_corner.x, upper ? 0.5 - 0.5 * r : 0.5 + 0.5 * r);
  v_tile = int(a_reel.x + flapAt(step) + 0.5);
  v_ink = inkAt(step);
  v_theta = theta;
  v_plate = vec2(a_rect.z, halfH);
  v_seed = a_reel.z;
  v_slot = slot;
  v_board = centre / u_size;
}`;

const FLAP_FS = `${COMMON}
in vec2 v_pos;
in vec2 v_face;
flat in int v_tile;
flat in int v_ink;
flat in float v_theta;
flat in vec2 v_shade;
flat in vec2 v_plate;
flat in float v_seed;
flat in float v_slot;
in vec2 v_board;

uniform sampler2D u_atlas;
uniform sampler2D u_tiles;
uniform sampler2D u_noise;
uniform vec3 u_inks[9];
uniform vec3 u_flap;
uniform float u_wear;
uniform float u_unit;
uniform float u_brightness;

out vec4 outColor;

const float PI = 3.14159265;
const vec2 LIGHT = vec2(0.735, 0.678);   // up, towards the viewer

float hash(float n) { return fract(sin(n * 12.9898) * 43758.5453); }

float roundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// How much of the light on the hanging half a flap in the air takes away. r is distance from the hinge.
float shadowBelow(float theta, float r) {
  float reach = LIGHT.x / LIGHT.y * sin(theta) - cos(theta);
  float soft = 0.05 + 0.35 * sin(theta);
  return smoothstep(-soft, soft, reach - r) * smoothstep(0.0, 0.12, sin(theta));
}

void main() {
  vec2 plate = v_plate;
  float r = v_pos.y / plate.y;
  bool upper = v_theta < PI * 0.5;

  // Outline: rounded outer corners, a slit at the hinge and a notch for each axle.
  // No minimum width: on a small board a full dark pixel here turns every 0, 6 and 9 into an 8.
  float slit = plate.y * 0.013;
  float radius = min(u_unit * 0.07, plate.y * 0.2);
  vec2 mid = vec2(plate.x * 0.5, 0.0);
  float d = roundedBox(v_pos - mid, plate * vec2(0.5, 1.0), radius);
  d = max(d, slit - v_pos.y);
  vec2 notch = vec2(u_unit * 0.05, plate.y * 0.1);
  vec2 fromSide = vec2(min(v_pos.x, plate.x - v_pos.x), v_pos.y);
  vec2 q = fromSide - notch;
  d = max(d, -max(q.x, q.y));
  float aa = max(fwidth(d), 1e-4);
  float mask = clamp(0.5 - d / aa, 0.0, 1.0);
  if (mask <= 0.0) discard;

  vec4 rect = texelFetch(u_tiles, ivec2(v_tile, 0), 0);
  vec4 ground = texelFetch(u_tiles, ivec2(v_tile, 1), 0);
  float id = float(v_tile) * 7.0 + v_seed * 131.0 + (upper ? 0.0 : 0.5);
  float quirk = hash(id);

  // Flaps never hang perfectly true. A fraction of a pixel is enough to stop it looking printed.
  vec2 slip = (vec2(hash(id + 1.0), hash(id + 2.0)) - 0.5) * vec2(0.012, 0.007) * u_unit / plate.x;
  vec2 uv = (rect.xy + clamp(v_face + slip, 0.0, 1.0) * rect.zw) / vec2(textureSize(u_atlas, 0));
  float ink = texture(u_atlas, uv).r;

  vec2 grainUv = (v_pos + vec2(quirk, hash(id + 3.0)) * 977.0) / 256.0;
  vec4 noise = texture(u_noise, grainUv);
  vec4 blotch = texture(u_noise, grainUv * 0.16);

  // Paint chips off where fingers and neighbouring flaps rub: outer edge first, then at random.
  float edge = smoothstep(0.55, 1.0, r);
  float rub = smoothstep(0.78 - 0.16 * edge, 0.92, blotch.g * 0.62 + noise.r * 0.38);
  // Small boards have too few pixels per letter to lose any.
  ink *= 1.0 - u_wear * 0.8 * rub * clamp(u_unit / 48.0, 0.3, 1.0);

  vec3 base = u_flap;
  base += (quirk - 0.5) * 0.022 * (0.4 + u_wear);
  base = mix(base, base * 1.18 + 0.012, u_wear * blotch.r * 0.6);
  if (ground.a > 0.5) {
    vec3 paint = ground.rgb * (0.94 + 0.08 * quirk);
    paint *= 1.0 - u_wear * 0.22 * rub;
    base = paint;
  }
  vec3 color = mix(base, u_inks[v_ink] * (0.95 + 0.05 * noise.g), ink);
  color *= 1.0 + (noise.b - 0.5) * 0.10;

  // Light. Normal of the visible face, as (up, towards viewer).
  vec2 n = upper ? vec2(-sin(v_theta), cos(v_theta)) : vec2(sin(v_theta), -cos(v_theta));
  // Each half is very slightly bowed.
  n = normalize(n + vec2(upper ? (r - 0.45) * 0.10 : (0.42 - r) * 0.11, 0.0) + vec2((quirk - 0.5) * 0.035, 0.0));
  float diffuse = max(dot(n, LIGHT), 0.0) / LIGHT.y;
  float light = 0.30 + 0.70 * diffuse;
  vec2 halfway = normalize(LIGHT + vec2(0.0, 1.0));
  float gloss = pow(max(dot(n, halfway), 0.0), 26.0) * 0.085;

  float shade = 1.0;
  float crease = mix(0.92, 0.70, smoothstep(16.0, 40.0, plate.y));
  if (v_slot < 0.5) {
    // The case overhangs the top of the opening.
    shade *= mix(0.62, 1.0, smoothstep(0.0, 0.17, 1.0 - r));
    // Flaps leaning out in front keep light off the one behind.
    float lean = min(v_shade.x, v_shade.y);
    shade *= 1.0 - 0.45 * smoothstep(0.0, 0.5, lean) * (1.0 - smoothstep(0.9, 2.2, lean)) * (1.0 - 0.6 * r);
  } else if (v_slot < 1.5) {
    shade *= mix(crease, 1.0, smoothstep(0.0, 0.10, r));
    float dark = max(shadowBelow(v_shade.x, r), shadowBelow(v_shade.y, r));
    shade *= 1.0 - 0.72 * dark;
  } else {
    shade *= upper ? 1.0 : mix(0.80, 1.0, smoothstep(0.0, 0.10, r));
    // Edge of the plastic catches the light while the flap points at you.
    float rim = smoothstep(1.0 - 2.2 / plate.y, 1.0, r) * sin(v_theta);
    gloss += rim * 0.22;
  }

  // One lamp above the board: brightest at the top centre.
  float pool = 1.07 - 0.17 * v_board.y - 0.13 * pow(abs(v_board.x - 0.5) * 2.0, 2.0);
  vec3 lit = (color * light * shade + gloss * shade * vec3(1.0, 0.97, 0.90)) * pool * u_brightness;
  outColor = vec4(lit * mask, mask);
}`;

const QUAD_VS = `${COMMON}
layout(location=0) in vec2 a_pos;
out vec2 v_uv;
void main() { v_uv = a_pos; gl_Position = vec4(a_pos * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0); }`;

const CASE_FS = `${COMMON}
in vec2 v_uv;
uniform sampler2D u_case;
uniform float u_brightness;
out vec4 outColor;
void main() { outColor = vec4(texture(u_case, v_uv).rgb * u_brightness, 1.0); }`;

const LAMP_VS = `${COMMON}
layout(location=0) in vec2 a_pos;
layout(location=1) in vec3 a_lamp;     // centre, radius
layout(location=2) in vec3 a_color;
uniform vec2 u_size;
out vec2 v_p;
out vec3 v_color;
void main() {
  v_p = (a_pos - 0.5) * 2.0 * 4.0;
  v_color = a_color;
  vec2 ndc = (a_lamp.xy + v_p * a_lamp.z) / u_size * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}`;

const LAMP_FS = `${COMMON}
in vec2 v_p;
in vec3 v_color;
uniform float u_brightness;
out vec4 outColor;
void main() {
  float d = length(v_p);
  float power = max(v_color.r, max(v_color.g, v_color.b));
  float aa = fwidth(d);
  float lens = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
  float hot = exp(-dot(v_p - vec2(0.0, 0.12), v_p - vec2(0.0, 0.12)) * 2.4);
  vec3 glass = vec3(0.16, 0.15, 0.14) * (0.55 - 0.35 * v_p.y) * max(u_brightness, 0.0);
  float ribs = 0.88 + 0.12 * cos(v_p.x * 17.0);
  vec3 body = glass + v_color * (0.62 + 0.25 * (1.0 - d)) * ribs + hot * power * vec3(0.75, 0.70, 0.60);
  float glint = exp(-dot((v_p - vec2(-0.32, -0.42)) * vec2(1.0, 1.6), (v_p - vec2(-0.32, -0.42)) * vec2(1.0, 1.6)) * 22.0) * 0.45;
  body += glint * u_brightness;
  vec3 halo = v_color * 0.42 * exp(-max(d - 1.0, 0.0) * 1.7) * smoothstep(4.0, 2.2, d);
  outColor = vec4(mix(halo, body, lens), lens);
}`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ].map(([type, source]) => {
    const shader = gl.createShader(type as number)!;
    gl.shaderSource(shader, source as string);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const log = shaders.map((s) => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(program);
    throw new Error(`Shader failed to build: ${log}`);
  }
  for (const s of shaders) gl.deleteShader(s);
  return program;
}

const FLOATS = 15;
const LAMP_FLOATS = 6;

export class WebGLRenderer implements Renderer {
  readonly name = 'webgl2' as const;
  private gl: WebGL2RenderingContext;
  private canvas: HTMLCanvasElement;
  private flapProgram!: WebGLProgram;
  private caseProgram!: WebGLProgram;
  private lampProgram!: WebGLProgram;
  private uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private flapVao!: WebGLVertexArrayObject;
  private quadVao!: WebGLVertexArrayObject;
  private lampVao!: WebGLVertexArrayObject;
  private instances!: WebGLBuffer;
  private lampBuffer!: WebGLBuffer;
  private textures: Record<'atlas' | 'tiles' | 'noise' | 'case', WebGLTexture>;
  private data = new Float32Array(0);
  private lampData = new Float32Array(0);
  private lamps: readonly LampState[] = [];
  private scene: Scene | undefined;
  private atlas: Atlas | undefined;
  private caseCanvas = makeCanvas(1, 1);
  private epoch = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      desynchronized: false,
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.canvas = canvas;
    this.textures = {
      atlas: gl.createTexture(),
      tiles: gl.createTexture(),
      noise: gl.createTexture(),
      case: gl.createTexture(),
    };
    this.build();
  }

  private build(): void {
    const { gl } = this;
    this.flapProgram = compile(gl, FLAP_VS, FLAP_FS);
    this.caseProgram = compile(gl, QUAD_VS, CASE_FS);
    this.lampProgram = compile(gl, LAMP_VS, LAMP_FS);

    const corners: number[] = [];
    for (let slot = 0; slot < 4; slot++) {
      for (const [x, r] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [0, 1],
        [1, 0],
        [1, 1],
      ] as const)
        corners.push(x, r, slot);
    }
    this.flapVao = gl.createVertexArray();
    gl.bindVertexArray(this.flapVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    this.instances = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    let offset = 0;
    for (const [location, size] of [
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 3],
    ] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
      gl.vertexAttribDivisor(location, 1);
      offset += size;
    }

    const quad = gl.createBuffer();
    const quadData = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]);
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.lampVao = gl.createVertexArray();
    gl.bindVertexArray(this.lampVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.lampBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lampBuffer);
    for (const [location, at] of [
      [1, 0],
      [2, 3],
    ] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, LAMP_FLOATS * 4, at * 4);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);

    // Same seed every time, so a board keeps its scratches across reloads.
    const size = 256;
    const noise = new Uint8Array(size * size * 4);
    let state = 0x2f6e2b1;
    for (let i = 0; i < noise.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noise[i] = state >>> 24;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.noise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  }

  private uniform(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    let names = this.uniforms.get(program);
    if (!names) this.uniforms.set(program, (names = new Map()));
    let location = names.get(name);
    if (location === undefined) names.set(name, (location = this.gl.getUniformLocation(program, name)));
    return location;
  }

  setScene(scene: Scene): void {
    const { gl } = this;
    this.scene = scene;
    const { geometry: g, layout, palette, appearance } = scene;
    this.canvas.width = g.width;
    this.canvas.height = g.height;

    this.atlas = buildAtlas(
      layout.reels,
      (reel) => flapRect(g, 0, 0, reel.span),
      palette,
      rgb,
      Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE)),
    );
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, this.atlas.canvas as HTMLCanvasElement);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);

    const tiles = new Float32Array(this.atlas.total * 8);
    tiles.set(this.atlas.rects, 0);
    tiles.set(this.atlas.grounds, this.atlas.total * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.tiles);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.atlas.total, 2, 0, gl.RGBA, gl.FLOAT, tiles);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    paintCase(layout, g, appearance, palette, this.caseCanvas);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.case);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.caseCanvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.data = new Float32Array(layout.modules.length * FLOATS);
    layout.modules.forEach((m, i) => {
      const r = flapRect(g, m.row, m.col, m.span);
      this.data.set([r.x + r.w / 2, r.y + r.h / 2, r.w, r.h / 2], i * FLOATS);
      this.data.set(
        [this.atlas!.offsets[m.reel.id]!, m.reel.tiles.length, Math.floor(hash(m.row * 211 + m.col) * 997)],
        i * FLOATS + 12,
      );
    });
    this.lampData = new Float32Array(layout.lamps.length * LAMP_FLOATS);
    layout.lamps.forEach((l, i) => {
      const r = cellRect(g, l.row, l.col, l.span);
      this.lampData.set([r.x + r.w / 2, r.y + r.h / 2, lampRadius(g)], i * LAMP_FLOATS);
    });

    gl.useProgram(this.flapProgram);
    const set = (name: string) => this.uniform(this.flapProgram, name);
    gl.uniform1i(set('u_atlas'), 0);
    gl.uniform1i(set('u_tiles'), 1);
    gl.uniform1i(set('u_noise'), 2);
    gl.uniform3fv(set('u_inks[0]'), palette.inks.flatMap(rgb));
    gl.uniform3fv(set('u_flap'), rgb(palette.flap));
    gl.uniform1f(set('u_wear'), appearance.wear);
    gl.uniform1f(set('u_unit'), g.unit);
    gl.uniform1f(set('u_fall'), scene.timing.fall);
    gl.uniform2f(set('u_size'), g.width, g.height);
    gl.useProgram(this.caseProgram);
    gl.uniform1i(this.uniform(this.caseProgram, 'u_case'), 3);
    gl.useProgram(this.lampProgram);
    gl.uniform2f(this.uniform(this.lampProgram, 'u_size'), g.width, g.height);
  }

  setRuns(runs: readonly Run[], now: number): void {
    // Shader floats have 24 bits. Times relative to the latest change stay precise for years of uptime.
    this.epoch = now;
    runs.forEach((run, i) => {
      const at = i * FLOATS + 4;
      this.data[at] = Math.max(run.start - now, -4000);
      this.data[at + 1] = run.period;
      this.data[at + 2] = run.steps;
      this.data[at + 3] = run.from;
      this.data[at + 4] = run.base;
      this.data[at + 5] = run.inkFrom;
      this.data[at + 6] = run.inkTo;
      this.data[at + 7] = run.inkSwitch;
    });
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
  }

  setLamps(lamps: readonly LampState[]): void {
    this.lamps = lamps;
  }

  draw(now: number, brightness: number): void {
    const { gl, scene } = this;
    if (!scene || gl.isContextLost()) return;
    const { modules, lamps } = scene.layout;
    gl.viewport(0, 0, scene.geometry.width, scene.geometry.height);
    const bind = (unit: number, texture: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    };
    bind(0, this.textures.atlas);
    bind(1, this.textures.tiles);
    bind(2, this.textures.noise);
    bind(3, this.textures.case);

    gl.disable(gl.BLEND);
    gl.useProgram(this.caseProgram);
    gl.uniform1f(this.uniform(this.caseProgram, 'u_brightness'), brightness);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.flapProgram);
    gl.uniform1f(this.uniform(this.flapProgram, 'u_time'), Math.min(now - this.epoch, 4000));
    gl.uniform1f(this.uniform(this.flapProgram, 'u_brightness'), brightness);
    gl.bindVertexArray(this.flapVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 24, modules.length);

    if (lamps.length > 0) {
      lamps.forEach((_, i) => {
        this.lampData.set(lampColor(this.lamps[i], now, scene), i * LAMP_FLOATS + 3);
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lampBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.lampData, gl.DYNAMIC_DRAW);
      gl.useProgram(this.lampProgram);
      gl.uniform1f(this.uniform(this.lampProgram, 'u_brightness'), brightness);
      gl.bindVertexArray(this.lampVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, lamps.length);
    }
    gl.bindVertexArray(null);
  }

  dispose(): void {
    for (const texture of Object.values(this.textures)) this.gl.deleteTexture(texture);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Seconds a filament takes to change. */
export const LAMP_FADE = 0.35;

/** Colour of a lamp now, fading like a filament that has some heat in it. */
export function lampColor(lamp: LampState | undefined, now: number, scene: Scene): [number, number, number] {
  if (!lamp) return [0, 0, 0];
  const t = Math.min(Math.max((now - lamp.changedAt) / LAMP_FADE, 0), 1);
  const rise = 1 - (1 - t) ** 3;
  const to = rgb(scene.palette.lamps[lamp.level]!);
  const from = rgb(scene.palette.lamps[lamp.previous]!);
  return [0, 1, 2].map((i) => from[i]! + (to[i]! - from[i]!) * rise) as [number, number, number];
}
