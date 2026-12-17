import { clamp, lagFactor } from '../../engine/math/scalar';
import { GRAVITY } from '../../engine/simulation/constants';
import type { HoistConfig } from './CraneConfig';

export type HoistMotorState = 'IDLE' | 'RAISING' | 'LOWERING' | 'BRAKING' | 'HOLDING' | 'OVERLOAD' | 'SLACK_ROPE' | 'EMERGENCY_STOP';

/** Explicit hoist state (spec §16.3 CRANE STATE / CABLE STATE). */
export interface HoistState {
  /** Unstretched rope length from trolley sheaves to the spreader, m. */
  cableLength: number;
  /** Rate of change of cable length, m/s (positive = paying out / lowering). */
  cableVelocity: number;
  cableAcceleration: number;
  brakeEngaged: boolean;
  motorState: HoistMotorState;
  /** Payload measured by the load cell (filtered tension / g − spreader mass), kg. */
  measuredPayload: number;
  overload: boolean;
  slackRope: boolean;
  /** Current raise speed limit given the measured load, m/s. */
  raiseSpeedLimit: number;
}

export interface HoistInputs {
  dt: number;
  /** Normalised operator command: +1 raise, −1 lower (spec §5.1). */
  command: number;
  emergencyStop: boolean;
  /** Cable tension from the previous physics step, N. */
  cableTension: number;
  /** Rope slack from the previous physics step, m (0 when taut). */
  slackLength: number;
  spreaderMass: number;
}

/**
 * Hoist winch (spec §5.1). Raising speed depends on the measured load, rope
 * speed changes are acceleration-limited with a motor response lag, a
 * mechanical brake holds the rope at rest, overload protection refuses to
 * raise a load beyond rated capacity, and slack-rope protection stops paying
 * out rope once the load is landed.
 */
export class HoistDrive {
  state: HoistState;
  private filteredTension = 0;
  /** Motor torque state, expressed as rope acceleration (m/s²). */
  private motorAccel = 0;

  constructor(
    public config: HoistConfig,
    initialCableLength: number,
  ) {
    this.state = {
      cableLength: clamp(initialCableLength, config.minCableLength, config.maxCableLength),
      cableVelocity: 0,
      cableAcceleration: 0,
      brakeEngaged: true,
      motorState: 'IDLE',
      measuredPayload: 0,
      overload: false,
      slackRope: false,
      raiseSpeedLimit: config.maxRaiseSpeedEmpty,
    };
  }

  reset(cableLength: number, tension: number): void {
    this.filteredTension = tension;
    this.motorAccel = 0;
    this.state = {
      ...this.state,
      cableLength: clamp(cableLength, this.config.minCableLength, this.config.maxCableLength),
      cableVelocity: 0,
      cableAcceleration: 0,
      brakeEngaged: true,
      motorState: 'IDLE',
      overload: false,
      slackRope: false,
    };
  }

  step(inputs: HoistInputs): void {
    const c = this.config;
    const s = this.state;
    const { dt, emergencyStop, spreaderMass } = inputs;
    const command = clamp(inputs.command, -1, 1);

    // Load cell: low-pass filtered so rope snatch does not trip the overload.
    this.filteredTension += (inputs.cableTension - this.filteredTension) * lagFactor(dt, 0.15);
    const measuredPayload = Math.max(0, this.filteredTension / GRAVITY - spreaderMass);
    const loadFraction = clamp(measuredPayload / c.ratedCapacity, 0, 1);
    const raiseSpeedLimit = c.maxRaiseSpeedEmpty * (1 - (1 - c.ratedLoadSpeedFactor) * loadFraction);
    const overload = measuredPayload > c.ratedCapacity * c.overloadTripFactor;
    const slackRope = inputs.slackLength > c.slackRopeLimit;

    // Rope speed reference (positive = pay out).
    let target = command > 0 ? -command * raiseSpeedLimit : -command * c.maxLowerSpeed;
    let motorState: HoistMotorState = command > 0 ? 'RAISING' : command < 0 ? 'LOWERING' : 'IDLE';
    if (target < 0 && overload) {
      target = 0;
      motorState = 'OVERLOAD';
    }
    if (target > 0 && slackRope) {
      target = 0;
      motorState = 'SLACK_ROPE';
    }
    // Slow down approaching the upper and lower limits.
    const room = target < 0 ? s.cableLength - c.minCableLength : c.maxCableLength - s.cableLength;
    const limitSpeed = Math.sqrt(2 * c.maxDeceleration * Math.max(room, 0));
    target = clamp(target, -limitSpeed, limitSpeed);

    const v = s.cableVelocity;
    let accel: number;
    let brakeEngaged = false;
    if (emergencyStop) {
      target = 0;
      accel = Math.abs(v) < 1e-9 ? 0 : -Math.sign(v) * Math.min(c.emergencyDeceleration, Math.abs(v) / dt);
      motorState = 'EMERGENCY_STOP';
      brakeEngaged = true;
    } else {
      let desired = (target - v) / c.speedLoopTimeConstant;
      const slowingDown = v !== 0 && (Math.sign(target) !== Math.sign(v) || Math.abs(target) < Math.abs(v) - 1e-3);
      const limit = slowingDown ? c.maxDeceleration : c.maxAcceleration;
      desired = clamp(desired, -limit, limit);
      this.motorAccel += (desired - this.motorAccel) * lagFactor(dt, c.motorResponseTime);
      accel = this.motorAccel;
      if (slowingDown && motorState !== 'OVERLOAD' && motorState !== 'SLACK_ROPE') motorState = 'BRAKING';
    }

    let velocity = v + accel * dt;
    if ((emergencyStop || target === 0) && v !== 0 && Math.sign(velocity) !== Math.sign(v)) {
      velocity = 0;
      this.motorAccel = 0;
    }

    if (target === 0 && Math.abs(velocity) < 0.005 && Math.abs(v) < 0.005) {
      velocity = 0;
      brakeEngaged = true;
      this.motorAccel = 0;
      if (motorState === 'IDLE' || motorState === 'BRAKING') motorState = 'HOLDING';
    }

    let cableLength = s.cableLength + velocity * dt;
    if (cableLength <= c.minCableLength) {
      cableLength = c.minCableLength;
      if (velocity < 0) velocity = 0;
      this.motorAccel = Math.max(this.motorAccel, 0);
    } else if (cableLength >= c.maxCableLength) {
      cableLength = c.maxCableLength;
      if (velocity > 0) velocity = 0;
      this.motorAccel = Math.min(this.motorAccel, 0);
    }

    this.state = {
      cableLength,
      cableVelocity: velocity,
      cableAcceleration: (velocity - v) / dt,
      brakeEngaged,
      motorState,
      measuredPayload,
      overload,
      slackRope,
      raiseSpeedLimit,
    };
  }
}
