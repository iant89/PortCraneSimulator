import { approach, clamp } from '../../engine/math/scalar';

/** Normalised crane command shared by every input device (spec §20). */
export interface CraneInput {
  /** Lateral (gantry) positioning: −1 left … +1 right. */
  trolleyHorizontal: number;
  /** Trolley travel: +1 forward toward the ship … −1 back toward the dock. */
  trolleyVertical: number;
  /** Hoist: +1 raise … −1 lower. */
  hoist: number;
  /** Horizontal axis captured by the trolley/gantry interlock (input devices only). */
  motionLock?: 'trolley' | 'gantry' | null;
  emergencyStop: boolean;
  spreaderLock: boolean;
  spreaderUnlock: boolean;
}

export const NEUTRAL_INPUT: Readonly<CraneInput> = Object.freeze({
  trolleyHorizontal: 0,
  trolleyVertical: 0,
  hoist: 0,
  motionLock: null,
  emergencyStop: false,
  spreaderLock: false,
  spreaderUnlock: false,
});

export const sanitizeInput = (input: CraneInput): CraneInput => ({
  trolleyHorizontal: clamp(Number.isFinite(input.trolleyHorizontal) ? input.trolleyHorizontal : 0, -1, 1),
  trolleyVertical: clamp(Number.isFinite(input.trolleyVertical) ? input.trolleyVertical : 0, -1, 1),
  hoist: clamp(Number.isFinite(input.hoist) ? input.hoist : 0, -1, 1),
  motionLock: input.motionLock === 'trolley' || input.motionLock === 'gantry' ? input.motionLock : null,
  emergencyStop: !!input.emergencyStop,
  spreaderLock: !!input.spreaderLock,
  spreaderUnlock: !!input.spreaderUnlock,
});

/**
 * Applies a slew-rate limit to the analogue axes at the physics rate, so a
 * keyboard tap does not produce an infinitely sharp command step. A full
 * deflection takes 1 / slewRate seconds; neutral is reached just as fast,
 * so releasing a control never leaves a lingering command.
 */
export class CommandFilter {
  private value: CraneInput = { ...NEUTRAL_INPUT };

  constructor(public slewRate = 6) {}

  reset(): void {
    this.value = { ...NEUTRAL_INPUT };
  }

  apply(raw: CraneInput, dt: number): CraneInput {
    const input = sanitizeInput(raw);
    const max = this.slewRate * dt;
    this.value = {
      trolleyHorizontal: approach(this.value.trolleyHorizontal, input.trolleyHorizontal, max),
      trolleyVertical: approach(this.value.trolleyVertical, input.trolleyVertical, max),
      hoist: approach(this.value.hoist, input.hoist, max),
      motionLock: input.motionLock ?? null,
      emergencyStop: input.emergencyStop,
      spreaderLock: input.spreaderLock,
      spreaderUnlock: input.spreaderUnlock,
    };
    return { ...this.value };
  }
}
