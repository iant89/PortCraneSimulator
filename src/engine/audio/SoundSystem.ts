import { liveAudio, sliderGain, type AudioSettings } from './audioSettings';

/**
 * Synthesised crane sound (spec §6 mechanical sounds, §5.5 horn, §22
 * environmental audio) built on Web Audio, so no audio assets are needed.
 *
 * Mixer: every voice feeds one of three buses (machinery, alerts, ambience)
 * whose levels follow the Audio settings live; the buses meet at the master
 * gain and a limiter. Ambience passes through an "outside" low-pass that
 * closes when the operator is in the cab, so the glass dulls the harbour
 * while the trolley drives (which the cab rides on) stay loud.
 *
 * Every sound worth knowing about is also published as a caption for players
 * who cannot hear it (accessibility). Browsers (iOS Safari in particular)
 * only allow audio after a user gesture, so `unlock()` is called from the
 * first pointer or key press. Every call is a no-op when audio is unavailable.
 */

export type CaptionKind = 'machinery' | 'alert' | 'ambience';
export interface Caption {
  text: string;
  kind: CaptionKind;
}

/** Motion of the crane's drives for one rendered frame (all normalised 0..1 unless noted). */
export interface DriveAudio {
  trolley: number;
  gantry: number;
  hoist: number;
  /** Hoisting up (motor working against the load) rather than lowering. */
  hoistRaising: boolean;
  /** Payload as a fraction of rated capacity. */
  load: number;
  brakes: { trolley: boolean; gantry: boolean; hoist: boolean };
  /** Swing rate of the load, rad/s. */
  swingRate: number;
  /** Spreader telescope moving. */
  telescoping: boolean;
  /** Older DC-drive cranes growl; modern variable-frequency drives whine. */
  driveType: 'dc' | 'vfd';
  silent: boolean;
}

export interface AmbienceAudio {
  /** Wind speed, m/s. */
  wind: number;
  /** Rain intensity 0..1. */
  rain: number;
  inCab: boolean;
  /** 0 day … 1 night. */
  night: number;
}

interface Ambience {
  windGain: GainNode;
  windFilter: BiquadFilterNode;
  whistle: OscillatorNode;
  whistleGain: GainNode;
  rainGain: GainNode;
  rainFilter: BiquadFilterNode;
  humGain: GainNode;
  waterGain: GainNode;
}

interface DriveVoice {
  fundamental: OscillatorNode;
  gear: OscillatorNode;
  whine: OscillatorNode;
  whineGain: GainNode;
  filter: BiquadFilterNode;
  gain: GainNode;
}

interface Buses {
  master: GainNode;
  machinery: GainNode;
  alerts: GainNode;
  ambience: GainNode;
  outside: BiquadFilterNode;
}

export class SoundSystem {
  private ctx: AudioContext | null = null;
  private bus: Buses | null = null;
  private horn: { stop: () => void } | null = null;
  private drives: { trolley: DriveVoice; gantry: DriveVoice; hoist: DriveVoice; rumble: GainNode; telescope: GainNode } | null = null;
  private truckEngine: { osc: OscillatorNode; osc2: OscillatorNode; gain: GainNode; pan: StereoPannerNode } | null = null;
  private lastSquelch = -Infinity;
  private ambience: Ambience | null = null;
  private ambienceAt = 0;
  private nextDistant = 0;
  private nextBell = 0;
  private nextCreak = 0;
  private gantryWasMoving = false;
  private lastBrakes: DriveAudio['brakes'] | null = null;
  private noise?: AudioBuffer;
  private settings: AudioSettings = liveAudio.value;
  private background = false;
  private readonly unsubscribe: () => void;
  muted = false;
  /** Called for every sound with a caption (subtitles for the hard of hearing). */
  onCaption?: (c: Caption) => void;

  constructor() {
    this.unsubscribe = liveAudio.subscribe((s) => {
      this.settings = s;
      this.applyLevels();
    });
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        this.ctx = ctx;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 6;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.004;
        limiter.release.value = 0.2;
        limiter.connect(ctx.destination);
        const master = ctx.createGain();
        master.connect(limiter);
        const outside = ctx.createBiquadFilter();
        outside.type = 'lowpass';
        outside.frequency.value = 18000;
        outside.connect(master);
        const machinery = ctx.createGain();
        machinery.connect(master);
        const alerts = ctx.createGain();
        alerts.connect(master);
        const ambience = ctx.createGain();
        ambience.connect(outside);
        this.bus = { master, machinery, alerts, ambience, outside };
        this.applyLevels();
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
      this.bus = null;
    }
  }

  /** The tab or app went to the background (or came back). */
  setBackground(hidden: boolean): void {
    this.background = hidden;
    this.applyLevels();
  }

  private applyLevels(): void {
    const ctx = this.ctx;
    const b = this.bus;
    if (!ctx || !b) return;
    const s = this.settings;
    const now = ctx.currentTime;
    const silenced = this.muted || (this.background && s.muteInBackground);
    // 0.9 leaves headroom for the limiter.
    b.master.gain.setTargetAtTime(silenced ? 0 : sliderGain(s.master) * 0.9, now, 0.05);
    b.machinery.gain.setTargetAtTime(sliderGain(s.machinery), now, 0.05);
    b.alerts.gain.setTargetAtTime(sliderGain(s.alerts), now, 0.05);
    b.ambience.gain.setTargetAtTime(sliderGain(s.ambience), now, 0.05);
  }

  private ready(): AudioContext | null {
    return this.ctx && this.bus && !this.muted && this.ctx.state === 'running' ? this.ctx : null;
  }

  private caption(text: string, kind: CaptionKind): void {
    this.onCaption?.({ text, kind });
  }

  /** One shared buffer of white noise (filtered differently for every use). */
  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noise) return this.noise;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 3.1), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buf;
    return buf;
  }

  private noiseSource(ctx: AudioContext, loop = false): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    src.loop = loop;
    // Start at a random point so repeated bursts do not sound identical.
    if (!loop) src.playbackRate.value = 0.9 + Math.random() * 0.2;
    return src;
  }

  /** Short decaying burst of filtered noise. */
  private burst(ctx: AudioContext, out: AudioNode, at: number, opts: { type: BiquadFilterType; freq: number; q: number; peak: number; decay: number }): void {
    const src = this.noiseSource(ctx);
    const f = ctx.createBiquadFilter();
    f.type = opts.type;
    f.frequency.value = opts.freq;
    f.Q.value = opts.q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(opts.peak, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay);
    src.connect(f).connect(g).connect(out);
    src.start(at, Math.random() * 2);
    src.stop(at + opts.decay + 0.05);
  }

  /**
   * Metallic clunk: twistlocks seating, a container landing, or an impact.
   * `intensity` 0..1 scales weight and ring (a hard landing booms).
   */
  clunk(intensity = 0.4, caption?: string): void {
    if (caption) this.caption(caption, 'machinery');
    const ctx = this.ready();
    if (!ctx) return;
    const k = Math.min(Math.max(intensity, 0), 1);
    const out = this.bus!.machinery;
    const t = ctx.currentTime;
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(150 - 70 * k, t);
    thump.frequency.exponentialRampToValueAtTime(38, t + 0.25 + 0.2 * k);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.45 + 0.55 * k, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.3 + 0.3 * k);
    thump.connect(tg).connect(out);
    thump.start(t);
    thump.stop(t + 0.65);
    this.burst(ctx, out, t, { type: 'bandpass', freq: 2400 - 900 * k, q: 3, peak: 0.35 + 0.35 * k, decay: 0.1 + 0.08 * k });
    // A short contact transient gives twistlocks and container impacts a
    // harder edge than the low thump alone.
    this.burst(ctx, out, t, { type: 'highpass', freq: 4200, q: 0.6, peak: 0.08 + 0.12 * k, decay: 0.035 + 0.025 * k });
    // Steel boxes ring: two inharmonic partials, louder the harder the hit.
    if (k > 0.3) {
      for (const [f, a] of [
        [523, 0.05],
        [1380, 0.03],
      ]) {
        const o = ctx.createOscillator();
        o.frequency.value = f * (0.95 + Math.random() * 0.1);
        const g = ctx.createGain();
        g.gain.setValueAtTime(a * k, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9 * k);
        o.connect(g).connect(out);
        o.start(t);
        o.stop(t + 0.95);
      }
    }
  }

  /** Hydraulic whine while the twistlocks turn. */
  whir(seconds: number): void {
    this.caption('Twistlocks turning', 'machinery');
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.linearRampToValueAtTime(240, t + seconds);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 700;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.1);
    g.gain.setValueAtTime(0.08, t + Math.max(seconds - 0.1, 0.11));
    g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(seconds, 0.2));
    osc.connect(lp).connect(g).connect(this.bus!.machinery);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
  }

  /** Two-tone warning beep for refused operations. */
  beep(caption = 'Warning tone'): void {
    this.caption(caption, 'alert');
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    [0, 0.18].forEach((dt, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = i ? 660 : 880;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.12, t + dt);
      g.gain.setValueAtTime(0.0001, t + dt + 0.14);
      osc.connect(g).connect(this.bus!.alerts);
      osc.start(t + dt);
      osc.stop(t + dt + 0.15);
    });
  }

  /** Crane horn, held while the button is held. */
  setHorn(on: boolean): void {
    if (!on) {
      this.horn?.stop();
      this.horn = null;
      return;
    }
    if (this.horn) return;
    this.caption('Crane horn', 'alert');
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.05);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    lp.connect(g).connect(this.bus!.alerts);
    const oscs = [311, 392].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      return o;
    });
    this.horn = {
      stop: () => {
        const now = ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
        oscs.forEach((o) => o.stop(now + 0.1));
      },
    };
  }

  private buildDrive(ctx: AudioContext, out: AudioNode): DriveVoice {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    filter.Q.value = 1.5;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain).connect(out);
    const fundamental = ctx.createOscillator();
    fundamental.type = 'sawtooth';
    fundamental.connect(filter);
    const gear = ctx.createOscillator();
    gear.type = 'triangle';
    const gearGain = ctx.createGain();
    gearGain.gain.value = 0.5;
    gear.connect(gearGain).connect(filter);
    // Inverter switching whine bypasses the motor filter (it comes from the drive cabinet).
    const whine = ctx.createOscillator();
    whine.type = 'sine';
    const whineGain = ctx.createGain();
    whineGain.gain.value = 0;
    whine.connect(whineGain).connect(gain);
    for (const o of [fundamental, gear, whine]) o.start();
    return { fundamental, gear, whine, whineGain, filter, gain };
  }

  private setDrive(v: DriveVoice, now: number, level: number, base: number, strain: number, type: DriveAudio['driveType'], loudness: number): void {
    const l = Math.max(0, Math.min(1, level));
    const pitch = base * (0.35 + 0.65 * l) * (1 - 0.12 * strain);
    v.fundamental.frequency.setTargetAtTime(pitch, now, 0.12);
    v.gear.frequency.setTargetAtTime(pitch * (type === 'dc' ? 3.02 : 4.5), now, 0.12);
    v.filter.frequency.setTargetAtTime((type === 'dc' ? 380 : 650) + 500 * l, now, 0.15);
    v.gain.gain.setTargetAtTime(l > 0.01 ? loudness * (0.25 + 0.75 * l) * (1 + 0.6 * strain) : 0, now, 0.18);
    v.whine.frequency.setTargetAtTime(900 + 1500 * l, now, 0.12);
    v.whineGain.gain.setTargetAtTime(type === 'vfd' && l > 0.01 ? 0.06 + 0.1 * l : 0, now, 0.15);
  }

  /** Brake shoe released or set: a pneumatic clack and a short hiss. */
  private brake(ctx: AudioContext, released: boolean, weight: number): void {
    const t = ctx.currentTime;
    const out = this.bus!.machinery;
    this.burst(ctx, out, t, { type: 'bandpass', freq: released ? 1800 : 900, q: 2, peak: 0.12 * weight, decay: 0.06 });
    if (released) this.burst(ctx, out, t + 0.02, { type: 'highpass', freq: 3000, q: 0.5, peak: 0.035 * weight, decay: 0.35 });
  }

  /** Gantry travel warning bell (rings while the whole crane rolls along the quay). */
  private bell(ctx: AudioContext): void {
    const t = ctx.currentTime;
    for (const [f, a, d] of [
      [1180, 0.08, 0.5],
      [2950, 0.04, 0.3],
      [4100, 0.02, 0.15],
    ]) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(a, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(this.bus!.alerts);
      o.start(t);
      o.stop(t + d + 0.02);
    }
  }

  /** Wire ropes creaking in the sheaves as a heavy load swings. */
  private creak(ctx: AudioContext, k: number): void {
    const t = ctx.currentTime;
    const src = this.noiseSource(ctx);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 12;
    f.frequency.setValueAtTime(260 + Math.random() * 120, t);
    f.frequency.linearRampToValueAtTime(420 + Math.random() * 200, t + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25 * k, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    src.connect(f).connect(g).connect(this.bus!.machinery);
    src.start(t, Math.random() * 2);
    src.stop(t + 0.5);
  }

  /**
   * Crane drives, once per rendered frame: a voice each for trolley, gantry
   * and hoist whose pitch follows speed and whose growl deepens when the
   * hoist lifts a heavy box; brakes clack as they release and set; the
   * gantry bell rings while the crane travels; ropes creak under a swinging load.
   */
  setDrives(d: DriveAudio): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.bus!.machinery;
    if (!this.drives) {
      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0;
      const rf = ctx.createBiquadFilter();
      rf.type = 'lowpass';
      rf.frequency.value = 110;
      const rs = this.noiseSource(ctx, true);
      rs.connect(rf).connect(rumbleGain).connect(out);
      rs.start();
      const telescope = ctx.createGain();
      telescope.gain.value = 0;
      const to = ctx.createOscillator();
      to.type = 'sawtooth';
      to.frequency.value = 140;
      const tf = ctx.createBiquadFilter();
      tf.type = 'lowpass';
      tf.frequency.value = 600;
      to.connect(tf).connect(telescope).connect(out);
      to.start();
      this.drives = { trolley: this.buildDrive(ctx, out), gantry: this.buildDrive(ctx, out), hoist: this.buildDrive(ctx, out), rumble: rumbleGain, telescope };
    }
    const v = this.drives;
    const s = d.silent ? 0 : 1;
    const strain = d.hoistRaising ? Math.min(d.load, 1.2) : 0;
    this.setDrive(v.trolley, now, d.trolley * s, d.driveType === 'dc' ? 70 : 95, 0, d.driveType, 0.07);
    this.setDrive(v.gantry, now, d.gantry * s, d.driveType === 'dc' ? 45 : 60, 0, d.driveType, 0.06);
    this.setDrive(v.hoist, now, d.hoist * s, d.driveType === 'dc' ? 85 : 120, strain, d.driveType, 0.08);
    // Steel wheels on the rails: a low rumble while the gantry travels.
    v.rumble.gain.setTargetAtTime(0.18 * d.gantry * s, now, 0.2);
    v.telescope.gain.setTargetAtTime(d.telescoping && s ? 0.05 : 0, now, 0.08);

    if (!d.silent && this.lastBrakes) {
      for (const k of ['trolley', 'gantry', 'hoist'] as const) {
        if (d.brakes[k] !== this.lastBrakes[k]) this.brake(ctx, !d.brakes[k], k === 'hoist' ? 1 : 0.7);
      }
    }
    this.lastBrakes = { ...d.brakes };

    const gantryMoving = !d.silent && d.gantry > 0.02;
    if (gantryMoving && !this.gantryWasMoving) this.caption('Gantry travel alarm', 'alert');
    if (gantryMoving && now >= this.nextBell) {
      this.nextBell = now + 0.55;
      this.bell(ctx);
    }
    this.gantryWasMoving = gantryMoving;

    if (!d.silent && d.load > 0.05 && d.swingRate > 0.03 && now >= this.nextCreak) {
      const k = Math.min(1, d.swingRate / 0.15) * Math.min(1, 0.4 + d.load);
      this.nextCreak = now + 0.6 + Math.random() * (2.4 - 1.6 * k);
      if (Math.random() < 0.4 + 0.5 * k) this.creak(ctx, k);
    }
  }

  /** Compatibility: one level for all drives (the sandbox's old call). */
  setMotorLevel(level: number): void {
    this.setDrives({ trolley: level, gantry: 0, hoist: 0, hoistRaising: false, load: 0, brakes: { trolley: false, gantry: true, hoist: true }, swingRate: 0, telescoping: false, driveType: 'vfd', silent: false });
  }

  /**
   * Quay trucks: one diesel voice for the traffic, as loud as the nearest
   * engines (gain falls off with distance from the cab, rises with speed),
   * panned toward where that truck is from the listener (spec §22 positional audio).
   */
  setTrucks(trucks: Array<{ distance: number; speed: number; pan?: number }>, silent = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (!this.truckEngine) {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      const pan = ctx.createStereoPanner();
      lp.connect(gain).connect(pan).connect(this.bus!.ambience);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const osc2 = ctx.createOscillator();
      osc2.type = 'square';
      const g2 = ctx.createGain();
      g2.gain.value = 0.3;
      osc.connect(lp);
      osc2.connect(g2).connect(lp);
      osc.start();
      osc2.start();
      this.truckEngine = { osc, osc2, gain, pan };
    }
    let level = 0;
    let rev = 0;
    let pan = 0;
    for (const t of trucks) {
      const near = 1 / (1 + (t.distance / 25) ** 2);
      const load = 0.35 + Math.min(Math.abs(t.speed) / 6, 1);
      if (near * load > level) {
        level = near * load;
        rev = Math.min(Math.abs(t.speed) / 8, 1);
        pan = t.pan ?? 0;
      }
    }
    const e = this.truckEngine;
    e.osc.frequency.setTargetAtTime(32 + 38 * rev, now, 0.3);
    e.osc2.frequency.setTargetAtTime((32 + 38 * rev) * 1.5, now, 0.3);
    e.gain.gain.setTargetAtTime(silent ? 0 : 0.22 * level, now, 0.3);
    e.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), now, 0.3);
  }

  /**
   * A truck's air brakes as it stops under the crane or at the gate: a sharp
   * hiss, quieter with distance and panned toward the truck.
   */
  airBrake(distance: number, pan = 0): void {
    const near = 1 / (1 + (distance / 30) ** 2);
    if (near < 0.05) return;
    this.caption('Truck air brakes hiss', 'ambience');
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(this.bus!.ambience);
    // Release valve "pssh", then the brief chuff of the spring brake.
    this.burst(ctx, p, t, { type: 'highpass', freq: 2600, q: 0.7, peak: 0.35 * near, decay: 0.9 });
    this.burst(ctx, p, t + 0.05, { type: 'bandpass', freq: 5200, q: 1.2, peak: 0.18 * near, decay: 0.5 });
    this.burst(ctx, p, t + 0.95, { type: 'bandpass', freq: 900, q: 1.5, peak: 0.12 * near, decay: 0.25 });
  }

  /** One blast of a truck's air horn: faint from the cab, louder the closer the truck is. */
  truckHonk(distance: number, pan = 0): void {
    const near = 1 / (1 + (distance / 45) ** 2);
    this.caption('Truck horn', 'ambience');
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    const peak = Math.max(0.015, 0.22 * near);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.04);
    g.gain.setValueAtTime(peak, t + 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    lp.connect(g).connect(p).connect(this.bus!.ambience);
    for (const f of [196, 247]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      o.stop(t + 0.55);
    }
  }

  /**
   * Two-tone walkie-talkie call: a relay click, band-limited noise and two
   * short square-wave tones. The narrow filter keeps it distinct from the
   * crane horn and warning beeps.
   */
  radioSquelch(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - this.lastSquelch < 0.65) return;
    this.lastSquelch = t;
    this.caption('Radio · two-tone walkie call', 'alert');
    const out = this.bus!.alerts;
    // Relay click and the short noise tail of a handheld keying up.
    this.burst(ctx, out, t, { type: 'highpass', freq: 2400, q: 0.7, peak: 0.12, decay: 0.045 });
    this.burst(ctx, out, t + 0.025, { type: 'bandpass', freq: 1450, q: 1.4, peak: 0.07, decay: 0.16 });
    const radioFilter = ctx.createBiquadFilter();
    radioFilter.type = 'bandpass';
    radioFilter.frequency.value = 1450;
    radioFilter.Q.value = 0.75;
    radioFilter.connect(out);
    [0, 0.115].forEach((offset, index) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(index ? 1046.5 : 1568, t + offset);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + offset);
      g.gain.exponentialRampToValueAtTime(0.055, t + offset + 0.012);
      g.gain.setValueAtTime(0.055, t + offset + 0.072);
      g.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.095);
      osc.connect(g).connect(radioFilter);
      osc.start(t + offset);
      osc.stop(t + offset + 0.11);
    });
  }

  /**
   * Environmental audio (spec §22): wind that rises and whistles with the
   * gusts, rain (drumming on the cab roof from inside), water lapping at the
   * quay, the port's low industrial hum, and now and then distant clanks and
   * a ship's horn.
   */
  setAmbience(a: AmbienceAudio): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.ambienceAt < 0.1) return;
    this.ambienceAt = now;
    const amb = (this.ambience ??= this.buildAmbience(ctx));
    // The cab's glass takes the top off the outside world.
    this.bus!.outside.frequency.setTargetAtTime(a.inCab ? 2600 : 18000, now, 0.2);
    const w = Math.min(a.wind / 22, 1.2);
    amb.windGain.gain.setTargetAtTime(0.02 + 0.22 * w * w, now, 0.3);
    amb.windFilter.frequency.setTargetAtTime(220 + 900 * w, now, 0.3);
    amb.whistleGain.gain.setTargetAtTime(Math.max(0, w - 0.45) * 0.05, now, 0.4);
    amb.whistle.frequency.setTargetAtTime(700 + 500 * w, now, 0.5);
    amb.rainGain.gain.setTargetAtTime(a.rain * (a.inCab ? 0.2 : 0.14), now, 0.4);
    amb.rainFilter.frequency.setTargetAtTime(a.inCab ? 1400 : 3800, now, 0.2);
    amb.humGain.gain.setTargetAtTime(0.025 * (1 - 0.3 * a.night), now, 1);
    amb.waterGain.gain.setTargetAtTime((0.03 + 0.05 * Math.min(w, 1)) * (0.6 + 0.4 * Math.sin(now * 0.7) ** 2), now, 0.6);
    if (now > this.nextDistant) {
      this.nextDistant = now + 6 + Math.random() * 14;
      if (Math.random() < 0.12) this.distantHorn(ctx);
      else this.distantClank(ctx);
    }
  }

  private buildAmbience(ctx: AudioContext): Ambience {
    const out = this.bus!.ambience;
    const loop = () => {
      const src = this.noiseSource(ctx, true);
      src.start(0, Math.random() * 3);
      return src;
    };
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.Q.value = 0.8;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    loop().connect(windFilter).connect(windGain).connect(out);
    const whistle = ctx.createOscillator();
    whistle.type = 'sine';
    const whistleGain = ctx.createGain();
    whistleGain.gain.value = 0;
    whistle.connect(whistleGain).connect(out);
    whistle.start();
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.Q.value = 0.6;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    loop().connect(rainFilter).connect(rainGain).connect(out);
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'lowpass';
    waterFilter.frequency.value = 500;
    const waterGain = ctx.createGain();
    waterGain.gain.value = 0;
    loop().connect(waterFilter).connect(waterGain).connect(out);
    const humGain = ctx.createGain();
    humGain.gain.value = 0;
    for (const f of [50, 100, 150]) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = f === 50 ? 1 : 0.35;
      o.connect(g).connect(humGain);
      o.start();
    }
    humGain.connect(out);
    return { windGain, windFilter, whistle, whistleGain, rainGain, rainFilter, humGain, waterGain };
  }

  private distantClank(ctx: AudioContext): void {
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(110 + Math.random() * 80, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.4);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05 + Math.random() * 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    o.connect(lp).connect(g).connect(this.bus!.ambience);
    o.start(t);
    o.stop(t + 0.65);
  }

  /** A ship's horn somewhere across the harbour. */
  private distantHorn(ctx: AudioContext): void {
    this.caption("Ship's horn, distant", 'ambience');
    const t = ctx.currentTime;
    const len = 1.6 + Math.random() * 1.4;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.07, t + 0.3);
    g.gain.setValueAtTime(0.07, t + len - 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    lp.connect(g).connect(this.bus!.ambience);
    for (const f of [92, 138.5]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start(t);
      o.stop(t + len + 0.05);
    }
  }

  /** Thunder: arrives distance / 343 s after the flash, deeper and softer the further away. */
  thunder(distance: number): void {
    const delay = distance / 343;
    const label = distance < 1500 ? 'Thunder, close' : 'Thunder, distant';
    if (this.onCaption) setTimeout(() => this.caption(label, 'ambience'), delay * 1000);
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const len = 2.5 + distance / 2000;
    const src = this.noiseSource(ctx, true);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.max(90, 700 - distance / 12);
    const g = ctx.createGain();
    const peak = Math.min(0.9, 900 / distance);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (distance < 1500 ? 0.05 : 0.4));
    g.gain.exponentialRampToValueAtTime(peak * 0.4, t + len * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(lp).connect(g).connect(this.bus!.ambience);
    src.start(t, Math.random() * 2);
    src.stop(t + len + 0.1);
  }

  dispose(): void {
    this.unsubscribe();
    this.setHorn(false);
    this.onCaption = undefined;
    void this.ctx?.close();
    this.ctx = null;
    this.bus = null;
  }
}
