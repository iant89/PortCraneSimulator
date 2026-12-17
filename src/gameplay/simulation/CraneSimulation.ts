import { FIXED_DELTA_TIME, GRAVITY } from '../../engine/simulation/constants';
import type { SteppableSimulation } from '../../engine/simulation/SimulationRunner';
import { SuspendedLoad, type SuspendedLoadState } from '../../engine/physics/SuspendedLoad';
import { boxDrag } from '../../engine/physics/aerodynamics';
import { IDENTITY, rotateVec, slerp, type Quat } from '../../engine/math/quat';
import { add, clone, lerp as lerpVec, vec3, type Vec3 } from '../../engine/math/vec3';
import { lerp } from '../../engine/math/scalar';
import { cloneCraneConfig, type AntiSwayLevel, type CraneConfig } from '../crane/CraneConfig';
import { LinearDrive, type LinearDriveState } from '../crane/LinearDrive';
import { HoistDrive, type HoistState } from '../crane/HoistDrive';
import { AntiSwaySystem, type AntiSwayOutputs } from '../antisway/AntiSwaySystem';
import { WindSystem, type WindSettings, type WindState } from '../environment/WindSystem';
import { CommandFilter, NEUTRAL_INPUT, type CraneInput } from '../input/CraneInput';
import type { ContainerInstance } from '../cargo/ContainerTypes';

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
}

export type TwistlockState = 'LOCKED' | 'UNLOCKED' | 'LOCKING' | 'UNLOCKING';

/** Spreader state (spec §16.3). Stage 1 keeps the container permanently locked on. */
export interface SpreaderState {
  position: Vec3;
  rotation: Quat;
  twistlockState: TwistlockState;
  connectedContainerId: string | null;
  connectionState: 'CONNECTED' | 'DISCONNECTED';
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
  wind: WindState & { velocityAtLoad: Vec3 };
  antiSway: AntiSwayOutputs;
  /** Height of the container's underside above the ground, m. */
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
});

const DEFAULT_DRAG_COEFFICIENT = 1.2;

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
    this.load = new SuspendedLoad(this.bodyProperties(), this.cableProperties(), vec3());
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
    this.load.properties = this.bodyProperties();
    if (applyInstalledAntiSway) this.antiSway.setLevel(this.config.antiSwayLevel);
  }

  setAntiSwayLevel(level: AntiSwayLevel): void {
    this.antiSway.setLevel(level);
  }

  setContainer(container: ContainerInstance): void {
    this.container = container;
    this.load.properties = this.bodyProperties();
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
    const minY = this.groundHeight + this.container.type.dimensions.height / 2;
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
    const windEstimate = boxDrag(windAtLoad, IDENTITY, this.container.type.dimensions, this.dragCoefficient).force;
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
    this.hoist.step({
      dt,
      command: eStop ? 0 : input.hoist,
      emergencyStop: eStop,
      cableTension: pull,
      slackLength: Math.max(0, -prev.load.cableExtension),
      spreaderMass: this.config.structure.spreaderMass,
    });

    // 6. Cable + suspended container (includes ground contact).
    const suspension = this.suspensionPoint();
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
      ground: { height: this.groundHeight, frictionCoefficient: this.groundFriction },
    });

    this.refreshState(input, antiSway, time, prev.stepCount + 1);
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
      containerPosition: clone(s.load.position),
      containerRotation: { ...s.load.rotation },
    };
  }

  // ---------------------------------------------------------------------------

  /** Distance from the rope's end (spreader top) to the load's centre of mass, m. */
  attachmentOffset(): number {
    return this.config.structure.spreaderHeight + this.container.type.dimensions.height / 2;
  }

  private suspensionPoint(): Vec3 {
    return vec3(this.trolley.state.position, this.config.structure.suspensionHeight, this.gantry.state.position);
  }

  private bodyProperties() {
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
    const spreaderOffset = rotateVec(load.rotation, vec3(0, dims.height / 2 + this.config.structure.spreaderHeight / 2, 0));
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
        twistlockState: 'LOCKED',
        connectedContainerId: this.container.containerId,
        connectionState: 'CONNECTED',
      },
      wind: { ...this.wind.state, velocityAtLoad: this.wind.velocityAt(load.position.y) },
      antiSway,
      loadClearance: load.position.y - dims.height / 2 - this.groundHeight,
    };
  }
}

/** Convenience for tests and tools: the static tension of a hanging load, N. */
export const staticTension = (sim: CraneSimulation): number => sim.load.properties.mass * GRAVITY;
