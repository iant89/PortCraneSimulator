/**
 * Small synthesised sound set (spec §6 mechanical sounds, §5.5 horn) built
 * on Web Audio, so no audio assets are needed yet. Browsers (iOS Safari in
 * particular) only allow audio after a user gesture, so `unlock()` is called
 * from the first pointer or key press. Every call is a no-op when audio is
 * unavailable.
 */
export class SoundSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private horn: { stop: () => void } | null = null;
  private motor: { osc: OscillatorNode; gain: GainNode } | null = null;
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

  dispose(): void {
    this.setHorn(false);
    void this.ctx?.close();
    this.ctx = null;
  }
}
