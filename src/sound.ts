import type { StationKind } from './content';
import { clamp } from './world';

// Every sound is synthesized on the spot: oscillators, filtered noise and envelopes, no audio files.

export interface RideState {
  /** 0–1 of top speed. */
  speed: number;
  throttle: number;
  grounded: boolean;
  /** 0 at sunset, 1 at night. */
  night: number;
  /** 0–1, how close the campfire is. */
  fire: number;
  /** Parked with a card open: keep it quiet enough to read. */
  parked: boolean;
}

interface ToneOptions {
  at?: number;
  dur: number;
  gain: number;
  type?: OscillatorType;
  /** Glide to this frequency over the length of the note. */
  to?: number;
  attack?: number;
  /** Share sent to the reverb. */
  wet?: number;
}

interface NoiseOptions {
  at?: number;
  dur: number;
  gain: number;
  freq: number;
  to?: number;
  q?: number;
  type?: BiquadFilterType;
  attack?: number;
  wet?: number;
}

const GEARS = [0, 0.2, 0.42, 0.68, 1.01];

/** The instruments. Works on any audio context, so it can also be rendered offline. */
export class SoundRig {
  readonly master: GainNode;
  private readonly dry: GainNode;
  private readonly reverb: GainNode;
  private readonly noiseBuffer: AudioBuffer;
  private readonly engine: { osc: OscillatorNode; sub: OscillatorNode; tone: BiquadFilterNode; gain: GainNode; hiss: BiquadFilterNode; hissGain: GainNode };
  private readonly wind: { filter: BiquadFilterNode; gain: GainNode };
  private nextRide = 0;
  private nextCricket = 0;
  private nextBird = 1.5;
  private nextCrackle = 0;

  constructor(private readonly ctx: BaseAudioContext) {
    this.master = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
    this.master.connect(limiter).connect(ctx.destination);
    this.dry = ctx.createGain();
    this.dry.connect(this.master);

    // A short, dark outdoor echo to sit the sounds in the valley.
    const seconds = 1.3;
    const impulse = ctx.createBuffer(2, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = impulse.getChannelData(c);
      let smooth = 0;
      for (let i = 0; i < d.length; i++) {
        smooth += (Math.random() * 2 - 1 - smooth) * 0.35;
        d[i] = smooth * Math.pow(1 - i / d.length, 3.2);
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = impulse;
    this.reverb = ctx.createGain();
    this.reverb.connect(convolver).connect(this.master);

    this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const n = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1;

    // Single-cylinder thumper: one sharp pulse per firing stroke, muffled by a filter that opens with
    // the throttle, over a softer pulse at half the rate for the uneven chug.
    const harmonics = 72;
    const imag = new Float32Array(harmonics);
    for (let i = 1; i < harmonics; i++) imag[i] = (1 / Math.pow(i, 0.55)) * (i % 2 ? 1 : 0.72) * Math.exp(-i / 34);
    const pulse = ctx.createPeriodicWave(new Float32Array(harmonics), imag);
    const osc = ctx.createOscillator();
    const sub = ctx.createOscillator();
    osc.setPeriodicWave(pulse);
    sub.setPeriodicWave(pulse);
    osc.frequency.value = 17;
    sub.frequency.value = 8.5;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.45;
    const drive = ctx.createWaveShaper();
    const curve = new Float32Array(257);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / 128 - 1) * 2.4);
    drive.curve = curve;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 420;
    tone.Q.value = 1.1;
    const rumble = ctx.createBiquadFilter();
    rumble.type = 'highpass';
    rumble.frequency.value = 85;
    // Most of the character sits here, where laptop and phone speakers can still play it.
    const body = ctx.createBiquadFilter();
    body.type = 'peaking';
    body.frequency.value = 460;
    body.Q.value = 0.7;
    body.gain.value = 8;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(drive);
    sub.connect(subGain).connect(drive);
    drive.connect(tone).connect(rumble).connect(body).connect(gain).connect(this.dry);
    osc.start();
    sub.start();
    // Intake hiss on top
    const hiss = ctx.createBiquadFilter();
    hiss.type = 'bandpass';
    hiss.frequency.value = 900;
    hiss.Q.value = 0.8;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0;
    this.loopNoise().connect(hiss).connect(hissGain).connect(this.dry);
    this.engine = { osc, sub, tone, gain, hiss, hissGain };

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 320;
    windFilter.Q.value = 0.5;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    this.loopNoise().connect(windFilter).connect(windGain).connect(this.dry);
    this.wind = { filter: windFilter, gain: windGain };
  }

  private loopNoise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.start(0, Math.random() * 1.5);
    return src;
  }

  private envelope(at: number, { dur, gain, attack = 0.004, wet = 0.25 }: { dur: number; gain: number; attack?: number; wet?: number }) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain, at + attack);
    const end = at + Math.max(dur, attack + 0.01);
    g.gain.exponentialRampToValueAtTime(gain * 0.01, end);
    g.gain.linearRampToValueAtTime(0, end + 0.02);
    g.connect(this.dry);
    if (wet > 0) {
      const send = this.ctx.createGain();
      send.gain.value = wet;
      g.connect(send).connect(this.reverb);
    }
    return g;
  }

  private tone(freq: number, o: ToneOptions) {
    const at = this.ctx.currentTime + (o.at ?? 0);
    const osc = this.ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, at);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, at + o.dur);
    osc.connect(this.envelope(at, o));
    osc.start(at);
    osc.stop(at + o.dur + 0.05);
  }

  private noise(o: NoiseOptions) {
    const at = this.ctx.currentTime + (o.at ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = o.type ?? 'bandpass';
    f.Q.value = o.q ?? 1;
    f.frequency.setValueAtTime(o.freq, at);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, at + o.dur);
    src.connect(f).connect(this.envelope(at, o));
    src.start(at, Math.random() * 1.5);
    src.stop(at + o.dur + 0.05);
  }

  /** Struck metal or glass: a few partials that are not quite in tune with each other. */
  private bell(freq: number, at: number, gain: number, dur = 0.9) {
    for (const [ratio, level, len] of [[1, 1, 1], [2.76, 0.45, 0.6], [5.4, 0.22, 0.35]]) this.tone(freq * ratio, { at, dur: dur * len, gain: gain * level, wet: 0.5 });
  }

  private knock(at: number, freq: number, gain: number) {
    this.tone(freq, { at, dur: 0.11, to: freq * 0.6, gain, type: 'triangle' });
    this.noise({ at, dur: 0.05, freq: freq * 6, q: 0.8, gain: gain * 0.7 });
  }

  // --- Continuous sounds ----------------------------------------------------------

  /** Call every frame; engine, wind and the wildlife follow the ride. */
  ride(s: RideState) {
    const now = this.ctx.currentTime;
    if (now >= this.nextRide) {
      this.nextRide = now + 0.03;
      const gear = GEARS.findIndex((g, i) => s.speed >= g && s.speed < GEARS[i + 1]);
      const inGear = (s.speed - GEARS[gear]) / (GEARS[gear + 1] - GEARS[gear]);
      const load = clamp(s.throttle, 0, 1);
      // 0 = idle, 1 = redline. Each upshift drops the revs; in the air the wheel spins free.
      let revs = s.speed < 0.02 ? load * 0.2 : gear === 0 ? 0.1 + inGear * 0.62 : 0.36 + inGear * 0.42;
      if (!s.grounded) revs = Math.min(1, revs + 0.12 + load * 0.2);
      const fire = 17 + revs * 62 + (Math.random() - 0.5) * (1 - revs) * 1.6;
      const e = this.engine;
      const follow = s.grounded ? 0.07 : 0.12;
      e.osc.frequency.setTargetAtTime(fire, now, follow);
      e.sub.frequency.setTargetAtTime(fire / 2, now, follow);
      e.tone.frequency.setTargetAtTime(480 + revs * 1000 + load * 900, now, 0.06);
      e.gain.gain.setTargetAtTime((0.03 + revs * 0.016 + load * 0.014) * (s.parked ? 0.4 : 1), now, s.parked ? 0.5 : 0.08);
      e.hiss.frequency.setTargetAtTime(700 + revs * 1500, now, 0.08);
      e.hissGain.gain.setTargetAtTime(load * revs * 0.035, now, 0.08);
      this.wind.filter.frequency.setTargetAtTime(280 + s.speed * 700, now, 0.2);
      this.wind.gain.gain.setTargetAtTime(0.012 + s.speed * s.speed * 0.05 + (s.grounded ? 0 : 0.02), now, 0.25);
    }
    if (now >= this.nextCricket) {
      this.nextCricket = now + 0.45 + Math.random() * 0.9;
      const level = clamp(s.night * 1.4 - 0.3, 0, 1);
      const pitch = 4100 + Math.random() * 500;
      if (level > 0) for (let i = 0; i < 3; i++) this.tone(pitch, { at: i * 0.055, dur: 0.045, attack: 0.012, gain: 0.06 * level * (0.5 + Math.random() * 0.5), wet: 0.4 });
    }
    if (now >= this.nextBird) {
      this.nextBird = now + 2.5 + Math.random() * 5;
      const level = clamp(1 - s.night * 2.2, 0, 1);
      const pitch = 2300 + Math.random() * 1300;
      const notes = 2 + Math.floor(Math.random() * 3);
      if (level > 0) for (let i = 0; i < notes; i++) this.tone(pitch * (1 + (i % 2) * 0.18), { at: i * 0.13, dur: 0.1, attack: 0.02, to: pitch * (i % 2 ? 0.95 : 1.25), gain: 0.035 * level, wet: 0.9 });
    }
    if (now >= this.nextCrackle) {
      this.nextCrackle = now + 0.04 + Math.random() * 0.22;
      if (s.fire > 0.05) this.noise({ dur: 0.012 + Math.random() * 0.03, freq: 1400 + Math.random() * 3200, q: 2, gain: 0.22 * s.fire * Math.random(), attack: 0.001, wet: 0.1 });
    }
  }

  // --- One-shots --------------------------------------------------------------------

  jump() {
    this.noise({ dur: 0.42, freq: 380, to: 1900, q: 0.8, gain: 0.7, attack: 0.08 });
  }

  land(force: number) {
    this.tone(150, { dur: 0.22, to: 48, gain: 0.5 * force, type: 'triangle', wet: 0.1 });
    this.noise({ dur: 0.2, freq: 1000, to: 320, q: 0.6, gain: 1.5 * force, wet: 0.1 });
    this.noise({ at: 0.05, dur: 0.12, freq: 2100, q: 3, gain: 0.4 * force });
  }

  bump() {
    this.knock(0, 230, 0.9);
  }

  /** A clink, a step higher for every part already on the stack. */
  pick(count: number) {
    const scale = [0, 2, 4, 7, 9, 12, 14, 16];
    const f = 880 * Math.pow(2, scale[clamp(count - 1, 0, 7)] / 12);
    this.bell(f, 0, 0.13, 0.7);
    this.bell(f * 1.5, 0.08, 0.11, 0.9);
  }

  /** Pulling up somewhere new. */
  discover() {
    this.tone(587, { dur: 0.35, gain: 0.12, type: 'triangle', wet: 0.5 });
    this.tone(880, { at: 0.09, dur: 0.5, gain: 0.12, type: 'triangle', wet: 0.5 });
  }

  /** Plays along with the 1.5 second repair animation of each stop. */
  repair(kind: StationKind) {
    this.repairs[kind]();
    // The same two notes end every job, whatever it was.
    this.bell(1047, 1.5, 0.07, 1.1);
    this.bell(1568, 1.6, 0.07, 1.4);
  }

  private readonly repairs: Record<StationKind, () => void> = {
    // Powers up: a rising hum with sparkles
    ai: () => {
      this.tone(70, { dur: 1.7, to: 420, attack: 0.5, gain: 0.1, type: 'sawtooth', wet: 0.5 });
      [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => this.tone(f, { at: 0.45 + i * 0.14, dur: 0.4, gain: 0.05, wet: 0.7 }));
    },
    // Furious typing, then enter
    code: () => {
      for (let i = 0; i < 13; i++) this.noise({ at: i * 0.085 + Math.random() * 0.03, dur: 0.03, freq: 2300 + Math.random() * 1700, q: 1.6, gain: 0.55, attack: 0.001, wet: 0.08 });
      this.knock(1.27, 260, 0.26);
    },
    // Impact wrench on five nuts, then the car says hello
    garage: () => {
      for (let nut = 0; nut < 3; nut++)
        for (let i = 0; i < 9; i++) {
          const at = nut * 0.32 + i * 0.026;
          this.noise({ at, dur: 0.022, freq: 1900 + nut * 250, q: 2, gain: 0.55, attack: 0.001, wet: 0.12 });
          this.tone(150 + i * 9, { at, dur: 0.024, gain: 0.12, type: 'square', wet: 0 });
        }
      for (const at of [1.05, 1.25]) for (const f of [415, 523]) this.tone(f, { at, dur: 0.12, attack: 0.012, gain: 0.05, type: 'square' });
    },
    // Cough, cough, catch, rev
    moto: () => {
      for (const at of [0, 0.3]) for (let i = 0; i < 3; i++) this.noise({ at: at + i * 0.06, dur: 0.06, freq: 330, q: 0.8, gain: 0.95, wet: 0.1 });
      for (let i = 0, at = 0.62; at < 1.5; i++) {
        const revs = Math.sin(clamp((at - 0.62) / 0.88, 0, 1) * Math.PI);
        this.noise({ at, dur: 0.045, freq: 300 + revs * 520, q: 0.8, gain: 0.8, attack: 0.003, wet: 0.12 });
        at += 0.055 - revs * 0.036;
      }
    },
    // One knock per plank
    trail: () => {
      for (let i = 0; i < 7; i++) this.knock(0.08 + i * 0.19, 240 + (i % 3) * 45, 0.24);
    },
    // Mains hum that stutters before it holds
    calgary: () => {
      for (const [at, dur] of [[0.05, 0.08], [0.24, 0.05], [0.4, 0.14], [0.66, 0.08], [0.85, 0.75]]) {
        this.tone(120, { at, dur, gain: 0.09, type: 'sawtooth', attack: 0.004, wet: 0.2 });
        this.noise({ at, dur: 0.04, freq: 5200, q: 1.5, gain: 0.1, attack: 0.001 });
      }
      [262, 330, 392, 494].forEach((f, i) => this.tone(f, { at: 0.85 + i * 0.05, dur: 1.1, attack: 0.15, gain: 0.035, type: 'triangle', wet: 0.6 }));
    },
    // Nail, nail, nail, and the tarp flaps off
    home: () => {
      for (const at of [0.1, 0.38, 0.66]) {
        this.knock(at, 330, 0.22);
        this.bell(2450, at, 0.035, 0.16);
      }
      this.noise({ at: 0.85, dur: 0.6, freq: 700, to: 2400, q: 0.7, gain: 0.1, attack: 0.15 });
    },
    // Paper, the mailbox lid, and a bicycle bell
    contact: () => {
      for (let i = 0; i < 5; i++) this.noise({ at: i * 0.09, dur: 0.07, freq: 3400 + i * 350, q: 0.8, gain: 0.075, attack: 0.02 });
      this.knock(0.62, 420, 0.2);
      this.bell(780, 0.64, 0.05, 0.3);
      for (const at of [0.98, 1.1]) this.bell(2093, at, 0.05, 0.6);
    },
  };

  /** Far-off thump, then the crackle of falling sparks. */
  firework() {
    this.tone(120, { dur: 0.4, to: 46, gain: 0.2, type: 'triangle', wet: 0.7 });
    this.noise({ dur: 0.55, freq: 1300, to: 240, q: 0.5, gain: 0.4, wet: 0.9 });
    for (let i = 0; i < 12; i++) this.noise({ at: 0.25 + Math.random() * 0.8, dur: 0.02, freq: 3800 + Math.random() * 2600, q: 2, gain: 0.08 * Math.random(), attack: 0.001, wet: 0.5 });
  }

  /** Everything is fixed. */
  fanfare() {
    const chords = [[392, 494, 587], [440, 554, 659], [523, 659, 784, 1047]];
    chords.forEach((chord, i) => chord.forEach((f) => this.tone(f, { at: i * 0.24, dur: i === 2 ? 2 : 0.34, attack: 0.015, gain: 0.06, type: 'triangle', wet: 0.6 })));
    for (let i = 0; i < 8; i++) this.bell(1047 * Math.pow(2, [0, 4, 7, 12, 7, 12, 16, 19][i] / 12), 0.6 + i * 0.09, 0.035, 0.8);
  }
}

const KEY = 'sound';
const VOLUME = 0.9;

/** Switches the rig on and off. Silent until asked: nothing is even created before that. */
export class Sound {
  private ctx: AudioContext | null = null;
  private rig: SoundRig | null = null;
  private on = false;
  private hushed = false;

  constructor(private readonly changed: (on: boolean) => void) {
    document.addEventListener('visibilitychange', () => this.sync());
  }

  /** Someone who turned the sound on last time gets it again once they press play. */
  restore() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {
      /* storage blocked */
    }
    if (saved === 'on' && !this.on) this.toggle();
  }

  /** Must run inside a click or key press, or the browser keeps the audio locked. */
  toggle() {
    this.on = !this.on;
    if (this.on && !this.ctx) {
      try {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
        this.rig = new SoundRig(this.ctx);
        this.rig.master.gain.value = 0;
      } catch {
        this.ctx = this.rig = null;
        this.on = false;
      }
    }
    try {
      localStorage.setItem(KEY, this.on ? 'on' : 'off');
    } catch {
      /* storage blocked */
    }
    this.sync();
    this.changed(this.on);
  }

  /** Quiet while the text view covers the valley. */
  hush(quiet: boolean) {
    this.hushed = quiet;
    this.sync();
  }

  private sync() {
    if (!this.ctx || !this.rig) return;
    const ctx = this.ctx;
    const audible = this.on && !this.hushed && document.visibilityState === 'visible';
    const g = this.rig.master.gain;
    g.cancelScheduledValues(ctx.currentTime);
    if (audible) {
      void ctx.resume();
      g.setTargetAtTime(VOLUME, ctx.currentTime, 0.12);
    } else {
      g.setTargetAtTime(0, ctx.currentTime, 0.03);
      // Let it fade, then stop using the processor altogether.
      setTimeout(() => {
        if (!(this.on && !this.hushed && document.visibilityState === 'visible')) void ctx.suspend();
      }, 200);
    }
  }

  /** The instruments while they can be heard, otherwise null: `sound.play?.jump()`. */
  get play() {
    return this.on && !this.hushed && this.ctx?.state === 'running' ? this.rig : null;
  }
}
