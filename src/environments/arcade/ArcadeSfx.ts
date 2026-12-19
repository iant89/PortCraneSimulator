import { liveAudio, sliderGain } from '../../engine/audio/audioSettings';

/**
 * Arcade sound effects: short synthesised blips (no assets). Pitch climbs
 * with the multiplier so a hot streak sounds like one.
 */
export class ArcadeSfx {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private unsubscribe: (() => void) | null = null;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.out = this.ctx.createGain();
    this.out.connect(this.ctx.destination);
    this.unsubscribe = liveAudio.subscribe((a) => {
      if (this.out) this.out.gain.value = 0.5 * sliderGain(a.master) * sliderGain(a.alerts);
    });
  }

  private tone(freq: number, at: number, dur: number, type: OscillatorType = 'square', gain = 0.18, slideTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.out) return;
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Twistlocks bite. */
  grab(hot: boolean): void {
    this.tone(140, 0, 0.12, 'triangle', 0.35, 60);
    this.tone(hot ? 1320 : 880, 0.03, 0.08, 'square', 0.08);
  }

  /** Box on the chassis: a ding that rises with the multiplier. */
  drop(multiplier: number, perfect: boolean): void {
    const base = 520 * Math.pow(2, Math.min(multiplier, 10) / 8);
    this.tone(base, 0, 0.16, 'square', 0.14);
    this.tone(base * 1.5, 0.07, 0.22, 'square', 0.12);
    if (perfect) this.tone(base * 2, 0.15, 0.3, 'sine', 0.16);
  }

  levelUp(level: number): void {
    const root = 440 * Math.pow(2, level / 6);
    [1, 1.25, 1.5, 2].forEach((k, i) => this.tone(root * k, i * 0.06, 0.12, 'square', 0.1));
  }

  levelDown(): void {
    this.tone(330, 0, 0.35, 'sawtooth', 0.09, 140);
  }

  hot(): void {
    this.tone(1046, 0, 0.08, 'sine', 0.12);
    this.tone(1568, 0.09, 0.12, 'sine', 0.12);
  }

  /** Row cleared: a fanfare. */
  rowCleared(): void {
    const notes = [523, 659, 784, 1046, 784, 1046, 1318];
    notes.forEach((f, i) => this.tone(f, i * 0.08, i === notes.length - 1 ? 0.5 : 0.12, 'square', 0.12));
    this.tone(130, 0, 0.6, 'triangle', 0.3, 65);
  }

  tick(): void {
    this.tone(1200, 0, 0.04, 'square', 0.06);
  }

  bump(): void {
    this.tone(90, 0, 0.15, 'triangle', 0.3, 50);
  }

  gameOver(): void {
    [523, 440, 349, 262].forEach((f, i) => this.tone(f, i * 0.16, 0.22, 'square', 0.12));
  }

  go(): void {
    this.tone(660, 0, 0.1, 'square', 0.12);
    this.tone(990, 0.1, 0.18, 'square', 0.12);
  }

  dispose(): void {
    this.unsubscribe?.();
    void this.ctx?.close();
    this.ctx = null;
  }
}
