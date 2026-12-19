import { clamp, lagFactor } from '../../engine/math/scalar';
import { GRAVITY } from '../../engine/simulation/constants';
import { hoistEmergencyBrakeOf, hoistHoldingBrakeOf, type HoistConfig } from './CraneConfig';
import { coulomb, type BrakeState } from './LinearDrive';

export type HoistMotorState = 'IDLE' | 'RAISING' | 'LOWERING' | 'BRAKING' | 'HOLDING' | 'OVERLOAD' | 'SLACK_ROPE' | 'EMERGENCY_STOP';

/** Explicit hoist state (spec §16.3 CRANE STATE / CABLE STATE). */
export interface HoistState {
  /** Unstretched rope length from trolley sheaves to the spreader, m. */
  cableLength: number;
  /** Rate of change of cable length, m/s (positive = paying out / lowering). */
  cableVelocity: number;
  cableAcceleration: number;
  /** The holding brake lining is gripping (SET or still RELEASING). */
  brakeEngaged: boolean;
  brake: BrakeState;
  /** Drum emergency brake: OPEN, SETTING (tripped, closing) or SET. */
  emergencyBrake: 'OPEN' | 'SETTING' | 'SET';
  /** Why the emergency brake tripped (null while it is open). */
  emergencyBrakeTrip: 'EMERGENCY_STOP' | 'OVERSPEED' | 'BRAKE_SLIP' | null;
  /** Rope paying out through a set brake (load heavier than the brake holds). */
  brakeSlipping: boolean;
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
  private brakeTimer = 0;
  private emergencyTimer = 0;
  /** Rope paid out through the set holding brake since it last held, m. */
  private slipDistance = 0;

  constructor(
    public config: HoistConfig,
    initialCableLength: number,
  ) {
    this.state = {
      cableLength: clamp(initialCableLength, config.minCableLength, config.maxCableLength),
      cableVelocity: 0,
      cableAcceleration: 0,
      brakeEngaged: true,
      brake: 'SET',
      emergencyBrake: 'OPEN',
      emergencyBrakeTrip: null,
      brakeSlipping: false,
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
    this.brakeTimer = 0;
    this.emergencyTimer = 0;
    this.slipDistance = 0;
    this.state = {
      ...this.state,
      cableLength: clamp(cableLength, this.config.minCableLength, this.config.maxCableLength),
      cableVelocity: 0,
      cableAcceleration: 0,
      brakeEngaged: true,
      brake: 'SET',
      emergencyBrake: 'OPEN',
      emergencyBrakeTrip: null,
      brakeSlipping: false,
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
    const holding = hoistHoldingBrakeOf(c, spreaderMass);
    const drum = hoistEmergencyBrakeOf(c, spreaderMass);
    const commanded = !emergencyStop && target !== 0;

    // Emergency drum brake: trips on an emergency stop, on rope overspeed
    // (a failed drive or gearbox letting the load run) or when the load slips
    // through the holding brake. It stays set until the stop is released and
    // the hoist lever is back in neutral with the rope at rest and a load the
    // holding brake can carry.
    let emergency = s.emergencyBrake;
    let trip = s.emergencyBrakeTrip;
    const topSpeed = Math.max(c.maxLowerSpeed, c.maxRaiseSpeedEmpty) * drum.overspeedFactor;
    const newTrip = emergencyStop ? 'EMERGENCY_STOP' : Math.abs(v) > topSpeed ? 'OVERSPEED' : this.slipDistance > 0.05 ? 'BRAKE_SLIP' : null;
    if (newTrip && emergency === 'OPEN') {
      emergency = 'SETTING';
      trip = newTrip;
      this.emergencyTimer = 0;
    }
    if (emergency === 'SETTING') {
      this.emergencyTimer += dt;
      if (this.emergencyTimer >= drum.setTime - 1e-9) emergency = 'SET';
    }
    // Reset only once the holding brake alone can hold the load again.
    if (emergency === 'SET' && !emergencyStop && command === 0 && v === 0 && this.filteredTension < holding.force * 0.9) {
      emergency = 'OPEN';
      trip = null;
      this.slipDistance = 0;
    }

    // Holding brake sequencing (as on the travel drives): opens when the
    // lever asks for motion, sets once the rope has stopped, drops at once on
    // an emergency stop.
    let brake = s.brake;
    const stopped = Math.abs(v) < 0.005;
    if (emergencyStop || emergency !== 'OPEN') {
      if (brake === 'RELEASED' || brake === 'RELEASING') {
        brake = 'SETTING';
        this.brakeTimer = 0;
      }
    } else if (commanded) {
      if (brake === 'SETTING') brake = 'RELEASED';
      else if (brake === 'SET') {
        brake = 'RELEASING';
        this.brakeTimer = 0;
      }
    } else if (stopped && brake === 'RELEASED') {
      brake = 'SETTING';
      this.brakeTimer = 0;
    }
    if (brake === 'RELEASING' || brake === 'SETTING') {
      this.brakeTimer += dt;
      if (this.brakeTimer >= (brake === 'RELEASING' ? holding.releaseTime : holding.setTime) - 1e-9) brake = brake === 'RELEASING' ? 'RELEASED' : 'SET';
    }
    const gripping = brake === 'SET' || brake === 'RELEASING';
    const drumGrip = emergency === 'SET';

    let velocity: number;
    let brakeSlipping = false;
    if (emergencyStop || gripping || emergency !== 'OPEN') {
      // Motor off: the rope is held (or stopped) by brake friction against
      // the load's weight. Brakes are adjusted to stop no harder than the
      // emergency deceleration so the load is not snatched.
      this.motorAccel = 0;
      target = 0;
      const friction = (gripping ? holding.force : 0) + (drumGrip ? drum.force : 0);
      const loadMass = Math.max(inputs.cableTension / GRAVITY, spreaderMass);
      velocity = coulomb(v, inputs.cableTension, friction, loadMass, dt);
      const slowing = Math.abs(velocity) < Math.abs(v) || Math.sign(velocity) !== Math.sign(v);
      if (slowing && v !== 0) {
        const floor = Math.abs(v) - c.emergencyDeceleration * dt;
        if (Math.abs(velocity) < floor || Math.sign(velocity) !== Math.sign(v)) velocity = floor > 0 ? Math.sign(v) * floor : 0;
      }
      brakeSlipping = gripping && velocity > 0 && !emergencyStop && emergency === 'OPEN';
      if (gripping && velocity > 0) this.slipDistance += velocity * dt;
      else if (velocity === 0) this.slipDistance = 0;
      if (emergencyStop || emergency !== 'OPEN') motorState = 'EMERGENCY_STOP';
      else if (velocity === 0 && motorState === 'IDLE') motorState = 'HOLDING';
    } else {
      let desired = (target - v) / c.speedLoopTimeConstant;
      const slowingDown = v !== 0 && (Math.sign(target) !== Math.sign(v) || Math.abs(target) < Math.abs(v) - 1e-3);
      const limit = slowingDown ? c.maxDeceleration : c.maxAcceleration;
      desired = clamp(desired, -limit, limit);
      this.motorAccel += (desired - this.motorAccel) * lagFactor(dt, c.motorResponseTime);
      if (slowingDown && motorState !== 'OVERLOAD' && motorState !== 'SLACK_ROPE') motorState = 'BRAKING';
      velocity = v + this.motorAccel * dt;
      if (target === 0 && v !== 0 && Math.sign(velocity) !== Math.sign(v)) {
        velocity = 0;
        this.motorAccel = 0;
      }
      // Neutral and at rest: the drive holds the rope until the brake has set.
      if (target === 0 && Math.abs(velocity) < 0.005 && stopped) {
        velocity = 0;
        this.motorAccel = 0;
        if (motorState === 'IDLE' || motorState === 'BRAKING') motorState = 'HOLDING';
      }
      this.slipDistance = 0;
    }
    const brakeEngaged = gripping || drumGrip;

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
      brake,
      emergencyBrake: emergency,
      emergencyBrakeTrip: trip,
      brakeSlipping,
      motorState,
      measuredPayload,
      overload,
      slackRope,
      raiseSpeedLimit,
    };
  }
}
