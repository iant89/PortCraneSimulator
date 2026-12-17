import { FIXED_DELTA_TIME, MAX_FRAME_DELTA, MAX_STEPS_PER_FRAME } from './constants';

export interface FixedStepLoopOptions {
  fixedDeltaTime?: number;
  maxFrameDelta?: number;
  maxStepsPerFrame?: number;
}

export interface AdvanceResult {
  /** Physics steps executed for this frame. */
  steps: number;
  /** Interpolation factor between the previous and current physics state, in [0, 1). */
  alpha: number;
  /** True if the incoming frame delta was clamped. */
  clamped: boolean;
  /** Simulation time (s) discarded to prevent spiral-of-death catch-up. */
  droppedTime: number;
}

/**
 * Accumulator-based fixed-timestep loop (spec §16.1, §16.2).
 *
 * The loop never hands a variable delta to physics: `step` is always called
 * with exactly `fixedDeltaTime`. Large frame deltas are clamped, the number
 * of steps per frame is bounded, and any backlog beyond that bound is
 * discarded rather than accumulated.
 */
export class FixedStepLoop {
  readonly fixedDeltaTime: number;
  readonly maxFrameDelta: number;
  readonly maxStepsPerFrame: number;

  private accumulator = 0;
  private paused = false;
  private totalSteps = 0;
  private totalDroppedTime = 0;

  /** Tolerance so that e.g. 1/30 s reliably yields exactly 4 steps of 1/120 s. */
  private static readonly EPSILON = 1e-9;

  constructor(
    private readonly step: (dt: number) => void,
    options: FixedStepLoopOptions = {},
  ) {
    this.fixedDeltaTime = options.fixedDeltaTime ?? FIXED_DELTA_TIME;
    this.maxFrameDelta = options.maxFrameDelta ?? MAX_FRAME_DELTA;
    this.maxStepsPerFrame = options.maxStepsPerFrame ?? MAX_STEPS_PER_FRAME;
  }

  advance(frameDeltaSeconds: number): AdvanceResult {
    if (this.paused || !(frameDeltaSeconds > 0)) {
      return { steps: 0, alpha: this.alpha, clamped: false, droppedTime: 0 };
    }

    const clamped = frameDeltaSeconds > this.maxFrameDelta;
    this.accumulator += clamped ? this.maxFrameDelta : frameDeltaSeconds;

    let steps = 0;
    while (this.accumulator + FixedStepLoop.EPSILON >= this.fixedDeltaTime && steps < this.maxStepsPerFrame) {
      this.step(this.fixedDeltaTime);
      this.accumulator -= this.fixedDeltaTime;
      steps++;
    }
    if (this.accumulator < 0) this.accumulator = 0;

    // Spiral-of-death protection: discard any whole steps still owed.
    let droppedTime = 0;
    if (this.accumulator >= this.fixedDeltaTime) {
      const remainder = this.accumulator % this.fixedDeltaTime;
      droppedTime = this.accumulator - remainder;
      this.accumulator = remainder;
      this.totalDroppedTime += droppedTime;
    }

    this.totalSteps += steps;
    return { steps, alpha: this.alpha, clamped, droppedTime };
  }

  get alpha(): number {
    return Math.min(this.accumulator / this.fixedDeltaTime, 1);
  }

  get accumulatedTime(): number {
    return this.accumulator;
  }

  get stepCount(): number {
    return this.totalSteps;
  }

  get droppedTime(): number {
    return this.totalDroppedTime;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Pause safely; no time accrues while paused (spec §16.2: tab suspension). */
  pause(): void {
    this.paused = true;
  }

  /** Resume from the last valid state without catching up on paused time. */
  resume(): void {
    this.paused = false;
  }

  reset(): void {
    this.accumulator = 0;
    this.totalSteps = 0;
    this.totalDroppedTime = 0;
  }
}
