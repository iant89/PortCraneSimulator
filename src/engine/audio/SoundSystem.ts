/**
 * Small synthesised sound set (spec §6 mechanical sounds, §5.5 horn) built
 * on Web Audio, so no audio assets are needed yet. Browsers (iOS Safari in
 * particular) only allow audio after a user gesture, so `unlock()` is called
 * from the first pointer or key press. Every call is a no-op when audio is
 * unavailable.
 */
interface Ambience {
  windGain: GainNode;
  windFilter: BiquadFilterNode;
  whistle: OscillatorNode;
  whistleGain: GainNode;
  rainGain: GainNode;
  rainFilter: BiquadFilterNode;
  humGain: GainNode;
}

export class SoundSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private horn: { stop: () => void } | null = null;
  private motor: { osc: OscillatorNode; gain: GainNode } | null = null;
  private ambience: Ambience | null = null;
  private ambienceAt = 0;
  private nextDistant = 0;
  muted = false;

  unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.ctx = new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.5;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  private ready(): AudioContext | null {
    return this.ctx && this.master && !this.muted && this.ctx.state === 'running' ? this.ctx : null;
  }

  private noiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** Metallic clunk of the twistlocks seating or turning. */
  clunk(heavy = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(heavy ? 90 : 140, t);
    thump.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(heavy ? 0.9 : 0.6, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    thump.connect(tg).connect(this.master!);
    thump.start(t);
    thump.stop(t + 0.32);

    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer(ctx, 0.15);
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 2400;
    band.Q.value = 3;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.5, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    noise.connect(band).connect(ng).connect(this.master!);
    noise.start(t);
  }

  /** Hydraulic whine while the twistlocks turn. */
  whir(seconds: number): void {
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
    g.gain.setValueAtTime(0.08, t + seconds - 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(lp).connect(g).connect(this.master!);
    osc.start(t);
    osc.stop(t + seconds + 0.05);
  }

  /** Two-tone warning beep for refused operations. */
  beep(): void {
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
      osc.connect(g).connect(this.master!);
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
    const ctx = this.ready();
    if (!ctx || this.horn) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.05);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    lp.connect(g).connect(this.master!);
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

  /** Continuous drive hum that follows motor activity (0..1). */
  setMotorLevel(level: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    if (!this.motor) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 400;
      osc.connect(lp).connect(gain).connect(this.master!);
      osc.start();
      this.motor = { osc, gain };
    }
    const l = Math.max(0, Math.min(1, level));
    const now = ctx.currentTime;
    this.motor.osc.frequency.setTargetAtTime(55 + l * 70, now, 0.1);
    this.motor.gain.gain.setTargetAtTime(l * 0.07, now, 0.15);
  }

  /**
   * Environmental audio (spec §22): wind that rises and whistles with the
   * gusts, rain (drumming on the cab roof from inside), the port's low
   * industrial hum, and now and then distant clanks and a ship's horn.
   */
  setAmbience(a: { wind: number; rain: number; inCab: boolean; night: number }): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.ambienceAt < 0.1) return;
    this.ambienceAt = now;
    const amb = (this.ambience ??= this.buildAmbience(ctx));
    const w = Math.min(a.wind / 22, 1.2);
    amb.windGain.gain.setTargetAtTime(0.02 + 0.22 * w * w, now, 0.3);
    amb.windFilter.frequency.setTargetAtTime(220 + 900 * w, now, 0.3);
    amb.whistleGain.gain.setTargetAtTime(Math.max(0, w - 0.45) * 0.05, now, 0.4);
    amb.whistle.frequency.setTargetAtTime(700 + 500 * w, now, 0.5);
    amb.rainGain.gain.setTargetAtTime(a.rain * (a.inCab ? 0.2 : 0.14), now, 0.4);
    amb.rainFilter.frequency.setTargetAtTime(a.inCab ? 1400 : 3800, now, 0.2);
    amb.humGain.gain.setTargetAtTime(0.025 * (1 - 0.3 * a.night), now, 1);
    if (now > this.nextDistant) {
      this.nextDistant = now + 6 + Math.random() * 14;
      if (Math.random() < 0.12) this.distantHorn(ctx);
      else this.distantClank(ctx);
    }
  }

  private buildAmbience(ctx: AudioContext): Ambience {
    const loop = (seconds: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer(ctx, seconds);
      src.loop = true;
      src.start();
      return src;
    };
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.Q.value = 0.8;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    loop(3.1).connect(windFilter).connect(windGain).connect(this.master!);
    const whistle = ctx.createOscillator();
    whistle.type = 'sine';
    const whistleGain = ctx.createGain();
    whistleGain.gain.value = 0;
    whistle.connect(whistleGain).connect(this.master!);
    whistle.start();
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.Q.value = 0.6;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    loop(2.3).connect(rainFilter).connect(rainGain).connect(this.master!);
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
    humGain.connect(this.master!);
    return { windGain, windFilter, whistle, whistleGain, rainGain, rainFilter, humGain };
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
    o.connect(lp).connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + 0.65);
  }

  /** A ship's horn somewhere across the harbour. */
  private distantHorn(ctx: AudioContext): void {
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
    lp.connect(g).connect(this.master!);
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
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime + distance / 343;
    const len = 2.5 + distance / 2000;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx, len);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.max(90, 700 - distance / 12);
    const g = ctx.createGain();
    const peak = Math.min(0.9, 900 / distance);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (distance < 1500 ? 0.05 : 0.4));
    g.gain.exponentialRampToValueAtTime(peak * 0.4, t + len * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(lp).connect(g).connect(this.master!);
    src.start(t);
  }

  dispose(): void {
    this.setHorn(false);
    void this.ctx?.close();
    this.ctx = null;
  }
}
