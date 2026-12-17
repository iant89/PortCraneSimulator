import { SeededRandom } from '../../engine/math/random';
import { DEG } from '../../engine/math/scalar';
import type { Vec3 } from '../../engine/math/vec3';

export interface WindSettings {
  /** Mean wind speed at the 10 m reference height, m/s. */
  meanSpeed: number;
  /**
   * Direction the wind blows FROM, degrees in the horizontal plane.
   * 0° = from the sea (+x, blowing toward the land), 90° = from +z along the quay.
   */
  directionDeg: number;
  /** Turbulence intensity: gust standard deviation as a fraction of mean speed (0..0.5). */
  turbulence: number;
  /** Characteristic gust duration, s. */
  gustTimeScale: number;
  /** Seed for the deterministic gust generator. */
  seed: number;
}

export interface WindState {
  /** Current speed at 10 m reference height including gusts, m/s. */
  speed: number;
  /** Current direction (from), degrees. */
  directionDeg: number;
  /** Gust factor relative to the mean, dimensionless. */
  gust: number;
}

export const DEFAULT_WIND: WindSettings = {
  meanSpeed: 0,
  directionDeg: 0,
  turbulence: 0.2,
  gustTimeScale: 4,
  seed: 1234,
};

/** Wind shear exponent for open terrain (power law). */
const SHEAR_EXPONENT = 0.14;

/**
 * Wind field (spec §15.1): variable speed and direction with random gusts.
 *
 * Gusts are Ornstein-Uhlenbeck processes driven by a seeded generator that
 * advances exactly once per fixed physics step, so a gust sequence is
 * identical at any render frame rate.
 */
export class WindSystem {
  state: WindState;
  private rng: SeededRandom;
  private gustState = 0;
  private directionState = 0;

  constructor(public settings: WindSettings = { ...DEFAULT_WIND }) {
    this.rng = new SeededRandom(settings.seed);
    this.state = { speed: settings.meanSpeed, directionDeg: settings.directionDeg, gust: 0 };
  }

  configure(settings: Partial<WindSettings>): void {
    const reseed = settings.seed !== undefined && settings.seed !== this.settings.seed;
    this.settings = { ...this.settings, ...settings };
    if (reseed) this.rng = new SeededRandom(this.settings.seed);
  }

  step(dt: number): void {
    const { meanSpeed, directionDeg, turbulence, gustTimeScale } = this.settings;
    const tau = Math.max(gustTimeScale, 0.1);
    const diffusion = Math.sqrt((2 * dt) / tau);
    this.gustState += (-this.gustState / tau) * dt + diffusion * this.rng.gaussian();
    const dirTau = tau * 3;
    this.directionState += (-this.directionState / dirTau) * dt + Math.sqrt((2 * dt) / dirTau) * this.rng.gaussian();

    const gust = turbulence * this.gustState;
    this.state = {
      speed: Math.max(0, meanSpeed * (1 + gust)),
      directionDeg: directionDeg + this.directionState * turbulence * 25,
      gust,
    };
  }

  /** Air velocity vector (m/s) at a height above ground. */
  velocityAt(height: number): Vec3 {
    const speed = this.state.speed * Math.pow(Math.max(height, 1) / 10, SHEAR_EXPONENT);
    const a = this.state.directionDeg * DEG;
    // Blowing FROM direction a means moving TOWARD a + 180°.
    return { x: -Math.cos(a) * speed, y: 0, z: -Math.sin(a) * speed };
  }
}
