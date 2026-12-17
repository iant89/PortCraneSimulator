import { FIXED_DELTA_TIME, GRAVITY } from '../../engine/simulation/constants';
import type { SteppableSimulation } from '../../engine/simulation/SimulationRunner';
import { SuspendedLoad, type SuspendedLoadState } from '../../engine/physics/SuspendedLoad';
import { boxDrag } from '../../engine/physics/aerodynamics';
import { fromAxisAngle, IDENTITY, rotateVec, slerp, type Quat } from '../../engine/math/quat';
import { add, clone, lerp as lerpVec, vec3, type Vec3 } from '../../engine/math/vec3';
import { lerp } from '../../engine/math/scalar';
import { cloneCraneConfig, type AntiSwayLevel, type CraneConfig } from '../crane/CraneConfig';
import { LinearDrive, type LinearDriveState } from '../crane/LinearDrive';
import { HoistDrive, type HoistState } from '../crane/HoistDrive';
import { AntiSwaySystem, type AntiSwayOutputs } from '../antisway/AntiSwaySystem';
import { WindSystem, type WindSettings, type WindState } from '../environment/WindSystem';
import { CommandFilter, NEUTRAL_INPUT, type CraneInput } from '../input/CraneInput';
import type { ContainerInstance } from '../cargo/ContainerTypes';
import { ContainerLifecycle, isHookable, type ContainerLifecycleState, type ContainerRecord } from '../cargo/ContainerLifecycle';
import {
  computeAlignment,
  SpreaderSystem,
  type SpreaderAlignment,
  type SpreaderEvent,
  type SpreaderRefusal,
  type TwistlockState,
} from '../spreader/SpreaderSystem';

/** Supplies the operator's command; sampled once per physics step (spec §20). */
export type InputProvider = (simulationTime: number) => CraneInput;

export interface CraneSimulationOptions {
  crane: CraneConfig;
  container: ContainerInstance;
  /** Overrides the crane's installed anti-sway level (anti-sway is independently upgradeable). */
  antiSwayLevel?: AntiSwayLevel;
  wind?: Partial<WindSettings>;
  initialTrolleyPosition?: number;
  initialGantryPosition?: number;
  initialCableLength?: number;
  /** Drag coefficient of a container, dimensionless. */
  dragCoefficient?: number;
  groundHeight?: number;
  groundFriction?: number;
  /** Slew rate of the command filter, full deflections per second. */
  inputSlewRate?: number;
  /**
   * Start with the container resting on the ground here, spreader unlocked
   * and hanging empty. Omitted: the container starts locked on and hanging.
   */
  containerPlacement?: ContainerPlacement;
}

export interface ContainerPlacement {
  x: number;
  z: number;
  /** Rotation about vertical, rad. */
  yaw?: number;
  /** Lifecycle state of the resting container (default CLEARED). */
  state?: ContainerLifecycleState;
}

export type { TwistlockState } from '../spreader/SpreaderSystem';

/** Spreader state (spec §16.3). */
export interface SpreaderState {
  position: Vec3;
  rotation: Quat;
  twistlockState: TwistlockState;
  /** 0 unlocked … 1 locked, for animation. */
  twistlockProgress: number;
  connectedContainerId: string | null;
  connectionState: 'CONNECTED' | 'DISCONNECTED';
  /** Landing pins made. */
  landed: boolean;
  /** Alignment over the container (null when locked on, or nothing to align with). */
  alignment: SpreaderAlignment | null;
  /** Telescoped length, m. */
  length: number;
  /** Hoist raise is inhibited while the twistlocks move. */
  hoistInhibited: boolean;
  lastRefusal: SpreaderRefusal | null;
}

/** The handled container: lifecycle record plus its physical pose (spec §16.3, §32.1). */
export interface ContainerState {
  id: string;
  record: ContainerRecord;
  position: Vec3;
  rotation: Quat;
  /** Locked to the spreader and part of the hoisted body. */
  attached: boolean;
}

/** Cable state (spec §16.3). */
export interface CableState {
  length: number;
  velocity: number;
  tension: number;
  extension: number;
  slack: boolean;
  /** Unstretched length from sheave to the load's centre of mass, m. */
  pendulumLength: number;
  suspensionPosition: Vec3;
  suspensionVelocity: Vec3;
}

/** Complete authoritative simulation state, read by telemetry and instruments. */
export interface CraneSimulationState {
  time: number;
  stepCount: number;
  input: CraneInput;
  emergencyStop: boolean;
  trolley: LinearDriveState;
  gantry: LinearDriveState;
  hoist: HoistState;
  cable: CableState;
  load: SuspendedLoadState;
  spreader: SpreaderState;
  container: ContainerState;
  wind: WindState & { velocityAtLoad: Vec3 };
  antiSway: AntiSwayOutputs;
  /** Height of the hoisted body's underside (container, or bare spreader) above the ground, m. */
  loadClearance: number;
}

/** Interpolatable visual state (spec §21). */
export interface CraneRenderState {
  trolleyPosition: number;
  gantryPosition: number;
  cableLength: number;
  suspensionPosition: Vec3;
  spreaderPosition: Vec3;
  spreaderRotation: Quat;
  containerPosition: Vec3;
  containerRotation: Quat;
  twistlockProgress: number;
  spreaderLength: number;
}

export const interpolateCraneRenderState = (a: CraneRenderState, b: CraneRenderState, t: number): CraneRenderState => ({
  trolleyPosition: lerp(a.trolleyPosition, b.trolleyPosition, t),
  gantryPosition: lerp(a.gantryPosition, b.gantryPosition, t),
  cableLength: lerp(a.cableLength, b.cableLength, t),
  suspensionPosition: lerpVec(a.suspensionPosition, b.suspensionPosition, t),
  spreaderPosition: lerpVec(a.spreaderPosition, b.spreaderPosition, t),
  spreaderRotation: slerp(a.spreaderRotation, b.spreaderRotation, t),
  containerPosition: lerpVec(a.containerPosition, b.containerPosition, t),
  containerRotation: slerp(a.containerRotation, b.containerRotation, t),
  twistlockProgress: lerp(a.twistlockProgress, b.twistlockProgress, t),
  spreaderLength: lerp(a.spreaderLength, b.spreaderLength, t),
});

const DEFAULT_DRAG_COEFFICIENT = 1.2;
/** Standard spreader frame width, m. */
const SPREADER_WIDTH = 2.438;
/** Trolley/gantry speed above which a hoisted container counts as IN_TRANSIT, m/s. */
const TRANSIT_SPEED = 0.05;

/**
 * Production crane simulation: trolley, gantry, hoist, cable, suspended
 * container, wind and anti-sway, advanced only by fixed steps.
 *
 * This is the same module the full game will use; the physics sandbox is
 * just one environment that drives it (spec §32.3).
 */
export class CraneSimulation implements SteppableSimulation<CraneRenderState> {
  readonly dt = FIXED_DELTA_TIME;
  config: CraneConfig;
  container: ContainerInstance;
  readonly trolley: LinearDrive;
  readonly gantry: LinearDrive;
  readonly hoist: HoistDrive;
  readonly load: SuspendedLoad;
  readonly wind: WindSystem;
  readonly antiSway: AntiSwaySystem;
  readonly spreader: SpreaderSystem;
  lifecycle: ContainerLifecycle;
  /** Container locked to the spreader and hoisted with it. */
  private attached: boolean;
  /** Pose of the container while it rests unattached. */
  private resting = { position: vec3(), yaw: 0 };
  private spreaderLength: number;
  private readonly filter: CommandFilter;
  private inputProvider: InputProvider = () => NEUTRAL_INPUT;
  private readonly dragCoefficient: number;
  private readonly groundHeight: number;
  private readonly groundFriction: number;
  state!: CraneSimulationState;

  constructor(options: CraneSimulationOptions) {
    this.config = cloneCraneConfig(options.crane);
    this.container = options.container;
    this.dragCoefficient = options.dragCoefficient ?? DEFAULT_DRAG_COEFFICIENT;
    this.groundHeight = options.groundHeight ?? 0;
    this.groundFriction = options.groundFriction ?? 0.5;
    this.filter = new CommandFilter(options.inputSlewRate ?? 6);

    this.trolley = new LinearDrive(this.config.trolley, options.initialTrolleyPosition ?? 10);
    this.gantry = new LinearDrive(this.config.gantry, options.initialGantryPosition ?? 0);
    this.hoist = new HoistDrive(this.config.hoist, options.initialCableLength ?? 20);
    this.wind = new WindSystem();
    if (options.wind) this.wind.configure(options.wind);
    this.antiSway = new AntiSwaySystem(options.antiSwayLevel ?? this.config.antiSwayLevel, this.dt);
    this.spreaderLength = this.telescopeLengthFor(this.container);
    const placement = options.containerPlacement;
    this.attached = !placement;
    this.lifecycle = placement ? new ContainerLifecycle(placement.state ?? 'CLEARED', 'GROUND') : new ContainerLifecycle('SUSPENDED', 'SPREADER');
    this.spreader = new SpreaderSystem(this.config.spreader, this.attached);
    this.load = new SuspendedLoad(this.bodyProperties(), this.cableProperties(), vec3());
    if (placement) this.restContainerAt(placement);
    this.hangAtRest(this.hoist.state.cableLength);
  }

  // ---------------------------------------------------------------------------
  // Configuration (all live-editable; spec §32.2)
  // ---------------------------------------------------------------------------

  setInputProvider(provider: InputProvider): void {
    this.inputProvider = provider;
  }

  /** Apply a new crane configuration without resetting motion (an upgrade changes the actual simulation). */
  setCraneConfig(config: CraneConfig, applyInstalledAntiSway = true): void {
    this.config = cloneCraneConfig(config);
    this.trolley.config = this.config.trolley;
    this.gantry.config = this.config.gantry;
    this.hoist.config = this.config.hoist;
    this.load.cable = this.cableProperties();
    this.spreader.config = this.config.spreader;
    this.load.properties = this.bodyProperties();
    if (applyInstalledAntiSway) this.antiSway.setLevel(this.config.antiSwayLevel);
  }

  setAntiSwayLevel(level: AntiSwayLevel): void {
    this.antiSway.setLevel(level);
  }

  setContainer(container: ContainerInstance): void {
    this.container = container;
    if (!this.attached) {
      this.spreaderLength = this.telescopeLengthFor(container);
      this.resting.position = { ...this.resting.position, y: this.groundHeight + container.type.dimensions.height / 2 };
    }
    this.load.properties = this.bodyProperties();
  }

  /** Reset: the container is locked on and the load hangs still (the Stage 1 starting condition). */
  resetAttached(cableLength: number): void {
    this.attached = true;
    this.lifecycle = new ContainerLifecycle('SUSPENDED', 'SPREADER');
    this.lifecycle.setSpreaderConnection('CONNECTED');
    this.spreader.reset(true);
    this.spreaderLength = this.telescopeLengthFor(this.container);
    this.load.properties = this.bodyProperties();
    this.hangAtRest(cableLength);
  }

  /** Reset: the container rests on the ground and the empty spreader hangs still above the trolley. */
  resetOnGround(placement: ContainerPlacement, cableLength: number): void {
    this.attached = false;
    this.lifecycle = new ContainerLifecycle(placement.state ?? 'CLEARED', 'GROUND');
    this.spreader.reset(false);
    this.spreaderLength = this.telescopeLengthFor(this.container);
    this.load.properties = this.bodyProperties();
    this.restContainerAt(placement);
    this.hangAtRest(cableLength);
  }

  /** Lashing crew stand-in until Stage 4: clear a SECURED container for lifting. */
  clearLashings(): boolean {
    if (this.lifecycle.state !== 'SECURED') return false;
    this.lifecycle.transition('UNLASHING');
    this.lifecycle.transition('CLEARED');
    return true;
  }

  /** Spreader events (landing, locking, refusals…) since the last call. */
  drainEvents(): SpreaderEvent[] {
    return this.spreader.drainEvents();
  }

  get isAttached(): boolean {
    return this.attached;
  }

  private restContainerAt(p: { x: number; z: number; yaw?: number }): void {
    this.resting = { position: vec3(p.x, this.groundHeight + this.container.type.dimensions.height / 2, p.z), yaw: p.yaw ?? 0 };
  }

  private telescopeLengthFor(container: ContainerInstance): number {
    const fits = this.config.spreader.compatibleSizes.includes(container.type.size);
    return fits ? container.type.dimensions.length : 12.192;
  }

  setWind(settings: Partial<WindSettings>): void {
    this.wind.configure(settings);
  }

  /** Reset the load to hang motionless at a given cable length below the current trolley position. */
  hangAtRest(cableLength: number): void {
    const c = this.config.hoist;
    const length = Math.min(Math.max(cableLength, c.minCableLength), c.maxCableLength);
    this.trolley.reset(this.trolley.state.position);
    this.gantry.reset(this.gantry.state.position);
    const suspension = this.suspensionPoint();
    const effective = length + this.attachmentOffset();
    this.load.hangAtRest(suspension, effective);
    // Do not let the container start below ground.
    const minY = this.supportHeight(this.load.state.position, Infinity) + this.load.properties.dimensions.height / 2;
    if (this.load.state.position.y < minY) {
      this.load.state.position = { ...this.load.state.position, y: minY };
      this.load.state.cableTension = 0;
      this.load.state.contact = 'GROUNDED';
    }
    this.hoist.reset(length, this.load.state.cableTension);
    this.antiSway.reset();
    this.filter.reset();
    this.refreshState(NEUTRAL_INPUT, this.antiSwayIdle());
  }

  // ---------------------------------------------------------------------------
  // Fixed step (spec §16.1)
  // ---------------------------------------------------------------------------

  step(dt: number = this.dt): void {
    if (Math.abs(dt - this.dt) > 1e-12) {
      throw new Error(`CraneSimulation must be stepped with the fixed timestep ${this.dt}, got ${dt}`);
    }
    const prev = this.state;
    const time = prev.time + dt;

    // 1. Sample input at the physics rate.
    const input = this.filter.apply(this.inputProvider(time), dt);
    const eStop = input.emergencyStop;

    // 2. Environment.
    this.wind.step(dt);

    // 3. Anti-sway controller: turns operator commands into drive speed
    //    references using the swing state at the start of this step.
    const L = prev.cable.pendulumLength;
    const windAtLoad = this.wind.velocityAt(prev.load.position.y);
    const windEstimate = boxDrag(windAtLoad, IDENTITY, this.load.properties.dimensions, this.dragCoefficient).force;
    const gantrySupported = this.config.gantry.supported;
    const antiSway = this.antiSway.step({
      dt,
      pendulumLength: L,
      loadMass: this.load.properties.mass,
      trolley: {
        operatorVelocity: eStop ? 0 : input.trolleyVertical * this.config.trolley.maxSpeed,
        swingAngle: prev.load.swingAngleX,
        carriagePosition: prev.trolley.position,
        windForceEstimate: windEstimate.x,
        maxSpeed: this.config.trolley.maxSpeed,
      },
      gantry: {
        operatorVelocity: eStop || !gantrySupported ? 0 : input.trolleyHorizontal * this.config.gantry.maxSpeed,
        swingAngle: prev.load.swingAngleZ,
        carriagePosition: prev.gantry.position,
        windForceEstimate: windEstimate.z,
        maxSpeed: this.config.gantry.maxSpeed,
      },
    });

    // 4. Crane drives. The load pulls on the trolley through the cable.
    const pull = prev.load.cableTension;
    const dir = prev.load.cableDirection;
    this.trolley.step({ dt, velocityReference: antiSway.trolley.velocityReference, externalForce: pull * dir.x, emergencyStop: eStop });
    this.gantry.step({
      dt,
      velocityReference: gantrySupported ? antiSway.gantry.velocityReference : 0,
      externalForce: pull * dir.z,
      emergencyStop: eStop,
    });

    // 5. Hoist.
    const inhibitRaise = this.spreader.transitioning;
    this.hoist.step({
      dt,
      command: eStop ? 0 : inhibitRaise ? Math.min(0, input.hoist) : input.hoist,
      emergencyStop: eStop,
      cableTension: pull,
      slackLength: Math.max(0, -prev.load.cableExtension),
      spreaderMass: this.config.structure.spreaderMass,
    });

    // 6. Cable + suspended body (includes ground contact and landing guides).
    const suspension = this.suspensionPoint();
    const prevBottom = prev.load.position.y - this.load.properties.dimensions.height / 2;
    const support = this.supportHeight(prev.load.position, prevBottom);
    this.load.step({
      dt,
      suspension: {
        position: suspension,
        velocity: vec3(this.trolley.state.velocity, 0, this.gantry.state.velocity),
        acceleration: vec3(this.trolley.state.acceleration, 0, this.gantry.state.acceleration),
      },
      effectiveLength: this.hoist.state.cableLength + this.attachmentOffset(),
      lengthRate: this.hoist.state.cableVelocity,
      wind: this.wind.velocityAt(prev.load.position.y),
      ground: { height: support, frictionCoefficient: this.groundFriction },
      guide: this.landingGuide(prev),
    });

    // 7. Spreader: landing pins, alignment, twistlocks, container connection.
    this.stepSpreader(input, prev, dt);

    this.refreshState(input, antiSway, time, prev.stepCount + 1);
  }

  /** Height of whatever the hoisted body would rest on at this horizontal position. */
  private supportHeight(position: Vec3, previousBottom: number): number {
    if (this.attached) return this.groundHeight;
    const roof = this.resting.position.y + this.container.type.dimensions.height / 2;
    const a = this.alignmentAt(position, this.load.state.yaw);
    // The roof only supports a spreader that comes down onto it from above.
    return a.overContainer && previousBottom >= roof - 0.3 ? roof : this.groundHeight;
  }

  private alignmentAt(position: Vec3, yaw: number): SpreaderAlignment {
    const d = this.container.type.dimensions;
    return computeAlignment(this.config.spreader, position, yaw, this.resting.position, this.resting.yaw, d);
  }

  private onContainerRoof(): boolean {
    if (this.attached || this.load.state.contact !== 'GROUNDED') return false;
    const roof = this.resting.position.y + this.container.type.dimensions.height / 2;
    const bottom = this.load.state.position.y - this.load.properties.dimensions.height / 2;
    return Math.abs(bottom - roof) < 0.02;
  }

  private landingGuide(prev: CraneSimulationState) {
    if (this.attached || !prev.spreader.landed) return undefined;
    const a = prev.spreader.alignment;
    if (!a || !a.inCapture || a.cornerError < 1e-4) return undefined;
    const p = this.resting.position;
    return { x: p.x, z: p.z, yaw: this.load.state.yaw - a.yawError, maxSpeed: this.config.spreader.alignmentAssist ? 0.25 : 0.1 };
  }

  /** Landing pins: the spreader is sitting on the container roof, or the locked-on container is landed. */
  private landingPinsMade(): boolean {
    if (!this.attached) return this.onContainerRoof();
    const weight = this.load.properties.mass * GRAVITY;
    return this.load.state.contact === 'GROUNDED' && this.load.state.cableTension < 0.5 * weight;
  }

  private stepSpreader(input: CraneInput, prev: CraneSimulationState, dt: number): void {
    const landed = this.landingPinsMade();
    const alignment = this.attached ? null : this.alignmentAt(this.load.state.position, this.load.state.yaw);
    const id = this.container.containerId;

    if (landed && !prev.spreader.landed && !this.attached) {
      this.spreader.emit({ type: 'LANDED', onContainer: true, impactSpeed: this.load.state.lastImpactSpeed });
    }

    const lockAllowedState = isHookable(this.lifecycle.state);
    const result = this.spreader.step({
      dt,
      lockRequested: input.spreaderLock,
      unlockRequested: input.spreaderUnlock,
      emergencyStop: input.emergencyStop,
      landed,
      alignment,
      containerId: alignment?.overContainer ? id : null,
      containerSize: this.container.type.size,
      containerHookable: lockAllowedState,
    });

    const life = this.lifecycle;
    const t = this.spreader.state.twistlockState;
    if (t === 'LOCKING' && life.state !== 'HOOKING') {
      life.transition('HOOKING');
      life.setSpreaderConnection('LOCKING');
    }
    if (result.aborted) {
      life.transition(life.record.restingState);
      life.setSpreaderConnection('DISCONNECTED');
    }
    if (result.connected) this.attachContainer();
    if (t === 'UNLOCKING') life.setSpreaderConnection('UNLOCKING');
    if (t === 'LOCKED' && this.attached) life.setSpreaderConnection('CONNECTED');
    if (result.released) this.releaseContainer();

    // Hoisted-container lifecycle: lift-off, transit and placement.
    if (this.attached && t !== 'UNLOCKING') {
      const grounded = this.load.state.contact === 'GROUNDED';
      const moving = Math.abs(this.trolley.state.velocity) > TRANSIT_SPEED || Math.abs(this.gantry.state.velocity) > TRANSIT_SPEED;
      const s = life.state;
      if (!grounded && (s === 'HOOKED' || s === 'PLACED')) {
        life.transition('SUSPENDED');
        life.setLocation('SPREADER');
        this.spreader.emit({ type: 'LIFTED', containerId: id });
      }
      if (!grounded && (life.state === 'SUSPENDED' || life.state === 'IN_TRANSIT')) {
        life.transition(moving ? 'IN_TRANSIT' : 'SUSPENDED');
      }
      if (grounded && (s === 'SUSPENDED' || s === 'IN_TRANSIT')) {
        const impact = this.load.state.lastImpactSpeed;
        life.transition('PLACED');
        life.setLocation('GROUND');
        life.recordLanding(impact);
        this.spreader.emit({ type: 'PLACED', containerId: id, impactSpeed: impact });
      }
    }
  }

  /** Twistlocks locked: the container becomes part of the hoisted body (no teleport: poses coincide). */
  private attachContainer(): void {
    const dims = this.container.type.dimensions;
    const sh = this.config.structure.spreaderHeight;
    this.attached = true;
    this.spreaderLength = this.telescopeLengthFor(this.container);
    const s = this.load.state;
    const below = vec3(s.position.x, s.position.y - sh / 2 - dims.height / 2, s.position.z);
    this.load.properties = this.bodyProperties();
    this.load.state = { ...s, position: below };
    this.lifecycle.transition('HOOKED');
    this.lifecycle.setSpreaderConnection('CONNECTED');
  }

  /** Twistlocks open: the container stays where it was placed and the spreader hangs on its own. */
  private releaseContainer(): void {
    const dims = this.container.type.dimensions;
    const sh = this.config.structure.spreaderHeight;
    const s = this.load.state;
    this.resting = { position: clone(s.position), yaw: s.yaw };
    this.attached = false;
    this.load.properties = this.bodyProperties();
    this.load.state = { ...s, position: vec3(s.position.x, s.position.y + dims.height / 2 + sh / 2, s.position.z) };
    this.lifecycle.transition(this.lifecycle.state === 'HOOKED' ? this.lifecycle.record.restingState : 'RELEASED');
    this.lifecycle.setSpreaderConnection('DISCONNECTED');
    this.lifecycle.setLocation('GROUND');
  }

  snapshot(): CraneRenderState {
    const s = this.state;
    return {
      trolleyPosition: s.trolley.position,
      gantryPosition: s.gantry.position,
      cableLength: s.cable.length,
      suspensionPosition: clone(s.cable.suspensionPosition),
      spreaderPosition: clone(s.spreader.position),
      spreaderRotation: { ...s.spreader.rotation },
      containerPosition: clone(s.container.position),
      containerRotation: { ...s.container.rotation },
      twistlockProgress: s.spreader.twistlockProgress,
      spreaderLength: s.spreader.length,
    };
  }

  // ---------------------------------------------------------------------------

  /** Distance from the rope's end (spreader top) to the load's centre of mass, m. */
  attachmentOffset(): number {
    const sh = this.config.structure.spreaderHeight;
    return this.attached ? sh + this.container.type.dimensions.height / 2 : sh / 2;
  }

  private suspensionPoint(): Vec3 {
    return vec3(this.trolley.state.position, this.config.structure.suspensionHeight, this.gantry.state.position);
  }

  private bodyProperties() {
    if (!this.attached) {
      return {
        mass: this.config.structure.spreaderMass,
        dimensions: { length: this.spreaderLength, width: SPREADER_WIDTH, height: this.config.structure.spreaderHeight },
        dragCoefficient: this.dragCoefficient,
        centreOfPressureOffset: 0,
      };
    }
    return {
      mass: this.config.structure.spreaderMass + this.container.grossMass,
      dimensions: this.container.type.dimensions,
      dragCoefficient: this.dragCoefficient,
      centreOfPressureOffset: this.container.centreOfPressureOffset,
    };
  }

  private cableProperties() {
    return { ...this.config.cable };
  }

  private antiSwayIdle(): AntiSwayOutputs {
    const idle = {
      velocityReference: 0,
      shapedVelocity: 0,
      correction: 0,
      correctiveAcceleration: 0,
      measuredSwing: 0,
      equilibriumSwing: 0,
      holding: false,
    };
    return { level: this.antiSway.params.level, active: this.antiSway.params.enabled, trolley: idle, gantry: { ...idle } };
  }

  private refreshState(input: CraneInput, antiSway: AntiSwayOutputs, time = this.state?.time ?? 0, stepCount = this.state?.stepCount ?? 0): void {
    const load = this.load.state;
    const dims = this.container.type.dimensions;
    const attached = this.attached;
    const spreaderOffset = attached ? rotateVec(load.rotation, vec3(0, dims.height / 2 + this.config.structure.spreaderHeight / 2, 0)) : vec3();
    const restingRotation = fromAxisAngle({ x: 0, y: 1, z: 0 }, this.resting.yaw);
    const landed = this.landingPinsMade();
    const mech = this.spreader.state;
    this.state = {
      time,
      stepCount,
      input,
      emergencyStop: input.emergencyStop,
      trolley: { ...this.trolley.state },
      gantry: { ...this.gantry.state },
      hoist: { ...this.hoist.state },
      cable: {
        length: this.hoist.state.cableLength,
        velocity: this.hoist.state.cableVelocity,
        tension: load.cableTension,
        extension: load.cableExtension,
        slack: load.cableExtension <= 0,
        pendulumLength: this.hoist.state.cableLength + this.attachmentOffset(),
        suspensionPosition: this.suspensionPoint(),
        suspensionVelocity: vec3(this.trolley.state.velocity, 0, this.gantry.state.velocity),
      },
      load,
      spreader: {
        position: add(load.position, spreaderOffset),
        rotation: { ...load.rotation },
        twistlockState: mech.twistlockState,
        twistlockProgress: mech.twistlockProgress,
        connectedContainerId: attached ? this.container.containerId : null,
        connectionState: attached ? 'CONNECTED' : 'DISCONNECTED',
        landed,
        alignment: attached ? null : this.alignmentAt(load.position, load.yaw),
        length: this.spreaderLength,
        hoistInhibited: this.spreader.transitioning,
        lastRefusal: mech.lastRefusal,
      },
      container: {
        id: this.container.containerId,
        record: this.lifecycle.snapshot(),
        position: attached ? clone(load.position) : clone(this.resting.position),
        rotation: attached ? { ...load.rotation } : restingRotation,
        attached,
      },
      wind: { ...this.wind.state, velocityAtLoad: this.wind.velocityAt(load.position.y) },
      antiSway,
      loadClearance: load.position.y - this.load.properties.dimensions.height / 2 - this.groundHeight,
    };
  }
}

/** Convenience for tests and tools: the static tension of a hanging load, N. */
export const staticTension = (sim: CraneSimulation): number => sim.load.properties.mass * GRAVITY;
