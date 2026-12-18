/**
 * Adaptive render resolution (spec §16, §32.5 performance mode). Watches the
 * presented frame time and trades pixels for frame rate: when frames run
 * slower than the target it steps the resolution scale down, and when there
 * has been headroom for a while it steps back up toward the user's chosen
 * scale. Only the number of pixels changes, never the simulation, which runs
 * on its own fixed 120 Hz clock either way.
 *
 * Pure logic (no DOM) so it can be tested with synthetic frame times.
 */
export interface DynamicResolutionOptions {
  /** Frame rate to hold, fps. */
  targetFps: number;
  /** Lowest scale it may drop to (fraction of the user's render scale). */
  minScale: number;
  /** Seconds of evidence before stepping down / up. */
  downAfter: number;
  upAfter: number;
  step: number;
}

const DEFAULTS: DynamicResolutionOptions = { targetFps: 50, minScale: 0.6, downAfter: 1.2, upAfter: 4, step: 0.1 };

export class DynamicResolution {
  private readonly o: DynamicResolutionOptions;
  /** Current multiplier on the user's render scale, minScale..1. */
  scale = 1;
  private avgMs: number;
  private slowFor = 0;
  private fastFor = 0;
  /** Seconds to ignore after a change (the GPU takes a few frames to settle). */
  private settle = 0;

  constructor(options: Partial<DynamicResolutionOptions> = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.avgMs = 1000 / this.o.targetFps;
  }

  setTarget(fps: number): void {
    this.o.targetFps = fps;
  }

  reset(): void {
    this.scale = 1;
    this.slowFor = 0;
    this.fastFor = 0;
    this.settle = 0;
    this.avgMs = 1000 / this.o.targetFps;
  }

  /**
   * Feed one presented frame's duration. Returns true when the scale changed.
   * Frames longer than a second (tab switches, stalls) are ignored.
   */
  frame(deltaMs: number): boolean {
    if (!(deltaMs > 0) || deltaMs > 1000) return false;
    const dt = deltaMs / 1000;
    this.avgMs += (deltaMs - this.avgMs) * 0.1;
    if (this.settle > 0) {
      this.settle -= dt;
      return false;
    }
    const budget = 1000 / this.o.targetFps;
    if (this.avgMs > budget * 1.12) {
      this.slowFor += dt;
      this.fastFor = 0;
    } else if (this.avgMs < budget * 0.8) {
      this.fastFor += dt;
      this.slowFor = 0;
    } else {
      this.slowFor = Math.max(0, this.slowFor - dt);
      this.fastFor = Math.max(0, this.fastFor - dt);
    }
    if (this.slowFor >= this.o.downAfter && this.scale > this.o.minScale + 1e-6) {
      this.scale = Math.max(this.o.minScale, Math.round((this.scale - this.o.step) * 100) / 100);
      return this.changed();
    }
    if (this.fastFor >= this.o.upAfter && this.scale < 1 - 1e-6) {
      this.scale = Math.min(1, Math.round((this.scale + this.o.step / 2) * 100) / 100);
      return this.changed();
    }
    return false;
  }

  private changed(): boolean {
    this.slowFor = 0;
    this.fastFor = 0;
    this.settle = 0.6;
    return true;
  }
}
