import { hash } from './motion.ts';

/** URLs of recorded sounds. Any list may be empty. */
export interface SoundPack {
  flap: string[];
  chime: string[];
  motor: string[];
}

const MAX_VOICES_PER_FRAME = 7;

/**
 * Plays the clatter. Hundreds of flaps can land within one frame, so landings are grouped: a few voices
 * per frame, louder when there are more of them. That costs the same for a small board and a large one.
 */
export class FlapSound {
  private ctx: AudioContext | undefined;
  private master: GainNode | undefined;
  private flaps: AudioBuffer[] = [];
  private chimes: AudioBuffer[] = [];
  private motors: AudioBuffer[] = [];
  private motor: { source: AudioBufferSourceNode; gain: GainNode } | undefined;
  private counter = 0;

  /** False until the browser allows sound, which without a kiosk flag needs a click. */
  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  async enable(volume: number, pack?: SoundPack): Promise<void> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      const limiter = this.ctx.createDynamicsCompressor();
      this.master = this.ctx.createGain();
      this.master.connect(limiter).connect(this.ctx.destination);
    }
    this.master!.gain.value = volume;
    const load = async (urls: string[] = []) => {
      const loaded = await Promise.allSettled(
        urls.map(async (url) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`${response.status} for ${url}`);
          return this.ctx!.decodeAudioData(await response.arrayBuffer());
        }),
      );
      return loaded.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    };
    [this.flaps, this.chimes, this.motors] = await Promise.all([
      load(pack?.flap),
      load(pack?.chime),
      load(pack?.motor),
    ]);
    if (this.flaps.length === 0) this.flaps = synthesiseFlaps(this.ctx);
    // Do not wait: without a user gesture this promise may never settle.
    void this.ctx.resume();
  }

  disable(): void {
    this.setTurning(false);
    void this.ctx?.close();
    this.ctx = undefined;
  }

  /** `count` flaps landed during the last frame, centred on `pan` (-1 left, 1 right). */
  land(count: number, pan: number, frameSeconds: number): void {
    if (!this.ctx || !this.master || !this.running || count <= 0) return;
    const voices = Math.min(count, MAX_VOICES_PER_FRAME);
    const level = Math.sqrt(count / voices) * 0.34;
    for (let i = 0; i < voices; i++) {
      const roll = hash(++this.counter);
      const source = this.ctx.createBufferSource();
      source.buffer = this.flaps[Math.floor(roll * this.flaps.length)]!;
      source.playbackRate.value = 0.86 + hash(this.counter + 0.5) * 0.3;
      const gain = this.ctx.createGain();
      gain.gain.value = Math.min(level, 1.2) * (0.6 + roll * 0.5);
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan * 0.7 + (roll - 0.5) * 0.5));
      source.connect(gain).connect(panner).connect(this.master);
      source.start(this.ctx.currentTime + frameSeconds * hash(this.counter + 0.25));
    }
  }

  setTurning(turning: boolean): void {
    if (!this.ctx || !this.master) return;
    if (turning && !this.motor && this.motors[0] && this.running) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.motors[0];
      source.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.setTargetAtTime(0.5, this.ctx.currentTime, 0.05);
      source.connect(gain).connect(this.master);
      source.start();
      this.motor = { source, gain };
    } else if (!turning && this.motor) {
      this.motor.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      this.motor.source.stop(this.ctx.currentTime + 0.5);
      this.motor = undefined;
    }
  }

  chime(): void {
    if (!this.ctx || !this.master || !this.running || !this.chimes[0]) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.chimes[Math.floor(Math.random() * this.chimes.length)]!;
    source.connect(this.master);
    source.start();
  }
}

/** Stand-in clicks for when nobody has supplied recordings: a noise tick over a short plastic resonance. */
function synthesiseFlaps(ctx: BaseAudioContext): AudioBuffer[] {
  return Array.from({ length: 6 }, (_, variant) => {
    const length = Math.floor(ctx.sampleRate * 0.045);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    const body = 900 + variant * 170;
    let low = 0;
    for (let i = 0; i < length; i++) {
      const t = i / ctx.sampleRate;
      const noise = Math.random() * 2 - 1;
      low += (noise - low) * 0.42;
      data[i] =
        (noise - low) * Math.exp(-t * 900) * 0.55 +
        low * Math.exp(-t * 260) * 0.6 +
        Math.sin(2 * Math.PI * body * t) * Math.exp(-t * 330) * 0.28 +
        Math.sin(2 * Math.PI * body * 2.71 * t) * Math.exp(-t * 520) * 0.12;
    }
    return buffer;
  });
}
