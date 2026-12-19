import { clamp, lagFactor } from '../../engine/math/scalar';
import { holdingBrakeOf, type LinearDriveConfig } from './CraneConfig';

export type DriveMotorState = 'IDLE' | 'ACCELERATING' | 'CRUISING' | 'BRAKING' | 'HOLDING' | 'EMERGENCY_STOP';

/**
 * Holding brake state. SET: gripping. RELEASING: energised, lining still
 * gripping until the release time passes. RELEASED: open. SETTING:
 * de-energised, springs closing.
 */
export type BrakeState = 'SET' | 'RELEASING' | 'RELEASED' | 'SETTING';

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
  /** The holding brake lining is gripping (SET or still RELEASING). */
  brakeEngaged: boolean;
  brake: BrakeState;
  /** Something is pulling the carriage through its set brake. */
  brakeSlipping: boolean;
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
  /** Time spent in the current RELEASING / SETTING transition, s. */
  private brakeTimer = 0;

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
      brake: 'SET',
      brakeSlipping: false,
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
      brake: 'SET',
      brakeSlipping: false,
      motorState: 'IDLE',
      stoppingDistance: 0,
    };
    this.brakeTimer = 0;
  }

  step(inputs: LinearDriveInputs): void {
    const c = this.config;
    const s = this.state;
    const brakeCfg = holdingBrakeOf(c);
    const { dt, externalForce, emergencyStop } = inputs;
    const v = s.velocity;

    // Speed reference, limited by max speed and by the distance left before
    // the end stops (the drive slows down so it can stop at service braking).
    let vRef = clamp(inputs.velocityReference, -c.maxSpeed, c.maxSpeed);
    const room = vRef >= 0 ? c.travelMax - s.position : s.position - c.travelMin;
    const endLimit = Math.sqrt(2 * c.maxBraking * Math.max(room, 0));
    vRef = clamp(vRef, -endLimit, endLimit);
    const commanded = Math.abs(vRef) >= 1e-6;

    // Holding brake sequencing. The brake opens only when motion is
    // commanded (the drive builds torque first, so the carriage waits out the
    // release time instead of rolling back); it sets once the carriage has
    // stopped, and drops at once when an emergency stop cuts the drive.
    let brake = s.brake;
    const stopped = Math.abs(v) < c.brakeEngageSpeed;
    if (emergencyStop) {
      if (brake === 'RELEASED' || brake === 'RELEASING') {
        brake = 'SETTING';
        this.brakeTimer = 0;
      }
    } else if (commanded) {
      if (brake === 'SETTING') {
        // Re-energised before the springs closed: the lining never touched.
        brake = 'RELEASED';
      } else if (brake === 'SET') {
        brake = 'RELEASING';
        this.brakeTimer = 0;
      }
    } else if (stopped && brake === 'RELEASED') {
      brake = 'SETTING';
      this.brakeTimer = 0;
    }
    if (brake === 'RELEASING' || brake === 'SETTING') {
      this.brakeTimer += dt;
      const done = brake === 'RELEASING' ? brakeCfg.releaseTime : brakeCfg.setTime;
      if (this.brakeTimer >= done - 1e-9) brake = brake === 'RELEASING' ? 'RELEASED' : 'SET';
    }
    const gripping = brake === 'SET' || brake === 'RELEASING';

    let motorState: DriveMotorState;
    let motorForce = 0;
    let saturated = false;
    let velocity: number;
    let brakeSlipping = false;

    if (emergencyStop || gripping) {
      // Motors off (or waiting for the brake to open): the carriage coasts
      // under the load's pull while the brake closes, then the lining's
      // friction stops it. The brakes are adjusted (torque ramp) so they never
      // decelerate the structure harder than its emergency braking rating.
      this.motorAccel = 0;
      velocity = coulomb(v, externalForce, gripping ? brakeCfg.force : 0, c.mass, dt);
      if (v !== 0 && Math.abs(velocity) < Math.abs(v)) {
        const floor = Math.abs(v) - c.emergencyBraking * dt;
        if (Math.abs(velocity) < floor) velocity = Math.sign(v) * floor;
      }
      brakeSlipping = gripping && velocity !== 0;
      motorState = emergencyStop ? 'EMERGENCY_STOP' : velocity === 0 ? 'HOLDING' : 'BRAKING';
      if (!emergencyStop && brake === 'RELEASING') motorState = 'IDLE';
    } else {
      let desired = (vRef - v) / c.speedLoopTimeConstant;
      const slowingDown = v !== 0 && (Math.sign(vRef) !== Math.sign(v) || Math.abs(vRef) < Math.abs(v) - 1e-3);
      const limit = slowingDown ? c.maxBraking : c.maxAcceleration;
      desired = clamp(desired, -limit, limit);
      // Motor torque response lag.
      this.motorAccel += (desired - this.motorAccel) * lagFactor(dt, c.motorResponseTime);
      motorState = !commanded ? (Math.abs(v) > 1e-3 ? 'BRAKING' : 'IDLE') : slowingDown ? 'BRAKING' : Math.abs(desired) > 0.02 ? 'ACCELERATING' : 'CRUISING';

      // Force balance: the motors must supply m·a minus whatever the load provides.
      motorForce = c.mass * this.motorAccel - externalForce;
      // While slowing down, service brakes (where fitted) add to the motors' retarding force.
      const retarding = v !== 0 && Math.sign(motorForce) === -Math.sign(v) && Math.abs(vRef) < Math.abs(v);
      const forceLimit = c.motorMaxForce + (retarding ? (c.serviceBrakeForce ?? 0) : 0);
      saturated = Math.abs(motorForce) > forceLimit;
      motorForce = clamp(motorForce, -forceLimit, forceLimit);
      velocity = v + ((motorForce + externalForce) / c.mass) * dt;
      // Braking toward zero never reverses direction.
      if (!commanded && v !== 0 && Math.sign(velocity) !== Math.sign(v)) {
        velocity = 0;
        this.motorAccel = 0;
      }
      // Stopped with a neutral command: the drive holds zero speed until the brake has set.
      if (!commanded && Math.abs(velocity) < c.brakeEngageSpeed && stopped) {
        velocity = 0;
        this.motorAccel = 0;
        motorForce = -externalForce;
        motorState = 'HOLDING';
      }
    }
    const acceleration = (velocity - v) / dt;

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
      velocityReference: emergencyStop ? 0 : vRef,
      motorForce,
      motorSaturated: saturated,
      brakeEngaged: gripping || (emergencyStop && velocity === 0),
      brake,
      brakeSlipping,
      motorState,
      stoppingDistance: (velocity * velocity) / (2 * c.maxBraking),
    };
  }
}

/**
 * One step of a mass pulled by `external` against dry friction `friction`
 * (a gripping brake): sticks when the pull is within the friction, slides
 * otherwise, and never reverses through zero under friction alone.
 */
export const coulomb = (v: number, external: number, friction: number, mass: number, dt: number): number => {
  if (v === 0) {
    if (Math.abs(external) <= friction) return 0;
    return ((external - Math.sign(external) * friction) / mass) * dt;
  }
  const next = v + ((external - Math.sign(v) * friction) / mass) * dt;
  if (Math.sign(next) !== Math.sign(v)) return Math.abs(external) <= friction ? 0 : ((external - Math.sign(external) * friction) / mass) * dt;
  return next;
};
