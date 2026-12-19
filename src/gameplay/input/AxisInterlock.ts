import { clamp } from '../../engine/math/scalar';

export type MovementAxis = 'trolley' | 'gantry';

export interface InterlockedAxes {
  trolleyVertical: number;
  trolleyHorizontal: number;
  axis: MovementAxis | null;
}

/**
 * Mechanical-style interlock for the two horizontal crane controls. The first
 * deliberate dominant axis captures the stick; the other axis is inhibited
 * until both directions return to neutral. Low analogue input is still
 * dominant-axis-only, so fine positioning cannot move trolley and gantry at
 * the same time.
 */
export class AxisInterlock {
  private captured: MovementAxis | null = null;

  constructor(
    readonly engageThreshold = 0.16,
    readonly releaseThreshold = 0.055,
  ) {}

  get axis(): MovementAxis | null {
    return this.captured;
  }

  reset(): void {
    this.captured = null;
  }

  apply(trolleyVertical: number, trolleyHorizontal: number): InterlockedAxes {
    const vertical = clamp(Number.isFinite(trolleyVertical) ? trolleyVertical : 0, -1, 1);
    const horizontal = clamp(Number.isFinite(trolleyHorizontal) ? trolleyHorizontal : 0, -1, 1);
    const verticalActive = Math.abs(vertical) > this.releaseThreshold;
    const horizontalActive = Math.abs(horizontal) > this.releaseThreshold;

    if (this.captured === 'trolley') {
      // Do not hand control to gantry while the other direction is still
      // held. Both sticks must be neutral before a new axis can capture.
      if (!verticalActive && !horizontalActive) this.captured = null;
      else return { trolleyVertical: verticalActive ? vertical : 0, trolleyHorizontal: 0, axis: 'trolley' };
    } else if (this.captured === 'gantry') {
      if (!verticalActive && !horizontalActive) this.captured = null;
      else return { trolleyVertical: 0, trolleyHorizontal: horizontalActive ? horizontal : 0, axis: 'gantry' };
    }

    if (!verticalActive && !horizontalActive) return { trolleyVertical: 0, trolleyHorizontal: 0, axis: null };

    // Trolley wins an exact tie. Below the engagement threshold we still
    // suppress the weaker axis, but leave the capture indicator neutral so
    // subtle analogue positioning remains possible.
    const axis: MovementAxis = Math.abs(vertical) >= Math.abs(horizontal) ? 'trolley' : 'gantry';
    const value = axis === 'trolley' ? vertical : horizontal;
    if (Math.abs(value) >= this.engageThreshold) this.captured = axis;
    return axis === 'trolley'
      ? { trolleyVertical: value, trolleyHorizontal: 0, axis: this.captured }
      : { trolleyVertical: 0, trolleyHorizontal: value, axis: this.captured };
  }
}
