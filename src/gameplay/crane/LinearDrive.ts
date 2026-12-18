import { clamp, lagFactor } from '../../engine/math/scalar';
import type { LinearDriveConfig } from './CraneConfig';

export type DriveMotorState = 'IDLE' | 'ACCELERATING' | 'CRUISING' | 'BRAKING' | 'HOLDING' | 'EMERGENCY_STOP';

/** Explicit state of a travelling carriage (spec §16.3 CRANE STATE). */
export interface LinearDriveState {
  position: number;
  velocity: number;
  acceleration: number;
  /** Speed reference after anti-sway and limits, m/s. */
  velocityReference: number;
  /** Tractive force the motors are producing, N. */
  motorForce: number;
  /** True when the motors are at their force limit. */
  motorSaturated: boolean;
  brakeEngaged: boolean;
  motorState: DriveMotorState;
  /** Distance needed to stop from the current speed at service braking, m. */
  stoppingDistance: number;
}

export interface LinearDriveInputs {
  dt: number;
  /** Requested speed, m/s (operator command plus any anti-sway correction). */
  velocityReference: number;
  /** External force on the carriage along its axis, N (e.g. the load pulling on the trolley). */
  externalForce: number;
  emergencyStop: boolean;
}

/**
 * A rail-mounted carriage (trolley or gantry) driven by a speed-regulated
 * motor (spec §5.2). Acceleration and braking are limited by the crane
 * configuration, the motors respond with a lag, the available tractive force
 * is finite (so heavy swinging loads tug on the trolley), and a holding brake
 * sets once the carriage has stopped.
 */
export class LinearDrive {
  state: LinearDriveState;
  /** Motor torque state, expressed as carriage acceleration (m/s²). */
  private motorAccel = 0;

  constructor(
    public config: LinearDriveConfig,
    initialPosition = 0,
  ) {
    this.state = {
      position: clamp(initialPosition, config.travelMin, config.travelMax),
      velocity: 0,
      acceleration: 0,
      velocityReference: 0,
      motorForce: 0,
      motorSaturated: false,
      brakeEngaged: true,
      motorState: 'IDLE',
      stoppingDistance: 0,
    };
  }

  reset(position: number): void {
    this.motorAccel = 0;
    this.state = {
      ...this.state,
      position: clamp(position, this.config.travelMin, this.config.travelMax),
      velocity: 0,
      acceleration: 0,
      velocityReference: 0,
      motorForce: 0,
      motorSaturated: false,
      brakeEngaged: true,
      motorState: 'IDLE',
      stoppingDistance: 0,
    };
  }

  step(inputs: LinearDriveInputs): void {
    const c = this.config;
    const s = this.state;
    const { dt, externalForce, emergencyStop } = inputs;
    const v = s.velocity;

    // Speed reference, limited by max speed and by the distance left before
    // the end stops (the drive slows down so it can stop at service braking).
    let vRef = clamp(inputs.velocityReference, -c.maxSpeed, c.maxSpeed);
    const room = vRef >= 0 ? c.travelMax - s.position : s.position - c.travelMin;
    const endLimit = Math.sqrt(2 * c.maxBraking * Math.max(room, 0));
    vRef = clamp(vRef, -endLimit, endLimit);

    let commandedAccel: number;
    let motorState: DriveMotorState;
    let brakeEngaged = false;

    if (emergencyStop) {
      // Mechanical brakes clamp at emergency deceleration, bypassing the motor lag.
      vRef = 0;
      commandedAccel = Math.abs(v) < 1e-9 ? 0 : -Math.sign(v) * Math.min(c.emergencyBraking, Math.abs(v) / dt);
      motorState = 'EMERGENCY_STOP';
      brakeEngaged = true;
    } else {
      let desired = (vRef - v) / c.speedLoopTimeConstant;
      const slowingDown = v !== 0 && (Math.sign(vRef) !== Math.sign(v) || Math.abs(vRef) < Math.abs(v) - 1e-3);
      const limit = slowingDown ? c.maxBraking : c.maxAcceleration;
      desired = clamp(desired, -limit, limit);
      // Motor torque response lag.
      this.motorAccel += (desired - this.motorAccel) * lagFactor(dt, c.motorResponseTime);
      commandedAccel = this.motorAccel;
      motorState = Math.abs(vRef) < 1e-6 ? (Math.abs(v) > 1e-3 ? 'BRAKING' : 'IDLE') : slowingDown ? 'BRAKING' : Math.abs(desired) > 0.02 ? 'ACCELERATING' : 'CRUISING';
    }

    // Force balance: the motors must supply m·a minus whatever the load provides.
    let motorForce = c.mass * commandedAccel - externalForce;
    // While slowing down, service brakes (where fitted) add to the motors' retarding force.
    const retarding = v !== 0 && Math.sign(motorForce) === -Math.sign(v) && Math.abs(vRef) < Math.abs(v);
    const forceLimit = emergencyStop ? c.motorMaxForce * 2 : c.motorMaxForce + (retarding ? (c.serviceBrakeForce ?? 0) : 0);
    const saturated = Math.abs(motorForce) > forceLimit;
    motorForce = clamp(motorForce, -forceLimit, forceLimit);
    let acceleration = (motorForce + externalForce) / c.mass;

    let velocity = v + acceleration * dt;
    // Braking toward zero never reverses direction.
    if ((emergencyStop || Math.abs(vRef) < 1e-9) && v !== 0 && Math.sign(velocity) !== Math.sign(v)) {
      velocity = 0;
      this.motorAccel = 0;
    }

    // Holding brake: sets when commanded to stop and nearly stationary.
    if (Math.abs(vRef) < 1e-6 && Math.abs(velocity) < c.brakeEngageSpeed && Math.abs(v) < c.brakeEngageSpeed) {
      velocity = 0;
      brakeEngaged = true;
      this.motorAccel = 0;
      motorState = emergencyStop ? 'EMERGENCY_STOP' : 'HOLDING';
      motorForce = 0;
    }
    acceleration = (velocity - v) / dt;

    let position = s.position + velocity * dt;
    if (position <= c.travelMin) {
      position = c.travelMin;
      if (velocity < 0) velocity = 0;
      this.motorAccel = Math.max(this.motorAccel, 0);
    } else if (position >= c.travelMax) {
      position = c.travelMax;
      if (velocity > 0) velocity = 0;
      this.motorAccel = Math.min(this.motorAccel, 0);
    }

    this.state = {
      position,
      velocity,
      acceleration,
      velocityReference: vRef,
      motorForce,
      motorSaturated: saturated,
      brakeEngaged,
      motorState,
      stoppingDistance: (velocity * velocity) / (2 * c.maxBraking),
    };
  }
}
