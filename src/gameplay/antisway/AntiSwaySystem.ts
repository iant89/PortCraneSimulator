import data from '../data/anti-sway-levels.json';
import { clamp, lagFactor } from '../../engine/math/scalar';
import { GRAVITY } from '../../engine/simulation/constants';
import type { AntiSwayLevel } from '../crane/CraneConfig';

export type EquilibriumEstimate = 'none' | 'lowpass' | 'wind-model';
export type InputShaperType = 'none' | 'ZV' | 'ZVD';

/** Controller capability for one anti-sway level (spec §18.3). */
export interface AntiSwayLevelParams {
  level: AntiSwayLevel;
  name: string;
  enabled: boolean;
  /** Closed-loop damping ratio the feedback aims to add to the pendulum. */
  targetDampingRatio: number;
  /** Swing sensor (camera / encoder) lag, s. */
  sensorLag: number;
  /** Swing angles smaller than this are ignored, rad. */
  deadband: number;
  /** Largest speed correction, as a fraction of the axis max speed. */
  authority: number;
  /** How the controller estimates the swing angle it should settle at (wind makes it non-zero). */
  equilibriumEstimate: EquilibriumEstimate;
  /** Predictive shaping of the operator's command so it does not excite swing. */
  inputShaper: InputShaperType;
  /** Whether lateral (gantry) sway is also controlled. */
  gantryAxis: boolean;
  /** Hold the load's position when the operator releases the joystick. */
  positionHold: boolean;
  /** Gain of the position-hold loop, 1/s. */
  positionGain: number;
}

export const ANTI_SWAY_LEVELS: readonly AntiSwayLevelParams[] = data.levels as AntiSwayLevelParams[];

export const getAntiSwayLevel = (level: AntiSwayLevel): AntiSwayLevelParams => {
  const p = ANTI_SWAY_LEVELS.find((l) => l.level === level);
  if (!p) throw new Error(`Unknown anti-sway level ${level}`);
  return p;
};

/** Inputs for one axis of the controller (spec §18.1). */
export interface AxisInputs {
  /** Operator's speed request on this axis, m/s. */
  operatorVelocity: number;
  /** True swing angle on this axis, rad (the controller sees it through its sensor). */
  swingAngle: number;
  /** Position of the carriage on this axis, m. */
  carriagePosition: number;
  /** Aerodynamic force on the load along this axis estimated from the anemometer, N. */
  windForceEstimate: number;
  maxSpeed: number;
}

export interface AxisOutput {
  /** Final speed reference sent to the drive, m/s. */
  velocityReference: number;
  /** Operator command after predictive shaping, m/s. */
  shapedVelocity: number;
  /** Speed correction from swing feedback and position hold, m/s. */
  correction: number;
  /** Rate of change of the correction, i.e. the corrective acceleration requested, m/s². */
  correctiveAcceleration: number;
  measuredSwing: number;
  equilibriumSwing: number;
  holding: boolean;
}

export interface AntiSwayInputs {
  dt: number;
  /** Unstretched pendulum length (sheave to centre of mass), m. */
  pendulumLength: number;
  loadMass: number;
  trolley: AxisInputs;
  gantry: AxisInputs;
}

export interface AntiSwayOutputs {
  level: AntiSwayLevel;
  active: boolean;
  trolley: AxisOutput;
  gantry: AxisOutput;
}

const MAX_PERIOD = 20; // s, longer than any pendulum period the crane can produce

class AxisController {
  private measured = 0;
  private equilibrium = 0;
  private correction = 0;
  private holdTarget: number | null = null;
  private readonly history: Float64Array;
  private head = 0;
  private lastPosition = 0;

  constructor(private readonly dt: number) {
    this.history = new Float64Array(Math.ceil(MAX_PERIOD / dt) + 2);
  }

  reset(): void {
    this.measured = 0;
    this.equilibrium = 0;
    this.correction = 0;
    this.holdTarget = null;
    this.history.fill(0);
    this.head = 0;
    this.lastPosition = 0;
  }

  private delayed(delaySeconds: number): number {
    const n = Math.min(Math.round(delaySeconds / this.dt), this.history.length - 1);
    const idx = (this.head - n + this.history.length) % this.history.length;
    return this.history[idx];
  }

  step(p: AntiSwayLevelParams, axisEnabled: boolean, inp: AxisInputs, length: number, mass: number, dt: number): AxisOutput {
    // Record the raw operator command for input shaping.
    this.head = (this.head + 1) % this.history.length;
    this.history[this.head] = inp.operatorVelocity;

    if (!p.enabled || !axisEnabled) {
      this.measured = inp.swingAngle;
      this.equilibrium = 0;
      this.correction = 0;
      this.holdTarget = null;
      return {
        velocityReference: inp.operatorVelocity,
        shapedVelocity: inp.operatorVelocity,
        correction: 0,
        correctiveAcceleration: 0,
        measuredSwing: inp.swingAngle,
        equilibriumSwing: 0,
        holding: false,
      };
    }

    const omega = Math.sqrt(GRAVITY / Math.max(length, 0.5));
    const period = (2 * Math.PI) / omega;

    // Predictive input shaping (zero-vibration shapers).
    let shaped = inp.operatorVelocity;
    if (p.inputShaper === 'ZV') {
      shaped = 0.5 * this.delayed(0) + 0.5 * this.delayed(period / 2);
    } else if (p.inputShaper === 'ZVD') {
      shaped = 0.25 * this.delayed(0) + 0.5 * this.delayed(period / 2) + 0.25 * this.delayed(period);
    }

    // Releasing the stick means stop now. The shaper tail would otherwise keep the
    // carriage creeping for up to a whole pendulum period (10+ s on a long cable)
    // after the operator let go; swing feedback and the drive's braking limits
    // take care of the stop.
    if (Math.abs(inp.operatorVelocity) < 1e-6) shaped = 0;

    // Swing sensor with lag.
    this.measured += (inp.swingAngle - this.measured) * lagFactor(dt, p.sensorLag);

    // Equilibrium (wind-induced) swing angle the controller should settle at.
    if (p.equilibriumEstimate === 'wind-model') {
      this.equilibrium = Math.atan2(inp.windForceEstimate, mass * GRAVITY);
    } else if (p.equilibriumEstimate === 'lowpass') {
      this.equilibrium += (this.measured - this.equilibrium) * lagFactor(dt, 3 * period);
    } else {
      this.equilibrium = 0;
    }

    let error = this.measured - this.equilibrium;
    error = Math.sign(error) * Math.max(0, Math.abs(error) - p.deadband);

    // Swing damping: moving the carriage under the load at v = c·L·θ adds
    // damping c to the pendulum (θ'' = −(g/L)θ − a/L with a = c·L·θ').
    const c = 2 * p.targetDampingRatio * omega;
    let correction = c * length * error;

    // Precision positioning: hold the load over the spot where the operator stopped.
    let holding = false;
    const carriageSpeed = Math.abs(inp.carriagePosition - this.lastPosition) / dt;
    this.lastPosition = inp.carriagePosition;
    if (p.positionHold && Math.abs(inp.operatorVelocity) < 1e-6 && Math.abs(shaped) < 0.01) {
      const loadOffset = length * Math.sin(this.equilibrium);
      // Latch the hold point only once the carriage has nearly stopped, so it
      // does not drag the carriage back to where the stick was released.
      if (carriageSpeed > 0.05) this.holdTarget = null;
      else if (this.holdTarget === null) this.holdTarget = inp.carriagePosition + loadOffset;
      if (this.holdTarget === null) {
        correction = clamp(correction, -p.authority * inp.maxSpeed, p.authority * inp.maxSpeed);
        this.correction = correction;
        return { velocityReference: shaped + correction, shapedVelocity: shaped, correction, correctiveAcceleration: 0, measuredSwing: this.measured, equilibriumSwing: this.equilibrium, holding: false };
      }
      const carriageTarget = this.holdTarget - loadOffset;
      correction += p.positionGain * (carriageTarget - inp.carriagePosition);
      holding = true;
    } else {
      this.holdTarget = null;
    }

    const authority = p.authority * inp.maxSpeed;
    correction = clamp(correction, -authority, authority);
    const correctiveAcceleration = (correction - this.correction) / dt;
    this.correction = correction;

    return {
      velocityReference: shaped + correction,
      shapedVelocity: shaped,
      correction,
      correctiveAcceleration,
      measuredSwing: this.measured,
      equilibriumSwing: this.equilibrium,
      holding,
    };
  }
}

/**
 * Anti-sway feedback controller (spec §18). It reads the swing state and
 * outputs speed references for the trolley (and gantry at higher levels).
 * It never touches the load: all stabilisation happens through the same
 * drive model the operator uses, so the drive's speed, acceleration, braking
 * and motor-force limits bound what any level can achieve (spec §32.4).
 */
export class AntiSwaySystem {
  params: AntiSwayLevelParams;
  private readonly trolley: AxisController;
  private readonly gantry: AxisController;

  constructor(
    level: AntiSwayLevel,
    private readonly dt: number,
  ) {
    this.params = getAntiSwayLevel(level);
    this.trolley = new AxisController(dt);
    this.gantry = new AxisController(dt);
  }

  setLevel(level: AntiSwayLevel): void {
    if (level === this.params.level) return;
    this.params = getAntiSwayLevel(level);
    this.reset();
  }

  reset(): void {
    this.trolley.reset();
    this.gantry.reset();
  }

  step(inputs: AntiSwayInputs): AntiSwayOutputs {
    const { pendulumLength, loadMass } = inputs;
    return {
      level: this.params.level,
      active: this.params.enabled,
      trolley: this.trolley.step(this.params, true, inputs.trolley, pendulumLength, loadMass, this.dt),
      gantry: this.gantry.step(this.params, this.params.gantryAxis, inputs.gantry, pendulumLength, loadMass, this.dt),
    };
  }
}
