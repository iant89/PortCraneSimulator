import { FixedStepLoop, type AdvanceResult, type FixedStepLoopOptions } from './FixedStepLoop';

/** A simulation that can be advanced by a fixed step and snapshotted for rendering. */
export interface SteppableSimulation<TSnapshot> {
  step(dt: number): void;
  snapshot(): TSnapshot;
}

export type Interpolator<TSnapshot> = (previous: TSnapshot, current: TSnapshot, alpha: number) => TSnapshot;

export interface FrameResult<TSnapshot> extends AdvanceResult {
  /** Render state interpolated between the last two physics states. Never fed back into physics. */
  renderState: TSnapshot;
}

/**
 * Couples a FixedStepLoop with previous/current state snapshots so the
 * renderer can interpolate (spec §16.1, §21). Rendering reads snapshots only;
 * it can never write simulation state.
 */
export class SimulationRunner<TSnapshot> {
  readonly loop: FixedStepLoop;
  private previous: TSnapshot;
  private current: TSnapshot;

  constructor(
    private readonly simulation: SteppableSimulation<TSnapshot>,
    private readonly interpolate: Interpolator<TSnapshot>,
    options?: FixedStepLoopOptions,
  ) {
    this.previous = simulation.snapshot();
    this.current = this.previous;
    this.loop = new FixedStepLoop((dt) => {
      this.previous = this.current;
      this.simulation.step(dt);
      this.current = this.simulation.snapshot();
    }, options);
  }

  frame(frameDeltaSeconds: number): FrameResult<TSnapshot> {
    const result = this.loop.advance(frameDeltaSeconds);
    return { ...result, renderState: this.interpolate(this.previous, this.current, result.alpha) };
  }

  /** Re-sync snapshots after the simulation was reset or reconfigured outside a step. */
  resync(): void {
    this.previous = this.simulation.snapshot();
    this.current = this.previous;
    this.loop.reset();
  }

  pause(): void {
    this.loop.pause();
  }

  resume(): void {
    this.loop.resume();
  }
}
