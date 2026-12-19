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
import { EnvironmentSystem, type EnvironmentOptions } from '../environment/EnvironmentSystem';
import { CommandFilter, NEUTRAL_INPUT, type CraneInput } from '../input/CraneInput';
import { applyExpo, getDifficulty, REALISTIC, type DifficultyId, type DifficultyLevel } from '../difficulty/Difficulty';
import type { ContainerInstance, ContainerSize } from '../cargo/ContainerTypes';
import { ContainerLifecycle, isHookable, type ContainerLifecycleState, type ContainerRecord } from '../cargo/ContainerLifecycle';
import { ANYWHERE, CargoWorld, footprintOf, type PlacementVerdict, type WorldContainer } from './CargoWorld';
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
  /**
   * The single sandbox container. With `world` given it is optional: when
   * present it starts locked on (or at `containerPlacement`) and is added to
   * the world.
   */
  container?: ContainerInstance;
  /** A populated cargo world (ship, quay, many containers). Default: open ground with just `container`. */
  world?: CargoWorld;
  /** Overrides the crane's installed anti-sway level (anti-sway is independently upgradeable). */
  antiSwayLevel?: AntiSwayLevel;
  /** Difficulty level (default: the unmodified, realistic simulation). */
  difficulty?: DifficultyId | DifficultyLevel;
  wind?: Partial<WindSettings>;
  /** Shift clock, light and weather (default: clear midday, wind left to `wind`). */
  environment?: Partial<EnvironmentOptions>;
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

/** Placement check of the landed, still-locked container (spec §12.4). */
export interface PlacementState {
  containerId: string;
  verdict: PlacementVerdict;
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
  /** Height of the hoisted body's underside (container, or bare spreader) above whatever is below it, m. */
  loadClearance: number;
  /** Height of the surface under the hoisted body, m. */
  supportHeight: number;
  /** Placement verdict while a locked container is landed; null otherwise. */
  placement: PlacementState | null;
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
  /** Container moving with the spreader (renderers draw it at containerPosition). */
  attachedContainerId: string | null;
  /** Container shown at containerPosition (the attached one, or the one under the spreader). */
  focusContainerId: string;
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
  attachedContainerId: b.attachedContainerId,
  focusContainerId: b.focusContainerId,
});

const DEFAULT_DRAG_COEFFICIENT = 1.2;
/** Standard spreader frame width, m. */
const SPREADER_WIDTH = 2.438;
/** Trolley/gantry speed above which a hoisted container counts as IN_TRANSIT, m/s. */
const TRANSIT_SPEED = 0.05;
/** Spreader telescope travel speed, m/s. */
const TELESCOPE_SPEED = 0.8;
/** Telescope length when nothing else is known (40 ft), m. */
const DEFAULT_TELESCOPE = 12.192;

/** Nominal telescopic spreader positions offered by the cab lever. */
export const SPREADER_LENGTH_BY_SIZE: Readonly<Record<ContainerSize, number>> = {
  '20ft': 6.058,
  '40ft': 12.192,
  '45ft': 13.716,
};
/** Side impacts slower than this are treated as rubbing, not collisions, m/s. */
const COLLISION_REPORT_SPEED = 0.12;

/**
 * Production crane simulation: trolley, gantry, hoist, cable, suspended
 * load, wind, anti-sway and the spreader working a cargo world of any
 * number of containers, advanced only by fixed steps.
 *
 * This is the same module every environment uses: the physics sandbox (one
 * container on open ground) and the ship berth (a vessel full of cargo) are
 * just different cargo worlds driving it (spec §32.3).
 */
export class CraneSimulation implements SteppableSimulation<CraneRenderState> {
  readonly dt = FIXED_DELTA_TIME;
  /** The crane as the simulation runs it: the fitted crane with the difficulty level applied. */
  config: CraneConfig;
  /** The crane as fitted (catalogue + upgrades), before the difficulty level. */
  private baseConfig: CraneConfig;
  private difficultyLevel: DifficultyLevel = REALISTIC;
  /** Anti-sway level asked for (installed, or the sandbox's override), before the difficulty floor. */
  private requestedAntiSway: AntiSwayLevel;
  readonly world: CargoWorld;
  readonly trolley: LinearDrive;
  readonly gantry: LinearDrive;
  readonly hoist: HoistDrive;
  readonly load: SuspendedLoad;
  readonly wind: WindSystem;
  readonly environment: EnvironmentSystem;
  readonly antiSway: AntiSwaySystem;
  readonly spreader: SpreaderSystem;
  /** Container locked to the spreader and hoisted with it. */
  private attachedId: string | null;
  /** Container the environment wants shown when nothing is under the spreader. */
  private focusId: string;
  /** Container currently shown in state.container (attached, under the spreader, or the focus). */
  private viewId: string;
  /** Container the twistlocks are turning into. */
  private lockingId: string | null = null;
  private spreaderLength: number;
  private telescopeTarget: number;
  /** A cab-lever selection overrides automatic preselection while the spreader is empty. */
  private manualSpreaderLength: number | null = null;
  private placement: PlacementState | null = null;
  private sideContactLastStep = false;
  private readonly filter: CommandFilter;
  private inputProvider: InputProvider = () => NEUTRAL_INPUT;
  /** Called after every fixed step (gameplay systems that advance with the physics clock). */
  onStep: ((dt: number) => void) | null = null;
  private readonly dragCoefficient: number;
  private readonly groundFriction: number;
  state!: CraneSimulationState;

  constructor(options: CraneSimulationOptions) {
    this.baseConfig = cloneCraneConfig(options.crane);
    if (options.difficulty) this.difficultyLevel = typeof options.difficulty === 'string' ? getDifficulty(options.difficulty) : options.difficulty;
    this.config = this.effectiveConfig();
    this.requestedAntiSway = options.antiSwayLevel ?? this.baseConfig.antiSwayLevel;
    this.dragCoefficient = options.dragCoefficient ?? DEFAULT_DRAG_COEFFICIENT;
    this.groundFriction = options.groundFriction ?? 0.5;
    this.filter = new CommandFilter(options.inputSlewRate ?? 6);
    this.world = options.world ?? new CargoWorld(options.groundHeight ?? 0);

    this.trolley = new LinearDrive(this.config.trolley, options.initialTrolleyPosition ?? 10);
    this.gantry = new LinearDrive(this.config.gantry, options.initialGantryPosition ?? 0);
    this.hoist = new HoistDrive(this.config.hoist, options.initialCableLength ?? 20);
    this.wind = new WindSystem();
    if (options.wind) this.wind.configure(options.wind);
    this.environment = new EnvironmentSystem(options.environment, this.config.structure.suspensionHeight, this.config.lighting);
    this.antiSway = new AntiSwaySystem(this.antiSwayWithFloor(this.requestedAntiSway), this.dt);

    const placement = options.containerPlacement;
    if (options.container) {
      const c = options.container;
      const lifecycle = placement ? new ContainerLifecycle(placement.state ?? 'CLEARED', 'GROUND') : new ContainerLifecycle('SUSPENDED', 'SPREADER');
      this.world.addContainer({ instance: c, lifecycle, position: vec3(), yaw: placement?.yaw ?? 0, attached: !placement });
      if (placement) this.restAt(this.world.get(c.containerId)!, placement);
      this.attachedId = placement ? null : c.containerId;
      this.focusId = c.containerId;
    } else {
      const first = this.world.containers.keys().next().value;
      if (first === undefined) throw new Error('CraneSimulation needs a container or a cargo world with containers');
      this.attachedId = null;
      this.focusId = first;
    }
    this.viewId = this.focusId;
    this.spreader = new SpreaderSystem(this.config.spreader, this.attachedId !== null);
    this.spreaderLength = this.telescopeTarget = this.telescopeLengthFor(this.focus.instance);
    this.load = new SuspendedLoad(this.bodyProperties(), this.cableProperties(), vec3());
    this.hangAtRest(this.hoist.state.cableLength);
  }

  // ---------------------------------------------------------------------------
  // Containers
  // ---------------------------------------------------------------------------

  private get focus(): WorldContainer {
    return this.world.get(this.attachedId ?? this.focusId) ?? this.world.containers.values().next().value!;
  }

  private get view(): WorldContainer {
    return this.world.get(this.attachedId ?? this.viewId) ?? this.focus;
  }

  /** The container locked on, or else the one the environment is focused on. */
  get container(): ContainerInstance {
    return this.focus.instance;
  }

  get lifecycle(): ContainerLifecycle {
    return this.focus.lifecycle;
  }

  get isAttached(): boolean {
    return this.attachedId !== null;
  }

  get attachedContainerId(): string | null {
    return this.attachedId;
  }

  /** Show this container when the spreader is not over one (e.g. the current job). */
  setFocus(id: string): void {
    if (this.world.get(id)) this.focusId = id;
  }

  private restAt(c: WorldContainer, p: { x: number; z: number; yaw?: number }): void {
    c.position = vec3(p.x, this.world.floorHeight + c.instance.type.dimensions.height / 2, p.z);
    c.yaw = p.yaw ?? 0;
    this.world.touch();
  }

  private telescopeLengthFor(container: ContainerInstance): number {
    const fits = this.config.spreader.compatibleSizes.includes(container.type.size);
    return fits ? container.type.dimensions.length : this.spreaderLength ?? DEFAULT_TELESCOPE;
  }

  // ---------------------------------------------------------------------------
  // Configuration (all live-editable; spec §32.2)
  // ---------------------------------------------------------------------------

  setInputProvider(provider: InputProvider): void {
    this.inputProvider = provider;
  }

  /** Apply a new crane configuration without resetting motion (an upgrade changes the actual simulation). */
  setCraneConfig(config: CraneConfig, applyInstalledAntiSway = true): void {
    this.baseConfig = cloneCraneConfig(config);
    this.applyConfig();
    if (applyInstalledAntiSway) this.setAntiSwayLevel(this.baseConfig.antiSwayLevel);
  }

  /** Change the difficulty level live (applies to the next step). */
  setDifficulty(difficulty: DifficultyId | DifficultyLevel): void {
    this.difficultyLevel = typeof difficulty === 'string' ? getDifficulty(difficulty) : difficulty;
    this.applyConfig();
    this.antiSway.setLevel(this.antiSwayWithFloor(this.requestedAntiSway));
  }

  get difficulty(): DifficultyLevel {
    return this.difficultyLevel;
  }

  /** The fitted crane with the difficulty level's twistlock tolerance applied. */
  private effectiveConfig(): CraneConfig {
    const c = cloneCraneConfig(this.baseConfig);
    c.spreader.alignmentTolerance *= this.difficultyLevel.alignmentToleranceScale;
    c.antiSwayLevel = this.antiSwayWithFloor(c.antiSwayLevel);
    return c;
  }

  private antiSwayWithFloor(level: AntiSwayLevel): AntiSwayLevel {
    return Math.max(level, Math.min(4, this.difficultyLevel.minAntiSway)) as AntiSwayLevel;
  }

  private applyConfig(): void {
    this.config = this.effectiveConfig();
    this.trolley.config = this.config.trolley;
    this.gantry.config = this.config.gantry;
    this.hoist.config = this.config.hoist;
    this.load.cable = this.cableProperties();
    this.spreader.config = this.config.spreader;
    this.load.properties = this.bodyProperties();
  }

  setAntiSwayLevel(level: AntiSwayLevel): void {
    this.requestedAntiSway = level;
    this.antiSway.setLevel(this.antiSwayWithFloor(level));
  }

  /**
   * Wind velocity the hoisted load feels at a height: the real wind field
   * with the difficulty level's scaling (gusts scaled about the mean, then
   * the whole by √windForceScale since drag goes with v²). Hard: unchanged.
   */
  private windOnLoad(height: number): Vec3 {
    const v = this.wind.velocityAt(height);
    const d = this.difficultyLevel;
    if (d.windForceScale === 1 && d.gustScale === 1) return v;
    const speed = this.wind.state.speed;
    const mean = this.wind.settings.meanSpeed;
    const gusted = speed > 1e-9 ? Math.max(0, mean + (speed - mean) * d.gustScale) / speed : 1;
    const k = gusted * Math.sqrt(Math.max(0, d.windForceScale));
    return vec3(v.x * k, v.y * k, v.z * k);
  }

  /** Difficulty assist: extra damping of the load's horizontal swing relative to the trolley. */
  private dampSwing(dt: number): void {
    const c = this.difficultyLevel.swingDamping;
    const s = this.load.state;
    if (c <= 0 || s.contact === 'GROUNDED') return;
    const k = Math.exp(-c * dt);
    const vx = this.trolley.state.velocity;
    const vz = this.gantry.state.velocity;
    this.load.state = { ...s, velocity: vec3(vx + (s.velocity.x - vx) * k, s.velocity.y, vz + (s.velocity.z - vz) * k) };
  }

  /** Set the telescopic spreader length from the cab lever (20/40/45 ft or metres). */
  setSpreaderLength(length: number | ContainerSize): boolean {
    if (this.attachedId !== null || this.spreader.transitioning) return false;
    const size = typeof length === 'string' ? length : (Object.keys(SPREADER_LENGTH_BY_SIZE) as ContainerSize[]).find((s) => Math.abs(SPREADER_LENGTH_BY_SIZE[s] - length) < 0.03);
    if (!size || !this.config.spreader.compatibleSizes.includes(size)) return false;
    this.manualSpreaderLength = SPREADER_LENGTH_BY_SIZE[size];
    this.telescopeTarget = this.manualSpreaderLength;
    return true;
  }

  /** Sandbox: swap the focused container's type, mass or ID in place. */
  setContainer(container: ContainerInstance): void {
    const f = this.focus;
    const oldId = f.instance.containerId;
    this.world.removeContainer(oldId);
    f.instance = container;
    this.world.addContainer(f);
    if (this.attachedId === oldId) this.attachedId = container.containerId;
    if (this.focusId === oldId) this.focusId = container.containerId;
    if (this.viewId === oldId) this.viewId = container.containerId;
    if (!f.attached) {
      this.manualSpreaderLength = null;
      this.spreaderLength = this.telescopeTarget = this.telescopeLengthFor(container);
      f.position = { ...f.position, y: this.world.floorHeight + container.type.dimensions.height / 2 };
    }
    this.load.properties = this.bodyProperties();
  }

  /** Reset: the focused container is locked on and the load hangs still (the Stage 1 starting condition). */
  resetAttached(cableLength: number): void {
    const f = this.focus;
    f.attached = true;
    f.lifecycle = new ContainerLifecycle('SUSPENDED', 'SPREADER');
    f.lifecycle.setSpreaderConnection('CONNECTED');
    this.attachedId = f.instance.containerId;
    this.lockingId = null;
    this.placement = null;
    this.manualSpreaderLength = null;
    this.spreader.reset(true);
    this.spreaderLength = this.telescopeTarget = this.telescopeLengthFor(f.instance);
    this.load.properties = this.bodyProperties();
    this.world.touch();
    this.hangAtRest(cableLength);
  }

  /** Reset: the focused container rests on the ground and the empty spreader hangs still above the trolley. */
  resetOnGround(placement: ContainerPlacement, cableLength: number): void {
    const f = this.focus;
    f.attached = false;
    f.lifecycle = new ContainerLifecycle(placement.state ?? 'CLEARED', 'GROUND');
    this.attachedId = null;
    this.lockingId = null;
    this.placement = null;
    this.manualSpreaderLength = null;
    this.spreader.reset(false);
    this.spreaderLength = this.telescopeTarget = this.telescopeLengthFor(f.instance);
    this.load.properties = this.bodyProperties();
    this.restAt(f, placement);
    this.hangAtRest(cableLength);
  }

  /** Lashing crew stand-in for the sandbox: clear a SECURED container for lifting. */
  clearLashings(): boolean {
    const l = this.focus.lifecycle;
    if (l.state !== 'SECURED') return false;
    l.transition('UNLASHING');
    l.transition('CLEARED');
    return true;
  }

  /** Spreader events (landing, locking, refusals, collisions…) since the last call. */
  drainEvents(): SpreaderEvent[] {
    return this.spreader.drainEvents();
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
    // Do not let the load start inside whatever is below it.
    const dims = this.load.properties.dimensions;
    const support = this.world.supportBelow(footprintOf(this.load.state.position, 0, dims), Infinity, this.attachedId);
    const minY = support.height + dims.height / 2;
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
    const filtered = this.filter.apply(this.inputProvider(time), dt);
    const expo = this.difficultyLevel.inputExpo;
    const input =
      expo > 0
        ? { ...filtered, trolleyHorizontal: applyExpo(filtered.trolleyHorizontal, expo), trolleyVertical: applyExpo(filtered.trolleyVertical, expo), hoist: applyExpo(filtered.hoist, expo) }
        : filtered;
    const eStop = input.emergencyStop;

    // 2. Environment: shift clock, light and weather (which sets the wind field), then gusts.
    this.environment.observeCrane(prev.gantry.position, prev.trolley.position);
    this.environment.step(dt, this.wind);
    this.wind.step(dt);

    // 3. Anti-sway controller: turns operator commands into drive speed
    //    references using the swing state at the start of this step.
    const L = prev.cable.pendulumLength;
    const windAtLoad = this.windOnLoad(prev.load.position.y);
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

    // 6. Cable + suspended body: lands on whatever is below it (ground, hatch
    //    covers, other containers) and is stopped by anything beside it.
    const dims = this.load.properties.dimensions;
    const prevBottom = prev.load.position.y - dims.height / 2;
    const support = this.world.supportBelow(footprintOf(prev.load.position, prev.load.yaw, dims), prevBottom, this.attachedId);
    this.load.step({
      dt,
      suspension: {
        position: this.suspensionPoint(),
        velocity: vec3(this.trolley.state.velocity, 0, this.gantry.state.velocity),
        acceleration: vec3(this.trolley.state.acceleration, 0, this.gantry.state.acceleration),
      },
      effectiveLength: this.hoist.state.cableLength + this.attachmentOffset(),
      lengthRate: this.hoist.state.cableVelocity,
      wind: windAtLoad,
      ground: { height: support.height, frictionCoefficient: this.groundFriction },
      guide: this.landingGuide(prev),
    });
    this.dampSwing(dt);
    this.resolveSideContact();

    // 7. Spreader telescope, landing pins, alignment, twistlocks, container connection.
    this.stepTelescope(dt);
    this.stepSpreader(input, prev, dt);

    this.refreshState(input, antiSway, time, prev.stepCount + 1);
    this.onStep?.(dt);
  }

  /** Push the hoisted body out of anything it has swung or driven into (inelastic side contact). */
  private resolveSideContact(): void {
    const s = this.load.state;
    const dims = this.load.properties.dimensions;
    const bottom = s.position.y - dims.height / 2;
    const hit = this.world.sideContact(footprintOf(s.position, s.yaw, dims), bottom, bottom + dims.height, this.attachedId);
    if (!hit) {
      this.sideContactLastStep = false;
      return;
    }
    const vn = s.velocity.x * hit.nx + s.velocity.z * hit.nz;
    const velocity = vn < 0 ? vec3(s.velocity.x - hit.nx * vn, s.velocity.y, s.velocity.z - hit.nz * vn) : s.velocity;
    this.load.state = { ...s, position: vec3(s.position.x + hit.pushX, s.position.y, s.position.z + hit.pushZ), velocity };
    const impact = Math.max(0, -vn);
    if (!this.sideContactLastStep && impact > COLLISION_REPORT_SPEED) {
      const attached = this.attachedId ? this.world.get(this.attachedId) : undefined;
      attached?.lifecycle.recordLanding(impact);
      if (hit.hitContainerId) this.world.get(hit.hitContainerId)?.lifecycle.recordLanding(impact);
      this.spreader.emit({ type: 'COLLISION', containerId: this.attachedId, impactSpeed: impact, hitContainerId: hit.hitContainerId, hitStatic: hit.hitStaticId });
    }
    this.sideContactLastStep = true;
  }

  /** Spreader footprint for container lookups (the bare spreader frame at its current telescope length). */
  private spreaderFootprint(position: Vec3, yaw: number, length = this.spreaderLength) {
    return footprintOf(position, yaw, { length, width: SPREADER_WIDTH });
  }

  /** The resting container under the empty spreader, if any. */
  private targetBelow(): WorldContainer | null {
    if (this.attachedId) return null;
    const s = this.load.state;
    const bottom = s.position.y - this.load.properties.dimensions.height / 2;
    return this.world.containerBelow(this.spreaderFootprint(s.position, s.yaw), bottom, null);
  }

  /** The empty spreader telescopes to the length of the container below it (crane management preselect). */
  private stepTelescope(dt: number): void {
    if (this.attachedId) return;
    const s = this.load.state;
    const bottom = s.position.y - this.load.properties.dimensions.height / 2;
    // Preselect from the box right under the spreader's centre, so a 20 ft box beside a taller neighbour still gets the 20 ft setting.
    if (this.manualSpreaderLength !== null) this.telescopeTarget = this.manualSpreaderLength;
    else {
      const below = this.world.containerUnderPoint(s.position, bottom, null) ?? this.world.containerBelow(this.spreaderFootprint(s.position, s.yaw, DEFAULT_TELESCOPE), bottom, null);
      if (below && this.config.spreader.compatibleSizes.includes(below.instance.type.size)) this.telescopeTarget = below.instance.type.dimensions.length;
    }
    // Telescoping only while clear of the roof: the end beams cannot slide while seated.
    if (this.spreaderLength === this.telescopeTarget || s.contact === 'GROUNDED') return;
    const d = this.telescopeTarget - this.spreaderLength;
    const stepLen = TELESCOPE_SPEED * dt;
    this.spreaderLength = Math.abs(d) <= stepLen ? this.telescopeTarget : this.spreaderLength + Math.sign(d) * stepLen;
    this.load.properties = this.bodyProperties();
  }

  private alignmentWith(target: WorldContainer | null): SpreaderAlignment | null {
    if (!target) return null;
    const s = this.load.state;
    return computeAlignment(this.config.spreader, s.position, s.yaw, target.position, target.yaw, target.instance.type.dimensions);
  }

  /** The empty spreader is sitting on this container's roof. */
  private seatedOn(target: WorldContainer | null): boolean {
    if (!target || this.attachedId || this.load.state.contact !== 'GROUNDED') return false;
    const roof = target.position.y + target.instance.type.dimensions.height / 2;
    const bottom = this.load.state.position.y - this.load.properties.dimensions.height / 2;
    return Math.abs(bottom - roof) < 0.02;
  }

  private landingGuide(prev: CraneSimulationState) {
    if (!prev.spreader.landed) return undefined;
    if (this.attachedId) {
      // Stacking cones / cell guides seat a landed container onto a valid position.
      const c = this.world.get(this.attachedId)!;
      const s = this.load.state;
      const seat = this.world.rules.seatingTarget?.(c, { position: s.position, yaw: s.yaw });
      return seat ? { x: seat.x, z: seat.z, yaw: seat.yaw, maxSpeed: 0.1 * this.difficultyLevel.guideSpeedScale } : undefined;
    }
    const a = prev.spreader.alignment;
    const target = this.world.get(prev.container.id);
    if (!a || !target || target.attached || !a.inCapture || a.cornerError < 1e-4) return undefined;
    return { x: target.position.x, z: target.position.z, yaw: this.load.state.yaw - a.yawError, maxSpeed: (this.config.spreader.alignmentAssist ? 0.25 : 0.1) * this.difficultyLevel.guideSpeedScale };
  }

  /** Landing pins: the spreader is sitting on a container roof, or the locked-on container is landed. */
  private landingPinsMade(target: WorldContainer | null): boolean {
    if (!this.attachedId) return this.seatedOn(target);
    const weight = this.load.properties.mass * GRAVITY;
    return this.load.state.contact === 'GROUNDED' && this.load.state.cableTension < 0.5 * weight;
  }

  private stepSpreader(input: CraneInput, prev: CraneSimulationState, dt: number): void {
    const target = this.lockingId ? (this.world.get(this.lockingId) ?? null) : this.targetBelow();
    const attached = this.attachedId ? this.world.get(this.attachedId)! : null;
    const landed = this.landingPinsMade(target);
    const alignment = attached ? null : this.alignmentWith(target);
    this.viewId = attached?.instance.containerId ?? target?.instance.containerId ?? this.focusId;

    if (landed && !prev.spreader.landed && !attached) {
      this.spreader.emit({ type: 'LANDED', onContainer: true, impactSpeed: this.load.state.lastImpactSpeed });
    }

    // Placement check while a locked-on container stands landed after a lift (spec §12.4).
    this.placement = null;
    if (attached && landed && attached.lifecycle.state === 'PLACED') {
      const s = this.load.state;
      const verdict = this.world.rules.validatePlacement?.(attached, { position: s.position, yaw: s.yaw }) ?? ANYWHERE;
      this.placement = { containerId: attached.instance.containerId, verdict };
    }

    const subject = attached ?? target;
    const result = this.spreader.step({
      dt,
      lockRequested: input.spreaderLock,
      unlockRequested: input.spreaderUnlock,
      emergencyStop: input.emergencyStop,
      landed,
      alignment,
      containerId: attached ? attached.instance.containerId : target && alignment?.overContainer ? target.instance.containerId : null,
      containerSize: subject?.instance.type.size ?? null,
      containerHookable: target ? isHookable(target.lifecycle.state) : false,
      telescopeReady: target ? Math.abs(this.spreaderLength - target.instance.type.dimensions.length) < 0.02 : true,
      loadOnTop: input.spreaderLock && target ? this.world.hasLoadOnTop(target) : false,
      placementInvalid: !!this.placement && !this.placement.verdict.ok,
    });
    if (input.spreaderUnlock && this.placement && !this.placement.verdict.ok && this.spreader.state.lastRefusal === 'INVALID_PLACEMENT') {
      this.spreader.emit({ type: 'PLACEMENT_REJECTED', containerId: this.placement.containerId, reason: this.placement.verdict.reason ?? 'Invalid placement' });
    }

    const t = this.spreader.state.twistlockState;
    if (t === 'LOCKING' && !this.lockingId && target) {
      this.lockingId = target.instance.containerId;
      target.lifecycle.transition('HOOKING');
      target.lifecycle.setSpreaderConnection('LOCKING');
    }
    if (result.aborted && this.lockingId) {
      const l = this.world.get(this.lockingId)!.lifecycle;
      l.transition(l.record.restingState);
      l.setSpreaderConnection('DISCONNECTED');
      this.lockingId = null;
    }
    if (result.connected && this.lockingId) this.attachContainer(this.lockingId);
    const now = this.attachedId ? this.world.get(this.attachedId)! : null;
    if (now) {
      if (t === 'UNLOCKING') now.lifecycle.setSpreaderConnection('UNLOCKING');
      if (t === 'LOCKED') now.lifecycle.setSpreaderConnection('CONNECTED');
    }
    if (result.released) this.releaseContainer();

    // Hoisted-container lifecycle: lift-off, transit and placement.
    const held = this.attachedId ? this.world.get(this.attachedId)! : null;
    if (held && t !== 'UNLOCKING') {
      const life = held.lifecycle;
      const id = held.instance.containerId;
      const grounded = this.load.state.contact === 'GROUNDED';
      const moving = Math.abs(this.trolley.state.velocity) > TRANSIT_SPEED || Math.abs(this.gantry.state.velocity) > TRANSIT_SPEED;
      const s = life.state;
      if (!grounded && (s === 'HOOKED' || s === 'PLACED')) {
        life.transition('SUSPENDED');
        life.setLocation('SPREADER');
        if (s === 'HOOKED') this.world.rules.onLifted?.(held);
        this.spreader.emit({ type: 'LIFTED', containerId: id });
      }
      if (!grounded && (life.state === 'SUSPENDED' || life.state === 'IN_TRANSIT')) {
        life.transition(moving ? 'IN_TRANSIT' : 'SUSPENDED');
      }
      if (grounded && (s === 'SUSPENDED' || s === 'IN_TRANSIT')) {
        const impact = this.load.state.lastImpactSpeed;
        life.transition('PLACED');
        life.recordLanding(impact);
        this.spreader.emit({ type: 'PLACED', containerId: id, impactSpeed: impact });
      }
    }
  }

  /** Twistlocks locked: the container becomes part of the hoisted body (no teleport: poses coincide). */
  private attachContainer(id: string): void {
    const c = this.world.get(id)!;
    const dims = c.instance.type.dimensions;
    const sh = this.config.structure.spreaderHeight;
    c.attached = true;
    this.attachedId = id;
    this.focusId = id;
    this.lockingId = null;
    this.manualSpreaderLength = null;
    this.spreaderLength = this.telescopeTarget = this.telescopeLengthFor(c.instance);
    const s = this.load.state;
    const below = vec3(s.position.x, s.position.y - sh / 2 - dims.height / 2, s.position.z);
    this.load.properties = this.bodyProperties();
    this.load.state = { ...s, position: below };
    c.lifecycle.transition('HOOKED');
    c.lifecycle.setSpreaderConnection('CONNECTED');
    this.world.touch();
  }

  /** Twistlocks open: the container stays where it was placed and the spreader hangs on its own. */
  private releaseContainer(): void {
    const c = this.world.get(this.attachedId!)!;
    const dims = c.instance.type.dimensions;
    const sh = this.config.structure.spreaderHeight;
    const s = this.load.state;
    const pose = { position: clone(s.position), yaw: s.yaw };
    const placedAfterLift = c.lifecycle.state !== 'HOOKED';
    const verdict = placedAfterLift ? (this.placement?.verdict ?? this.world.rules.validatePlacement?.(c, pose) ?? ANYWHERE) : null;
    c.position = pose.position;
    c.yaw = pose.yaw;
    c.attached = false;
    this.attachedId = null;
    this.placement = null;
    this.manualSpreaderLength = null;
    this.load.properties = this.bodyProperties();
    this.load.state = { ...s, position: vec3(s.position.x, s.position.y + dims.height / 2 + sh / 2, s.position.z) };
    c.lifecycle.transition(placedAfterLift ? 'RELEASED' : c.lifecycle.record.restingState);
    c.lifecycle.setSpreaderConnection('DISCONNECTED');
    if (verdict) {
      c.lifecycle.setLocation(verdict.location);
      this.world.rules.onReleased?.(c, verdict);
    }
    this.world.touch();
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
      attachedContainerId: this.attachedId,
      focusContainerId: s.container.id,
    };
  }

  // ---------------------------------------------------------------------------

  /** Distance from the rope's end (spreader top) to the load's centre of mass, m. */
  attachmentOffset(): number {
    const sh = this.config.structure.spreaderHeight;
    const a = this.attachedId ? this.world.get(this.attachedId) : null;
    return a ? sh + a.instance.type.dimensions.height / 2 : sh / 2;
  }

  private suspensionPoint(): Vec3 {
    return vec3(this.trolley.state.position, this.config.structure.suspensionHeight, this.gantry.state.position);
  }

  private bodyProperties() {
    const a = this.attachedId ? this.world.get(this.attachedId) : null;
    if (!a) {
      return {
        mass: this.config.structure.spreaderMass,
        dimensions: { length: this.spreaderLength, width: SPREADER_WIDTH, height: this.config.structure.spreaderHeight },
        dragCoefficient: this.dragCoefficient,
        centreOfPressureOffset: 0,
      };
    }
    return {
      mass: this.config.structure.spreaderMass + a.instance.grossMass,
      dimensions: a.instance.type.dimensions,
      dragCoefficient: this.dragCoefficient,
      centreOfPressureOffset: a.instance.centreOfPressureOffset,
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
    const attachedC = this.attachedId ? this.world.get(this.attachedId)! : null;
    const view = this.view;
    const bodyDims = this.load.properties.dimensions;
    const spreaderOffset = attachedC ? rotateVec(load.rotation, vec3(0, attachedC.instance.type.dimensions.height / 2 + this.config.structure.spreaderHeight / 2, 0)) : vec3();
    const target = attachedC ? null : this.lockingId ? (this.world.get(this.lockingId) ?? null) : this.targetBelow();
    const landed = this.landingPinsMade(target);
    const mech = this.spreader.state;
    const bottom = load.position.y - bodyDims.height / 2;
    const support = this.world.supportBelow(footprintOf(load.position, load.yaw, bodyDims), bottom, this.attachedId);
    const viewAttached = view.attached;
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
        connectedContainerId: this.attachedId,
        connectionState: attachedC ? 'CONNECTED' : 'DISCONNECTED',
        landed,
        alignment: this.alignmentWith(target),
        length: this.spreaderLength,
        hoistInhibited: this.spreader.transitioning,
        lastRefusal: mech.lastRefusal,
      },
      container: {
        id: view.instance.containerId,
        record: view.lifecycle.snapshot(),
        position: viewAttached ? clone(load.position) : clone(view.position),
        rotation: viewAttached ? { ...load.rotation } : fromAxisAngle({ x: 0, y: 1, z: 0 }, view.yaw),
        attached: viewAttached,
      },
      wind: { ...this.wind.state, velocityAtLoad: this.wind.velocityAt(load.position.y) },
      antiSway,
      loadClearance: bottom - support.height,
      supportHeight: support.height,
      placement: this.placement,
    };
  }
}

/** Convenience for tests and tools: the static tension of a hanging load, N. */
export const staticTension = (sim: CraneSimulation): number => sim.load.properties.mass * GRAVITY;
