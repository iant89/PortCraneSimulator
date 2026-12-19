import type { Vec3 } from '../../engine/math/vec3';
import { wrapHalfTurn, type SpreaderEvent } from '../spreader/SpreaderSystem';
import type { CraneConfig } from '../crane/CraneConfig';
import type { CraneSimulation } from '../simulation/CraneSimulation';
import {
  CargoWorld,
  footprintOf,
  footprintOverlap,
  pointFootprintDistance,
  type CargoWorldRules,
  type PlacementGuide,
  type PlacementVerdict,
  type Pose,
  type SeatingTarget,
  type WorldContainer,
  type ApproachTarget,
} from '../simulation/CargoWorld';
import { ContainerLifecycle, HARD_LANDING_SPEED, type ContainerLifecycleState, type DamageCondition } from './ContainerLifecycle';
import { lengthUnits, type ContainerSize } from './ContainerTypes';
import { CargoDependencySystem } from './CargoDependencySystem';
import { CargoManifestSystem, type ManifestEntry } from './CargoManifestSystem';
import type { PortCallPlan } from './CargoGenerator';
import { HatchCoverSystem } from './HatchCovers';
import { Stowage } from './Stowage';
import { BAY_PITCH, formatSlot, sameSlot, VesselGeometry, type SlotRef, type VesselPlacement } from './Vessel';
import { DeckLayout } from '../crew/DeckLayout';
import { groundCrewConfig, type GroundCrewConfig, type GroundCrewOverrides } from '../crew/GroundCrewConfig';
import { GroundCrewSystem, SIGNAL_TEXT, type CrewMember, type CrewSignal, type CrewStep, type WorkOrder } from '../crew/GroundCrewSystem';
import { LashingSystem, type Restraint } from '../lashing/LashingSystem';
import { SafetySystem, VIOLATION_LABEL, type SafetyViolation } from '../safety/SafetySystem';
import { truckConfig, type TruckConfig, type TruckOverrides } from '../trucks/TruckConfig';
import { TruckSystem, type Truck, type TruckEvent } from '../trucks/TruckSystem';
import { buildTurnaroundReport, type TurnaroundReport } from './TurnaroundReport';
import { usd } from '../career/money';

/**
 * Crane management system for a port call (spec §12.3, §26): owns the
 * manifest, the bay plan and the dependency graph, decides which container
 * the crane works next, and validates every placement. It is the cargo
 * world's rule set, so the crane simulation consults it when the spreader
 * lifts, lands and releases containers.
 *
 * Stage 4: the ground crew does the lashing and the hatch covers. The CMS
 * issues work orders (unlash or secure one face of a container, knock off or
 * fit hatch cleats, run the hatch hydraulics) to the crew system; lashers
 * walk to the work and release or fit each restraint the lashing system
 * models. A container is cleared for lifting only when every restraint a
 * lasher handles is off and nobody is left in its lift zone. The signalman
 * signals the operator, and the safety system records unsafe operation.
 *
 * Stage 5: quay trucks. The CMS dispatches empty trucks to the crane for
 * discharge and brings each export from the terminal yard on a truck. A
 * discharged box must be set on a parked truck's chassis cones; the driver
 * locks the chassis twistlocks once the spreader is clear and drives off.
 * An export truck parks under its bay, the driver unlocks the box, and the
 * truck leaves once the crane has lifted it clear.
 */

export type OperationsPhase = 'DISCHARGE' | 'LOAD' | 'COMPLETE';

/**
 * Facts about the operator's work that the career system pays for or
 * charges for (spec §23). The CMS sees the crane, the cargo and the crew, so
 * it is the one place that knows a move was finished, how well it was set
 * down and what went wrong on the way.
 */
export type OperationsRecord =
  | {
      type: 'MOVE';
      containerId: string;
      direction: 'IMPORT' | 'EXPORT';
      size: ContainerSize;
      grossMass: number;
      /** Where it went: a truck chassis, a hold cell or a deck stack. */
      to: 'TRUCK' | 'HOLD' | 'DECK';
      /** Horizontal distance from the target centre when it first touched down, m (null if not measured). */
      landingError: number | null;
      /** Vertical speed at the final touchdown, m/s. */
      landingSpeed: number;
      /** Side contacts while it was on the hook, and the hardest one, m/s. */
      collisions: number;
      worstCollision: number;
    }
  | { type: 'DAMAGE'; containerId: string; impactSpeed: number; cause: 'LANDING' | 'COLLISION' }
  | { type: 'COLLISION'; containerId: string | null; impactSpeed: number; hit: string | null }
  | { type: 'VIOLATION'; violation: SafetyViolation }
  | { type: 'OVERLOAD'; containerId: string | null }
  | { type: 'CALL_COMPLETE'; report: TurnaroundReport };

interface MoveTrack {
  containerId: string;
  collisions: number;
  worstCollision: number;
  landingSpeed: number;
  landingError: number | null;
  measuring: boolean;
}

export interface OperationsEvent {
  text: string;
  level: 'info' | 'ok' | 'warn';
  from?: 'CMS' | 'CREW' | 'SAFETY' | 'TRUCK';
}

/** The crane's current assignment, as shown to the operator. */
export interface CraneJob {
  kind: 'DISCHARGE' | 'LOAD' | 'HATCH' | 'NONE';
  containerId: string | null;
  /** Where to pick up. */
  from: string | null;
  /** Where to put it. */
  to: string | null;
  /** Assigned stowage position for a load job. */
  targetSlot: SlotRef | null;
  status: string;
}

/** What the CMS sees of the crane each step (for crew safety and signals). */
export interface CraneView {
  time: number;
  attachedId: string | null;
  /** Hoisted body (container, or bare spreader) centre, m. */
  loadCentre: Vec3;
  loadYaw: number;
  loadDims: { length: number; width: number; height: number };
  /** Hoisted body clear of any support. */
  airborne: boolean;
  spreaderLanded: boolean;
  /** Fastest drive (trolley, gantry, hoist), m/s. */
  driveSpeed: number;
  descending: boolean;
  loadClearance: number;
  /** Container under the spreader when nothing is attached. */
  targetId: string | null;
}

/**
 * How far a port call has got, as stored in a save (spec §27 SaveSystem:
 * current operation state). It is a checkpoint of finished moves: every
 * import that reached a truck and every export set into its stowage
 * position. On resume the ship is regenerated from its seed and these moves
 * are put back, so the same ship comes alongside with the same cargo left
 * to work. Work that was in progress (a box on the hook, lashings half off,
 * a hatch cover open) starts again from its resting state: the crew relashes
 * nothing, but redoes unfinished unlashing, and covers start closed.
 */
export interface CallProgress {
  /** Shift time, s. */
  time: number;
  timeline: { startedAt: number; dischargeDoneAt: number | null; loadDoneAt: number | null };
  counters: { crewOrders: number; hatchCycles: number; collisions: number };
  /** Imports handed to a truck: when, and where they went. */
  discharged: Array<{ id: string; at: number; quay: string | null }>;
  /** Exports set into their stowage position. */
  loaded: Array<{ id: string; at: number }>;
  /** Containers with landing or impact damage so far. */
  damage: Array<{ id: string } & DamageCondition>;
  /** Safety record so far (warnings and fines already charged). */
  violations: Array<Omit<SafetyViolation, 'id'>>;
}

/** Lifecycle paths a finished move took, replayed through the state machine on resume. */
const DISCHARGED_PATH: readonly ContainerLifecycleState[] = ['UNLASHING', 'CLEARED', 'HOOKING', 'HOOKED', 'SUSPENDED', 'PLACED', 'RELEASED', 'ON_TRUCK'];
const LOADED_PATH: readonly ContainerLifecycleState[] = ['BEING_LOADED', 'HOOKING', 'HOOKED', 'SUSPENDED', 'PLACED', 'RELEASED', 'POSITIONED', 'SECURING', 'FULLY_SECURED'];

/** Hatch procedure in progress for a bay. */
export type HatchProcedure = 'OPEN' | 'CLOSE';

/** Quay apron surface and edge, m. */
export const QUAY_EDGE_X = 18;
export const QUAY_TOP_Y = 0;
/** Where the ship lies: port side against the fenders. */
export const BERTH_PLACEMENT: VesselPlacement = { portSideX: QUAY_EDGE_X + 1.5, cargoCentreZ: 0 };

/** Placement tolerances: cones and cell guides take up only a few centimetres. */
const SLOT_TOLERANCE = 0.12;
const SLOT_YAW_TOLERANCE = (2.5 * Math.PI) / 180;
const SEAT_CAPTURE = 0.35;
/** Chassis cones: how far off the chassis centre a box may stand, m, and its yaw limit. */
const CHASSIS_TOLERANCE = 0.1;
const CHASSIS_YAW_TOLERANCE = (2.5 * Math.PI) / 180;
const LEVEL_TOLERANCE = 0.06;
/** How long the landed signal stays up, s. */
const LANDED_SIGNAL_TIME = 3;
/** Load clearance below which the signalman calls for a slow lowering, m. */
const SLOW_LOWER_HEIGHT = 3;

/** Height of a crew member, m. */
const CREW_HEIGHT = 1.8;

const bayLabel = (bayIndex: number) => String(4 * bayIndex + 2).padStart(2, '0');

export class ShipOperations implements CargoWorldRules {
  readonly geometry: VesselGeometry;
  readonly stowage: Stowage;
  readonly deps: CargoDependencySystem;
  readonly manifest: CargoManifestSystem;
  readonly world: CargoWorld;
  readonly crewConfig: GroundCrewConfig;
  readonly layout: DeckLayout;
  readonly lashing: LashingSystem;
  readonly hatches: HatchCoverSystem;
  readonly crew: GroundCrewSystem;
  readonly safety: SafetySystem;
  readonly truckConfig: TruckConfig;
  readonly trucks: TruckSystem;
  phase: OperationsPhase = 'DISCHARGE';
  /** Crane-side position for job selection (gantry z), m. */
  craneZ = 0;
  time = 0;
  /** Imports the crane cannot handle (e.g. over the crane's rated capacity). */
  readonly skipped = new Map<string, string>();
  /** When the call started, finished discharging and finished loading (shift time, s). */
  readonly timeline: { startedAt: number; dischargeDoneAt: number | null; loadDoneAt: number | null } = { startedAt: 0, dischargeDoneAt: null, loadDoneAt: null };
  /** Work done during the call: crew work orders finished, hatch openings and closings, load collisions. */
  readonly counters = { crewOrders: 0, hatchCycles: 0, collisions: 0 };
  /** Completion verification and statistics, once the call is complete (spec §26 steps 34–37). */
  report: TurnaroundReport | null = null;
  /** Current hand signal from the signalman. */
  signal: CrewSignal = 'NONE';
  view: CraneView | null = null;
  private readonly events: OperationsEvent[] = [];
  /** Exports called forward on trucks, oldest first; the first is the crane's load job. */
  private readonly exportQueue: string[] = [];
  /** Exports still in the terminal yard (not yet on a truck). */
  private readonly yard = new Map<string, WorldContainer>();
  private readonly hatchProcedures = new Map<number, HatchProcedure>();
  private landedAt = -Infinity;
  private stopSince: number | null = null;
  private stopViolated = false;
  private readonly underLoad = new Set<string>();
  private readonly recordListeners = new Set<(r: OperationsRecord) => void>();
  private move: MoveTrack | null = null;
  private overloaded = false;
  private readonly damaged = new Set<string>();
  /** Containers whose move has been recorded (paid), so a checkpoint never counts one twice. */
  private readonly moved = new Set<string>();
  /** Set while the constructor runs, so a resumed call cannot complete before anyone listens. */
  private constructing = true;
  /** Why a saved checkpoint could not be applied (the call then starts from the beginning), or null. */
  readonly resumeRejected: string | null = null;
  /** A saved checkpoint was applied. */
  readonly resumed: boolean = false;

  constructor(
    readonly plan: PortCallPlan,
    public crane: CraneConfig,
    crew: GroundCrewOverrides = {},
    trucks: TruckOverrides = {},
    resume: CallProgress | null = null,
  ) {
    this.crewConfig = groundCrewConfig(crew);
    this.truckConfig = truckConfig(trucks);
    this.geometry = new VesselGeometry(plan.vessel, BERTH_PLACEMENT);
    this.stowage = new Stowage(this.geometry);
    this.deps = new CargoDependencySystem(this.geometry, this.stowage);
    this.manifest = new CargoManifestSystem(plan.vessel, plan.identity, plan.port, plan.rotation);
    this.world = new CargoWorld(-25);
    this.trucks = new TruckSystem(this.world, this.truckConfig);
    this.layout = new DeckLayout(this.geometry);
    this.lashing = new LashingSystem(this.layout, this.stowage, this.crewConfig.reach);
    this.safety = new SafetySystem(this.crewConfig.safety);
    this.crew = new GroundCrewSystem(this.layout, this.crewConfig);
    this.buildWorld();
    this.hatches = new HatchCoverSystem(this.geometry, this.layout, this.crewConfig.hatch, this.world);
    this.wireSystems();
    this.world.rules = this;
    if (resume) {
      const problem = this.checkProgress(resume);
      if (problem) this.resumeRejected = problem;
      else {
        this.applyProgress(resume);
        this.resumed = true;
      }
    }
    this.update(0);
    this.constructing = false;
  }

  // ---------------------------------------------------------------------------
  // Checkpoints (save and resume)
  // ---------------------------------------------------------------------------

  /** The call's progress as a checkpoint for the save file. */
  progress(): CallProgress {
    const all = this.manifest.all();
    const discharged = all
      .filter((e) => e.direction === 'IMPORT' && (e.transferredAt !== null || this.moved.has(e.container.containerId)))
      .map((e) => ({ id: e.container.containerId, at: e.transferredAt ?? this.time, quay: e.quayLocation }));
    const loaded = all
      .filter((e) => e.direction === 'EXPORT' && (e.slot !== null || this.moved.has(e.container.containerId)))
      .map((e) => ({ id: e.container.containerId, at: e.transferredAt ?? this.time }));
    const damage = all
      .filter((e) => e.lifecycle.record.damage.hardLandings > 0 || e.lifecycle.record.damage.damaged)
      .map((e) => ({ id: e.container.containerId, ...e.lifecycle.record.damage }));
    return {
      time: this.time,
      timeline: { ...this.timeline },
      counters: { ...this.counters },
      discharged,
      loaded,
      damage,
      violations: this.safety.violations.map(({ id: _id, ...v }) => v),
    };
  }

  /** Does a checkpoint fit this ship and cargo? Returns the reason it does not, or null. */
  private checkProgress(p: CallProgress): string | null {
    for (const d of p.discharged) {
      const e = this.manifest.get(d.id);
      if (!e || e.direction !== 'IMPORT' || !e.slot) return `${d.id} is not an import aboard this ship`;
    }
    for (const l of p.loaded) {
      const e = this.manifest.get(l.id);
      if (!e || e.direction !== 'EXPORT' || !e.assignedSlot || !this.yard.has(l.id)) return `${l.id} is not an export for this ship`;
    }
    // Nothing can have left from under cargo that is still aboard (stack and hatch dependencies).
    const gone = new Set(p.discharged.map((d) => d.id));
    const graph = this.deps.dependencyGraph();
    for (const id of gone) {
      const first = (graph.get(id) ?? []).find((x) => !gone.has(x));
      if (first) return `${id} cannot have left before ${first}`;
    }
    return null;
  }

  /** Put a checkpoint's finished moves back on the freshly generated call. */
  private applyProgress(p: CallProgress): void {
    const replay = (l: ContainerLifecycle, path: readonly ContainerLifecycleState[]) => {
      for (const s of path) l.transition(s);
      l.setSpreaderConnection('DISCONNECTED');
    };
    // Discharged imports: top tiers first, gone ashore on their trucks.
    const discharged = p.discharged
      .map((d) => ({ d, e: this.manifest.get(d.id)! }))
      .sort((a, b) => (a.e.slot!.zone === b.e.slot!.zone ? b.e.slot!.tierIndex - a.e.slot!.tierIndex : a.e.slot!.zone === 'DECK' ? -1 : 1));
    for (const { d, e } of discharged) {
      const id = d.id;
      this.stowage.remove(id);
      this.lashing.remove(id);
      this.world.removeContainer(id);
      e.slot = null;
      replay(e.lifecycle, DISCHARGED_PATH);
      e.lifecycle.setLocation('TRUCK');
      e.transferredAt = d.at;
      e.quayLocation = d.quay?.startsWith('DEPARTED') ? d.quay : d.quay ? `DEPARTED · ${d.quay}` : 'DEPARTED';
      this.moved.add(id);
    }
    // Loaded exports: holds first, bottom tiers first, each standing on what is below it.
    const loaded = p.loaded
      .map((l) => ({ l, e: this.manifest.get(l.id)! }))
      .sort((a, b) => (a.e.assignedSlot!.zone === b.e.assignedSlot!.zone ? a.e.assignedSlot!.tierIndex - b.e.assignedSlot!.tierIndex : a.e.assignedSlot!.zone === 'HOLD' ? -1 : 1));
    for (const { l, e } of loaded) {
      const id = l.id;
      const slot = e.assignedSlot!;
      const c = this.yard.get(id)!;
      this.yard.delete(id);
      this.stowage.place({ containerId: id, slot, type: e.container.type, grossMass: e.container.grossMass });
      c.position = this.stowage.centreOf(slot, e.container.type);
      c.yaw = 0;
      c.attached = false;
      this.world.addContainer(c);
      this.lashing.fit(id, slot, e.container.type, 'SECURED');
      e.slot = slot;
      replay(e.lifecycle, LOADED_PATH);
      e.lifecycle.setLocation('SHIP');
      e.transferredAt = l.at;
      e.quayLocation = null;
      this.moved.add(id);
    }
    for (const d of p.damage) {
      const e = this.manifest.get(d.id);
      if (!e) continue;
      e.lifecycle.record.damage = { worstImpactSpeed: d.worstImpactSpeed, hardLandings: d.hardLandings, damaged: d.damaged };
      if (d.damaged) this.damaged.add(d.id);
    }
    this.safety.restore(p.violations);
    this.time = p.time;
    Object.assign(this.timeline, p.timeline);
    Object.assign(this.counters, p.counters);
    if (this.remainingImports().length === 0) {
      this.phase = 'LOAD';
      this.timeline.dischargeDoneAt ??= this.time;
    }
    this.world.touch();
    this.manifest.touch();
    const left = this.remainingImports().length + this.remainingExports().length;
    this.say(`Resuming ${this.plan.identity.name}: ${p.discharged.length} discharged, ${p.loaded.length} loaded, ${left} moves left.`, 'info');
  }

  // ---------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------

  private buildWorld(): void {
    const w = this.world;
    w.addStatic({ id: 'quay', kind: 'QUAY', min: { x: -150, y: -6, z: -250 }, max: { x: QUAY_EDGE_X, y: QUAY_TOP_Y, z: 250 } });
    this.geometry.addTo(w);

    // Arrival bay plan, lowest tiers first so every container rests on what is below it.
    const arrivals = this.plan.containers.filter((c) => c.arrivalSlot).sort((a, b) => a.arrivalSlot!.tierIndex - b.arrivalSlot!.tierIndex);
    for (const g of arrivals) {
      const slot = g.arrivalSlot!;
      this.stowage.place({ containerId: g.instance.containerId, slot, type: g.instance.type, grossMass: g.instance.grossMass });
    }
    // Everything aboard arrives lashed.
    for (const g of arrivals) this.lashing.fit(g.instance.containerId, g.arrivalSlot!, g.instance.type, 'SECURED');
    for (const g of this.plan.containers) {
      const lifecycle = g.arrivalSlot ? new ContainerLifecycle('SECURED', 'SHIP') : new ContainerLifecycle('AWAITING_LOADING', 'GROUND');
      lifecycle.record.cargoAssignment = g.assignedSlot ? formatSlot(this.plan.vessel, g.assignedSlot) : g.direction === 'IMPORT' ? 'DISCHARGE' : null;
      if (g.arrivalSlot) {
        w.addContainer({ instance: g.instance, lifecycle, position: this.stowage.centreOf(g.arrivalSlot, g.instance.type), yaw: 0, attached: false });
      } else {
        // Exports wait in the terminal yard until the CMS calls them forward on a truck.
        this.yard.set(g.instance.containerId, { instance: g.instance, lifecycle, position: { x: -60, y: QUAY_TOP_Y + g.instance.type.dimensions.height / 2, z: 0 }, yaw: 0, attached: false });
      }
      this.manifest.add({
        container: g.instance,
        line: g.line,
        destination: g.destination,
        origin: g.origin,
        cargoClass: g.cargoClass,
        commodity: g.commodity,
        direction: g.direction,
        lifecycle,
        slot: g.arrivalSlot,
        arrivalSlot: g.arrivalSlot,
        assignedSlot: g.assignedSlot,
        quayLocation: g.arrivalSlot ? null : 'TERMINAL YARD',
        transferredAt: null,
      });
    }
  }

  private wireSystems(): void {
    this.deps.lashingBlock = (belowId, half) => (this.lashing.unfittedUnder(belowId, half).length ? `Lashings on ${belowId} not fitted yet` : null);
    this.hatches.cargoOnCover = (b) => this.deps.deckCargoOnHatch(b).length > 0;
    this.hatches.crewInSweep = (b) => this.crew.members.some((m) => this.inHatchSweep(m.position, b));
    this.hatches.onChange = (b, open) => {
      if (open) this.deps.openHatches.add(b);
      else this.deps.openHatches.delete(b);
      this.manifest.touch();
    };
    this.crew.hazard = (p, m) => this.hazardAt(p, m);
    this.crew.onOrderDone = (o) => this.orderDone(o);
    this.trucks.context = { overheadClear: (t) => this.truckClear(t), hold: (t) => (this.truckClear(t) ? null : 'Load overhead') };
    this.trucks.listener = (e) => this.onTruckEvent(e);
  }

  /** Drive the crew, signals and safety from a crane simulation's physics clock and events. */
  bindCrane(sim: CraneSimulation): void {
    sim.spreader.listener = (e) => this.onSpreaderEvent(e);
    sim.onStep = (dt) => {
      this.observe(sim);
      this.update(dt);
    };
    this.observe(sim);
  }

  /** Read what the CMS needs of the crane state. */
  observe(sim: CraneSimulation): void {
    const s = sim.state;
    this.craneZ = s.gantry.position;
    const attachedId = sim.attachedContainerId;
    const align = s.spreader.alignment;
    this.view = {
      time: s.time,
      attachedId,
      loadCentre: s.load.position,
      loadYaw: s.load.yaw,
      loadDims: sim.load.properties.dimensions,
      airborne: s.load.contact !== 'GROUNDED',
      spreaderLanded: s.spreader.landed,
      driveSpeed: Math.max(Math.abs(s.trolley.velocity), Math.abs(s.gantry.velocity), Math.abs(s.hoist.cableVelocity)),
      descending: s.hoist.cableVelocity > 0.05,
      loadClearance: s.loadClearance,
      targetId: !attachedId && align?.overContainer ? s.container.id : null,
    };
    // Improper lifting: the hoist's overload protection tripped (spec §23 penalties).
    if (s.hoist.overload && !this.overloaded) this.emitRecord({ type: 'OVERLOAD', containerId: attachedId });
    this.overloaded = s.hoist.overload;
  }

  /** Subscribe to records of the operator's work (moves, damage, violations, the finished call). */
  onRecord(listener: (r: OperationsRecord) => void): () => void {
    this.recordListeners.add(listener);
    return () => this.recordListeners.delete(listener);
  }

  private emitRecord(r: OperationsRecord): void {
    for (const l of this.recordListeners) l(r);
  }

  /** Report damage the first time a container is damaged. */
  private checkDamage(id: string | null, impactSpeed: number, cause: 'LANDING' | 'COLLISION'): void {
    if (!id || this.damaged.has(id)) return;
    const c = this.world.get(id);
    if (!c?.lifecycle.record.damage.damaged) return;
    this.damaged.add(id);
    this.emitRecord({ type: 'DAMAGE', containerId: id, impactSpeed, cause });
  }

  /** Gantry travel along the berth that reaches every bay and staging spot, m. */
  gantryRange(): [number, number] {
    const g = this.geometry;
    return [g.bayCentreZ(0) - 4, g.bayCentreZ(g.vessel.bays - 1) + 4];
  }

  drainEvents(): OperationsEvent[] {
    return this.events.splice(0, this.events.length);
  }

  private say(text: string, level: OperationsEvent['level'] = 'info', from: OperationsEvent['from'] = 'CMS'): void {
    this.events.push({ text, level, from });
  }

  // ---------------------------------------------------------------------------
  // Geometry helpers for crew safety
  // ---------------------------------------------------------------------------

  private footprint(c: WorldContainer) {
    return footprintOf(c.position, c.yaw, c.instance.type.dimensions);
  }

  private loadFootprint() {
    const v = this.view!;
    return footprintOf(v.loadCentre, v.loadYaw, v.loadDims);
  }

  private loadBottom(): number {
    const v = this.view!;
    return v.loadCentre.y - v.loadDims.height / 2;
  }

  /** A hoisted container in the air above this point (within the danger margin). */
  private underSuspendedLoad(p: Vec3): boolean {
    const v = this.view;
    if (!v || !v.attachedId || !v.airborne) return false;
    if (this.loadBottom() < p.y + 0.3) return false;
    return pointFootprintDistance(p, this.loadFootprint()) < this.crewConfig.safety.dangerMargin;
  }

  /** Containers waiting for the crane: cleared, or being hooked. */
  private awaitingLift(): WorldContainer[] {
    const out: WorldContainer[] = [];
    for (const c of this.world.containers.values()) {
      const st = c.lifecycle.state;
      if (!c.attached && (st === 'CLEARED' || st === 'HOOKING') && this.manifest.get(c.instance.containerId)?.slot) out.push(c);
      if (c.attached && st === 'HOOKED') out.push(c);
    }
    return out;
  }

  /**
   * Is a point in the lift zone round a container: beside it (within the
   * clearance radius) and high enough to be struck as it lifts off and
   * swings? Someone standing well below the container's underside is not.
   */
  private inLiftZone(p: Vec3, c: WorldContainer): boolean {
    const bottom = c.position.y - c.instance.type.dimensions.height / 2;
    if (p.y + CREW_HEIGHT < bottom - 0.3) return false;
    return pointFootprintDistance(p, this.footprint(c)) < this.crewConfig.safety.clearanceRadius;
  }

  /** Crew in the lift zone round a container. */
  crewInLiftZone(c: WorldContainer, except: CrewMember | null = null): CrewMember[] {
    return this.crew.members.filter((m) => m !== except && this.inLiftZone(m.position, c));
  }

  private hazardAt(p: Vec3, m: CrewMember): { kind: 'LOAD' | 'LIFT_ZONE'; text: string } | null {
    if (this.underSuspendedLoad(p)) return { kind: 'LOAD', text: 'Suspended load overhead' };
    for (const c of this.awaitingLift()) {
      if (m.order?.containerId === c.instance.containerId) continue;
      if (this.inLiftZone(p, c)) return { kind: 'LIFT_ZONE', text: `Lift zone of ${c.instance.containerId}` };
    }
    return null;
  }

  private inHatchSweep(p: Vec3, bayIndex: number): boolean {
    const [hx0, hx1] = this.geometry.holdSpanX();
    const zc = this.geometry.bayCentreZ(bayIndex);
    return p.x > hx0 - 0.3 && p.x < hx1 + 0.3 && Math.abs(p.z - zc) < BAY_PITCH / 2 + 0.6;
  }

  /** A safe place for a crew member to stand clear of a container: a side walkway at the face. */
  private safeSpot(face: number, containerId: string | null): Vec3 {
    const z = this.layout.faceZ(face);
    const c = containerId ? this.world.get(containerId) : undefined;
    const stbd = this.layout.walkwayPoint('STBD', z);
    if (!c) return stbd;
    const f = this.footprint(c);
    const need = this.crewConfig.crew.safeStandOff;
    const port = this.layout.walkwayPoint('PORT', z);
    // Waterside first: the loads go ashore over the port side.
    if (pointFootprintDistance(stbd, f) >= need) return stbd;
    if (pointFootprintDistance(port, f) >= need) return port;
    return this.layout.walkwayPoint('STBD', z + Math.sign(z - c.position.z || 1) * 3);
  }

  // ---------------------------------------------------------------------------
  // Work orders
  // ---------------------------------------------------------------------------

  private workTime(r: Restraint, mode: 'RELEASE' | 'SECURE'): number {
    const w = this.crewConfig.work;
    switch (r.kind) {
      case 'TURNBUCKLE':
        return mode === 'RELEASE' ? w.turnbuckleSlacken : w.turnbuckleTighten;
      case 'LASHING_ROD':
        return mode === 'RELEASE' ? w.rodRemove : w.rodFit;
      default:
        return mode === 'RELEASE' ? w.twistlockUnlock : w.twistlockLock;
    }
  }

  private standFor(r: Restraint): Vec3 {
    const x = r.kind === 'TWISTLOCK_SATL' ? r.position.x : (r.anchorPosition?.x ?? r.position.x);
    return this.layout.standingPoint(r.face!, x, r.level!, r.position.z);
  }

  /** Face of a container end the crew can stand at (for inspection-only work). */
  private inspectionFace(slot: SlotRef): number {
    return slot.half === 'AFT' ? slot.bayIndex + 1 : slot.bayIndex;
  }

  private postContainerWork(e: ManifestEntry, mode: 'RELEASE' | 'SECURE'): number {
    const id = e.container.containerId;
    const slot = e.slot!;
    const c = this.world.get(id)!;
    let faces = this.lashing.faceWork(id, mode);
    if (faces.size === 0) faces = new Map([[this.inspectionFace(slot), []]]);
    const cfg = this.crewConfig.crew;
    const kind = mode === 'RELEASE' ? 'UNLASH' : 'SECURE';
    for (const [face, list] of faces) {
      const level = this.layout.levels(face)[0];
      const first = list.length ? this.standFor(list[0]) : this.layout.standingPoint(face, c.position.x, level, c.position.z);
      const label = `${mode === 'RELEASE' ? 'unlash' : 'secure'} ${id} (${face === slot.bayIndex ? 'fore' : 'aft'} end)`;
      this.crew.post({
        kind,
        containerId: id,
        bayIndex: slot.bayIndex,
        face,
        label,
        priority: mode === 'SECURE' ? 1 : 2,
        start: first,
        plan: () => {
          const steps: CrewStep[] = [
            { t: 'walk', to: first },
            { t: 'work', activity: 'INSPECTING', duration: cfg.inspectTime, at: list[0]?.position ?? c.position, stand: first },
          ];
          for (const r of list) {
            const stand = this.standFor(r);
            steps.push({ t: 'walk', to: stand });
            steps.push({
              t: 'work',
              activity: mode === 'RELEASE' ? 'UNLASHING' : 'SECURING',
              duration: this.workTime(r, mode),
              at: r.position,
              stand,
              subject: r.id,
              ready: () => {
                const live = this.lashing.get(r.id);
                if (!live || live.state === (mode === 'RELEASE' ? 'RELEASED' : 'SECURED')) return null;
                return mode === 'RELEASE' ? this.lashing.releaseRefusal(live) : this.lashing.secureRefusal(live);
              },
              action: () => {
                if (mode === 'RELEASE') this.lashing.release(r.id);
                else this.lashing.secure(r.id);
                this.refreshLashingStatus(id);
              },
            });
          }
          const safe = this.safeSpot(face, id);
          steps.push({ t: 'work', activity: 'CONFIRMING', duration: cfg.confirmTime, at: c.position });
          steps.push({ t: 'walk', to: safe });
          steps.push({ t: 'work', activity: 'SIGNALLING', duration: cfg.signalTime, at: c.position, stand: safe });
          return steps;
        },
      });
    }
    return faces.size;
  }

  private refreshLashingStatus(id: string): void {
    const e = this.manifest.get(id);
    if (!e) return;
    const l = e.lifecycle;
    const cond = this.lashing.condition(id);
    if (l.state === 'UNLASHING') l.setLashing(cond === 'LASHED' ? 'UNLASHING' : cond === 'PARTIALLY_RELEASED' ? 'PARTIALLY_RELEASED' : 'UNLASHED');
    if (l.state === 'SECURING') l.setLashing(this.lashing.isSecured(id) ? 'LASHED' : cond === 'RELEASED' ? 'SECURING' : 'PARTIALLY_SECURED');
    this.manifest.touch();
  }

  private orderDone(o: WorkOrder): void {
    this.counters.crewOrders++;
    if (o.containerId) {
      const e = this.manifest.get(o.containerId);
      if (!e) return;
      const left = this.crew.ordersFor(o.containerId).length;
      if (left) return;
      if (e.lifecycle.state === 'SECURING' && this.lashing.isSecured(o.containerId)) this.finishSecuring(e);
      // UNLASHING → CLEARED happens in update(), once the lift zone is clear.
    }
  }

  private finishSecuring(e: ManifestEntry): void {
    e.lifecycle.transition('FULLY_SECURED');
    e.transferredAt = this.time;
    this.say(`${e.container.containerId} secured at ${formatSlot(this.plan.vessel, e.slot!)}. Fully loaded.`, 'ok', 'CREW');
    this.manifest.touch();
  }

  // ---------------------------------------------------------------------------
  // Hatch covers
  // ---------------------------------------------------------------------------

  /** Send the hatch crew to open or close a cover (the CMS does this itself as the plan needs it). */
  requestHatch(proc: HatchProcedure, bayIndex: number): void {
    if (this.hatchProcedures.has(bayIndex)) return;
    this.hatchProcedures.set(bayIndex, proc);
    this.say(proc === 'OPEN' ? `Hatch crew to bay ${bayLabel(bayIndex)}: knock off cleats and open the hatch.` : `Hatch crew to bay ${bayLabel(bayIndex)}: close the hatch and cleat it.`, 'info', 'CREW');
  }

  private postCleatWork(bayIndex: number, fit: boolean): void {
    const cover = this.hatches.cover(bayIndex);
    const cfg = this.crewConfig;
    for (const face of [bayIndex, bayIndex + 1]) {
      const cleats = cover.cleats.filter((k) => k.face === face && k.fitted !== fit);
      if (!cleats.length) continue;
      const level = this.layout.levels(face)[0];
      const stand = (x: number, z: number) => this.layout.standingPoint(face, x, level, z);
      const first = stand(cleats[0].position.x, cleats[0].position.z);
      this.crew.post({
        kind: 'HATCH_CLEATS',
        containerId: null,
        bayIndex,
        face,
        label: `${fit ? 'fit' : 'knock off'} cleats, bay ${bayLabel(bayIndex)}`,
        priority: 0,
        start: first,
        plan: () => {
          const steps: CrewStep[] = [];
          for (const k of cleats) {
            const at = stand(k.position.x, k.position.z);
            steps.push({ t: 'walk', to: at });
            steps.push({
              t: 'work',
              activity: fit ? 'FITTING_CLEATS' : 'RELEASING_CLEATS',
              duration: fit ? cfg.work.cleatFit : cfg.work.cleatRelease,
              at: k.position,
              stand: at,
              subject: k.id,
              ready: () => (fit && this.hatches.cover(bayIndex).angle > 0 ? 'Cover not down' : null),
              action: () => this.hatches.setCleat(k.id, fit),
            });
          }
          steps.push({ t: 'walk', to: this.layout.walkwayPoint('STBD', this.layout.faceZ(face)) });
          return steps;
        },
      });
    }
  }

  private postHatchDrive(bayIndex: number, open: boolean): void {
    const stand = this.layout.hatchControlStand(bayIndex);
    const zc = this.geometry.bayCentreZ(bayIndex);
    this.crew.post({
      kind: 'HATCH_OPERATE',
      containerId: null,
      bayIndex,
      face: null,
      label: `${open ? 'open' : 'close'} hatch, bay ${bayLabel(bayIndex)}`,
      priority: 0,
      start: stand,
      plan: () => [
        { t: 'walk', to: stand },
        {
          t: 'hold',
          activity: 'OPERATING_HATCH',
          at: { x: stand.x + 3, y: stand.y, z: zc },
          stand,
          tick: () => {
            this.hatches.command(bayIndex, open ? 1 : -1);
            return open ? this.hatches.isOpen(bayIndex) : this.hatches.cover(bayIndex).angle <= 0 && this.hatches.cover(bayIndex).rate === 0;
          },
          release: () => this.hatches.command(bayIndex, 0),
        },
      ],
    });
  }

  /** Advance hatch procedures: cleats, then hydraulics (and the reverse to close). */
  private updateHatches(): void {
    for (const [b, proc] of this.hatchProcedures) {
      if (this.crew.hatchOrders(b).length) continue;
      const h = this.hatches;
      if (proc === 'OPEN') {
        if (h.isOpen(b)) {
          this.hatchProcedures.delete(b);
          this.counters.hatchCycles++;
          this.say(`Hatch open, bay ${bayLabel(b)}. Hold clear for the crane.`, 'ok', 'CREW');
        } else if (!h.cleatsReleased(b)) this.postCleatWork(b, false);
        else this.postHatchDrive(b, true);
      } else {
        const c = h.cover(b);
        if (c.angle > 0) this.postHatchDrive(b, false);
        else if (!h.cleatsFitted(b)) this.postCleatWork(b, true);
        else {
          this.hatchProcedures.delete(b);
          this.counters.hatchCycles++;
          this.say(`Hatch closed and cleated, bay ${bayLabel(b)}.`, 'ok', 'CREW');
        }
      }
    }
  }

  hatchBusy(bayIndex?: number): boolean {
    return bayIndex === undefined ? this.hatchProcedures.size > 0 : this.hatchProcedures.has(bayIndex);
  }

  /** Cover lying flat with every cleat on: deck cargo may stand on it. */
  hatchSecured(bayIndex: number): boolean {
    return this.hatches.condition(bayIndex) === 'CLOSED_CLEATED' && !this.hatchProcedures.has(bayIndex);
  }

  /** Progress 0 (closed) … 1 (open) of a hatch cover, for animation. */
  hatchOpenness(bayIndex: number): number {
    return this.hatches.openness(bayIndex);
  }

  // ---------------------------------------------------------------------------
  // Job selection (spec §12.3)
  // ---------------------------------------------------------------------------

  private bayDistance(bayIndex: number): number {
    return Math.abs(this.geometry.bayCentreZ(bayIndex) - this.craneZ);
  }

  /** Why the crane cannot handle this container at all, or null. */
  craneLimitation(e: ManifestEntry): string | null {
    const c = this.crane;
    if (e.container.grossMass > c.hoist.ratedCapacity) return `Over crane capacity (${(e.container.grossMass / 1000).toFixed(1)} t)`;
    if (!c.spreader.compatibleSizes.includes(e.container.type.size)) return `Spreader cannot handle ${e.container.type.size}`;
    const slot = e.slot ?? e.assignedSlot;
    if (slot) {
      const x = this.geometry.rowX(slot.rowIndex);
      if (x > c.trolley.travelMax || x < c.trolley.travelMin) return 'Out of trolley reach';
    }
    return null;
  }

  private remainingImports(): ManifestEntry[] {
    return this.manifest.all().filter((e) => e.direction === 'IMPORT' && e.slot !== null && !this.skipped.has(e.container.containerId));
  }

  private remainingExports(): ManifestEntry[] {
    return this.manifest.all().filter((e) => e.direction === 'EXPORT' && e.slot === null && e.assignedSlot !== null && !this.skipped.has(e.container.containerId));
  }

  /** Next import to clear, in plan order: nearest bay, deck before hold, top down, waterside first. */
  nextDischargeCandidates(): ManifestEntry[] {
    const zoneRank = (e: ManifestEntry) => (e.slot!.zone === 'DECK' ? 0 : 1);
    return this.remainingImports()
      .filter((e) => e.lifecycle.state === 'SECURED')
      .filter((e) => this.deps.dischargeBlockers(e.container.containerId).every((b) => b.kind === 'HATCH'))
      .sort(
        (a, b) =>
          Math.round(this.bayDistance(a.slot!.bayIndex)) - Math.round(this.bayDistance(b.slot!.bayIndex)) ||
          a.slot!.bayIndex - b.slot!.bayIndex ||
          zoneRank(a) - zoneRank(b) ||
          b.slot!.tierIndex - a.slot!.tierIndex ||
          b.slot!.rowIndex - a.slot!.rowIndex,
      );
  }

  /** Containers in hand or being prepared for the crane. */
  private activeImports(): ManifestEntry[] {
    return this.remainingImports().filter((e) => ['UNLASHING', 'CLEARED', 'HOOKING', 'HOOKED'].includes(e.lifecycle.state));
  }

  /** Containers prepared ahead of the crane: one per lasher, at least two. */
  private get clearanceAhead(): number {
    return Math.max(2, this.crewConfig.crew.lashers);
  }

  private topUpClearances(): void {
    let active = this.activeImports().length;
    for (const e of this.nextDischargeCandidates()) {
      if (active >= this.clearanceAhead) break;
      const id = e.container.containerId;
      const limit = this.craneLimitation(e);
      if (limit) {
        this.skipped.set(id, limit);
        this.say(`${id} cannot be worked by this crane: ${limit}.`, 'warn');
        continue;
      }
      const blockers = this.deps.dischargeBlockers(id);
      if (blockers.some((b) => b.kind === 'HATCH')) {
        if (this.deps.canOpenHatch(e.slot!.bayIndex) && this.hatches.condition(e.slot!.bayIndex) !== 'OPEN') this.requestHatch('OPEN', e.slot!.bayIndex);
        // Wait for the hatch before preparing anything else in the hold.
        break;
      }
      e.lifecycle.transition('UNLASHING');
      if (e.slot!.zone === 'HOLD') {
        // Cell guides: no lashings to remove.
        e.lifecycle.setLashing('UNLASHED');
        this.say(`${id} in the cell guides at ${formatSlot(this.plan.vessel, e.slot!)}: no lashings.`, 'info');
      } else {
        const faces = this.postContainerWork(e, 'RELEASE');
        this.say(`Lashing gang to ${id} at ${formatSlot(this.plan.vessel, e.slot!)} (${faces === 1 ? 'one end' : 'both ends'}).`, 'info', 'CREW');
      }
      active++;
    }
  }

  /** Unlashed containers become cleared for lifting once nobody is in their lift zone. */
  private promoteClearances(): void {
    for (const e of this.remainingImports()) {
      if (e.lifecycle.state !== 'UNLASHING') continue;
      const id = e.container.containerId;
      if (this.crew.ordersFor(id).length || !this.lashing.isReleased(id)) continue;
      const c = this.world.get(id)!;
      if (this.crewInLiftZone(c).length) continue;
      e.lifecycle.transition('CLEARED');
      e.lifecycle.setLashing('UNLASHED');
      this.say(`${id} unlashed, crew clear. Cleared for lifting.`, 'ok', 'CREW');
      this.manifest.touch();
    }
  }

  private nextLoad(exclude: ReadonlySet<string> = new Set()): ManifestEntry | null {
    const zoneRank = (e: ManifestEntry) => (e.assignedSlot!.zone === 'HOLD' ? 0 : 1);
    const ready = this.remainingExports()
      .filter((e) => e.lifecycle.state === 'AWAITING_LOADING' && !exclude.has(e.container.containerId))
      .filter((e) => {
        const s = e.assignedSlot!;
        // Supports present, lashings below fitted and nothing in the way, ignoring the hatch (the crew can move it).
        const v = this.deps.validateLoading({ containerId: e.container.containerId, type: e.container.type, grossMass: e.container.grossMass }, s, { assignedSlot: s });
        return v.every((x) => x.code === 'HATCH_CLOSED' || x.code === 'HATCH_OPEN');
      })
      .sort(
        (a, b) =>
          Math.round(this.bayDistance(a.assignedSlot!.bayIndex)) - Math.round(this.bayDistance(b.assignedSlot!.bayIndex)) ||
          a.assignedSlot!.bayIndex - b.assignedSlot!.bayIndex ||
          zoneRank(a) - zoneRank(b) ||
          a.assignedSlot!.tierIndex - b.assignedSlot!.tierIndex ||
          a.assignedSlot!.rowIndex - b.assignedSlot!.rowIndex,
      );
    return ready[0] ?? null;
  }

  /** The crane's current load job: the oldest export called forward. */
  get loadJob(): string | null {
    return this.exportQueue[0] ?? null;
  }

  /**
   * Is the hatch in the state this export's position needs? With `request`,
   * send the hatch crew to change it (only for the head of the queue).
   */
  private hatchReadyFor(e: ManifestEntry, request: boolean): boolean {
    const s = e.assignedSlot!;
    if (this.hatchBusy(s.bayIndex)) return false;
    if (s.zone === 'HOLD' && !this.deps.hatchOpen(s.bayIndex)) {
      if (request && this.deps.canOpenHatch(s.bayIndex)) this.requestHatch('OPEN', s.bayIndex);
      return false;
    }
    if (s.zone === 'DECK' && this.geometry.onHatch(s.rowIndex) && !this.hatchSecured(s.bayIndex)) {
      const holdLeft = this.remainingExports().some((x) => x.assignedSlot!.bayIndex === s.bayIndex && x.assignedSlot!.zone === 'HOLD');
      if (request && !holdLeft && !this.securingInHold(s.bayIndex)) this.requestHatch('CLOSE', s.bayIndex);
      return false;
    }
    return true;
  }

  /** Call exports forward from the yard: the next job, plus trucks queued ahead of the crane. */
  private callForwardLoad(): void {
    const head = this.exportQueue.length === 0;
    if (!head && this.exportQueue.length >= 1 + this.truckConfig.quay.exportTrucksAhead) return;
    const e = this.nextLoad(new Set(this.exportQueue));
    if (!e) return;
    const id = e.container.containerId;
    const limit = this.craneLimitation(e);
    if (limit) {
      this.skipped.set(id, limit);
      this.say(`${id} cannot be worked by this crane: ${limit}.`, 'warn');
      return;
    }
    if (!this.hatchReadyFor(e, head)) return;
    if (!this.trucks.canDispatch()) return;
    const c = this.yard.get(id)!;
    this.yard.delete(id);
    c.lifecycle.setLocation('TRUCK');
    this.world.addContainer(c);
    const s = e.assignedSlot!;
    const t = this.trucks.dispatch('EXPORT', this.geometry.slotZ(s.bayIndex, s.half), c);
    this.exportQueue.push(id);
    e.quayLocation = `TRUCK ${t.plate} · LANE ${t.lane}`;
    this.manifest.touch();
    this.say(`Truck ${t.plate} called forward to lane ${t.lane} with ${id} (${e.container.type.label}, ${(e.container.grossMass / 1000).toFixed(1)} t) for ${formatSlot(this.plan.vessel, s)}.`, 'info', 'TRUCK');
  }

  // ---------------------------------------------------------------------------
  // Quay trucks
  // ---------------------------------------------------------------------------

  /** Parked, empty trucks waiting under the crane for a discharged box. */
  acceptingTrucks(): Truck[] {
    return this.trucks.active().filter((t) => this.trucks.accepting(t));
  }

  /** Where the next discharge truck should stop: abreast of the job container. */
  private dischargeSpotZ(): number {
    const job = this.currentJob();
    const c = job.containerId ? this.world.get(job.containerId) : undefined;
    const next = c ?? (this.nextDischargeCandidates()[0] ? this.world.get(this.nextDischargeCandidates()[0].container.containerId) : undefined);
    return next ? next.position.z : this.craneZ;
  }

  /** Keep empty trucks coming while there is cargo to discharge; send idle ones away when there is none. */
  private dispatchTrucks(): void {
    const T = this.trucks;
    if (this.phase === 'DISCHARGE') {
      const held = [...this.world.containers.values()].some((c) => c.attached && this.manifest.get(c.instance.containerId)?.direction === 'IMPORT');
      const toMove = this.remainingImports().length + (held ? 1 : 0);
      const coming = T.active().filter((t) => t.mission === 'DISCHARGE' && !t.cargoId && (t.state === 'INBOUND' || t.state === 'PARKED')).length;
      if (coming < Math.min(this.truckConfig.quay.dischargeTrucks, toMove) && T.canDispatch()) {
        const t = T.dispatch('DISCHARGE', this.dischargeSpotZ());
        this.say(`Truck ${t.plate} dispatched to lane ${t.lane} for discharge.`, 'info', 'TRUCK');
      }
    } else {
      for (const t of T.active()) if (T.accepting(t)) T.sendAway(t);
    }
  }

  /** Spreader and load clear of a truck: away from it, or high enough above it. */
  private truckClear(t: Truck): boolean {
    const v = this.view;
    if (!v) return true;
    const cfg = this.truckConfig;
    const m = cfg.driver.clearMargin;
    const load = this.loadFootprint();
    const cargo = t.cargoId ? this.world.get(t.cargoId) : undefined;
    const deckTop = cfg.trailer.deckHeight + (cargo && !cargo.attached ? cargo.instance.type.dimensions.height : 0);
    const parts: Array<[ReturnType<TruckSystem['trailerFootprint']>, number]> = [
      [this.trucks.trailerFootprint(t), deckTop],
      [this.trucks.tractorFootprint(t), cfg.tractor.cabHeight],
    ];
    for (const [f, top] of parts) {
      const grown = { ...f, hx: f.hx + m, hz: f.hz + m };
      if (!footprintOverlap(load, grown)) continue;
      if (this.loadBottom() < top + cfg.driver.clearHeight) return false;
    }
    return true;
  }

  private onTruckEvent(ev: TruckEvent): void {
    const t = ev.truck;
    const e = t.cargoId ? this.manifest.get(t.cargoId) : undefined;
    switch (ev.type) {
      case 'ARRIVED':
        this.say(`Truck ${t.plate} parked in lane ${t.lane}${t.mission === 'DISCHARGE' ? ', ready for a box' : e ? ` with ${e.container.containerId}: driver unlocking` : ''}.`, 'info', 'TRUCK');
        break;
      case 'READY':
        if (e && e.lifecycle.state === 'AWAITING_LOADING') {
          e.lifecycle.transition('BEING_LOADED');
          this.manifest.touch();
          this.say(`${e.container.containerId} unlocked on truck ${t.plate}, lane ${t.lane}. Clear to lift.`, 'ok', 'TRUCK');
        }
        break;
      case 'SECURED':
        if (e) this.say(`${e.container.containerId} locked on truck ${t.plate}. Truck departing.`, 'ok', 'TRUCK');
        break;
      case 'GONE':
        if (e) {
          e.quayLocation = `DEPARTED · TRUCK ${t.plate}`;
          this.manifest.touch();
        }
        break;
    }
  }

  /** A parked truck whose chassis a landed container is standing on. */
  truckUnder(c: WorldContainer, pose: Pose): Truck | undefined {
    const dims = c.instance.type.dimensions;
    const bottom = pose.position.y - dims.height / 2;
    if (Math.abs(bottom - this.truckConfig.trailer.deckHeight) > LEVEL_TOLERANCE) return undefined;
    const foot = footprintOf(pose.position, pose.yaw, dims);
    return this.trucks.active().find((t) => t.cargoId !== c.instance.containerId && (footprintOverlap(foot, this.trucks.trailerFootprint(t))?.depth ?? 0) > 0.3);
  }

  /** Containers in a hold still being secured (the hatch stays open for them). */
  private securingInHold(bayIndex: number): boolean {
    return this.manifest.all().some((e) => e.slot?.zone === 'HOLD' && e.slot.bayIndex === bayIndex && e.lifecycle.state === 'SECURING');
  }

  private securingPending(): boolean {
    return this.manifest.all().some((e) => e.lifecycle.state === 'SECURING' || e.lifecycle.state === 'POSITIONED');
  }

  /** Advance the crew, hatch covers, signals and the job plan. Call once per physics step (or with any dt). */
  update(dt: number): void {
    this.time += dt;
    this.crew.update(dt);
    this.hatches.step(dt);
    this.updateHatches();
    this.promoteClearances();
    this.updateSafety();
    this.updateSignals();
    for (const ev of this.crew.drainEvents()) this.say(ev.text, ev.level, 'CREW');
    this.trucks.step(dt);
    if (this.phase === 'DISCHARGE') {
      if (!this.hatchBusy()) this.topUpClearances();
      const left = this.remainingImports().length;
      const inHand = [...this.world.containers.values()].some((c) => c.attached);
      if (left === 0 && !inHand) {
        this.phase = 'LOAD';
        this.timeline.dischargeDoneAt = this.time;
        this.say(`Discharge complete. ${this.remainingExports().length} export containers to load.`, 'ok');
      } else this.dispatchTrucks();
    }
    if (this.phase === 'LOAD') {
      this.callForwardLoad();
      this.dispatchTrucks();
      if (!this.constructing && !this.loadJob && this.remainingExports().length === 0 && !this.securingPending() && !this.hatchBusy()) {
        const open = [...Array(this.geometry.vessel.bays).keys()].filter((b) => this.hatches.condition(b) !== 'CLOSED_CLEATED');
        if (open.length) {
          this.requestHatch('CLOSE', open[0]);
          return;
        }
        this.phase = 'COMPLETE';
        this.timeline.loadDoneAt = this.time;
        this.report = buildTurnaroundReport(this);
        this.emitRecord({ type: 'CALL_COMPLETE', report: this.report });
        if (this.report.ok) {
          const st = this.report.stats;
          this.say(`Port call complete: manifest verified, every container secured, hatches closed. ${st.discharged} off, ${st.loaded} on, ${st.movesPerHour.toFixed(1)} moves/h. ${this.plan.identity.name} ready for departure.`, 'ok');
        } else {
          const bad = this.report.checks.filter((c) => !c.ok);
          this.say(`Turnaround verification failed: ${bad.map((c) => `${c.label.toLowerCase()} (${c.details.join(', ')})`).join('; ')}.`, 'warn');
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Signals and safety (spec §8.3, §8.4)
  // ---------------------------------------------------------------------------

  private crewUnderLoad(): CrewMember[] {
    return this.crew.members.filter((m) => this.underSuspendedLoad(m.position));
  }

  private updateSafety(): void {
    const v = this.view;
    if (!v) return;
    const under = this.crewUnderLoad();
    for (const m of under) {
      if (this.underLoad.has(m.id)) continue;
      this.underLoad.add(m.id);
      this.violation('LOAD_OVER_CREW', `${v.attachedId} moved over ${m.name}.`, v.attachedId);
    }
    for (const id of [...this.underLoad]) if (!under.some((m) => m.id === id)) this.underLoad.delete(id);

    if (this.signal === 'STOP') {
      this.stopSince ??= this.time;
      if (!this.stopViolated && this.time - this.stopSince > this.crewConfig.safety.stopGrace && v.driveSpeed > this.crewConfig.safety.stopSpeed) {
        this.stopViolated = true;
        this.violation('IGNORED_STOP', 'Crane kept moving after the STOP signal.', v.attachedId);
      }
    } else {
      this.stopSince = null;
      this.stopViolated = false;
    }
  }

  private violation(kind: Parameters<SafetySystem['record']>[0], text: string, containerId: string | null): void {
    const r = this.safety.record(kind, this.time, text, containerId);
    this.emitRecord({ type: 'VIOLATION', violation: r });
    this.say(`${VIOLATION_LABEL[kind]}: ${text}${r.warning ? ' Warning issued.' : ` Fine ${usd(r.penalty)}.`}`, 'warn', 'SAFETY');
  }

  /** Spreader events the CMS acts on (safety rules). */
  onSpreaderEvent(e: SpreaderEvent): void {
    switch (e.type) {
      case 'LOCK_REFUSED':
        if (e.reason === 'NOT_CLEARED') this.violation('UNAUTHORIZED_LIFT', `Lock attempted on ${this.view?.targetId ?? 'a container'} before crew clearance.`, this.view?.targetId ?? null);
        break;
      case 'UNLOCK_REFUSED':
        if (e.reason === 'UNDER_LOAD') this.violation('UNSUPPORTED_RELEASE', 'Twistlock release attempted with the load hanging.', this.view?.attachedId ?? null);
        break;
      case 'LIFTED': {
        const c = this.world.get(e.containerId);
        if (!c) break;
        const near = this.crewInLiftZone(c);
        if (near.length) this.violation('LIFT_BEFORE_CLEARANCE', `${e.containerId} lifted with ${near.map((m) => m.name).join(', ')} in the lift zone.`, e.containerId);
        if (this.move?.containerId !== e.containerId) this.move = { containerId: e.containerId, collisions: 0, worstCollision: 0, landingSpeed: 0, landingError: null, measuring: false };
        break;
      }
      case 'PLACED':
        this.landedAt = this.time;
        if (this.move?.containerId === e.containerId) {
          this.move.landingSpeed = e.impactSpeed;
          // The landing error is measured on the next step, against the target the cones seat it on.
          this.move.measuring = true;
        }
        if (e.impactSpeed > HARD_LANDING_SPEED) this.checkDamage(e.containerId, e.impactSpeed, 'LANDING');
        break;
      case 'COLLISION':
        this.counters.collisions++;
        if (this.move && this.move.containerId === e.containerId) {
          this.move.collisions++;
          this.move.worstCollision = Math.max(this.move.worstCollision, e.impactSpeed);
        }
        this.emitRecord({ type: 'COLLISION', containerId: e.containerId, impactSpeed: e.impactSpeed, hit: e.hitContainerId ?? e.hitStatic });
        this.checkDamage(e.containerId, e.impactSpeed, 'COLLISION');
        this.checkDamage(e.hitContainerId, e.impactSpeed, 'COLLISION');
        break;
    }
  }

  private updateSignals(): void {
    const v = this.view;
    const job = this.currentJob();
    let s: CrewSignal = 'NONE';
    if (v) {
      const held = v.attachedId ? this.world.get(v.attachedId) : undefined;
      const target = v.targetId ? this.world.get(v.targetId) : undefined;
      if (held && v.airborne && this.crewUnderLoad().length) s = 'STOP';
      else if (!held && target && (v.spreaderLanded || v.loadClearance < 4) && ((['SECURED', 'UNLASHING'].includes(target.lifecycle.state) && target.instance.containerId === job.containerId) || (this.manifest.get(target.instance.containerId)?.slot && ['SECURED', 'UNLASHING', 'CLEARED', 'HOOKING'].includes(target.lifecycle.state) && this.crewInLiftZone(target).length))) {
        s = 'AREA_NOT_CLEAR';
      } else if (held && !v.airborne && (held.lifecycle.state === 'PLACED' || this.time - this.landedAt < LANDED_SIGNAL_TIME)) s = 'CONTAINER_LANDED';
      else if (held && held.lifecycle.state === 'HOOKED') s = 'RAISE';
      else if (held && v.airborne && v.descending && v.loadClearance < SLOW_LOWER_HEIGHT) s = 'LOWER_SLOWLY';
      else if (held && v.airborne) s = this.manifest.get(held.instance.containerId)?.direction === 'EXPORT' ? 'MOVE_TOWARD_SHIP' : 'MOVE_TOWARD_DOCK';
      else if (!held && job.kind === 'DISCHARGE' && job.containerId && this.world.get(job.containerId)?.lifecycle.state === 'CLEARED') s = 'READY_TO_LIFT';
    }
    if (s !== this.signal) {
      this.signal = s;
      const sm = this.crew.signalman;
      if (sm) sm.signal = s;
      if (s === 'STOP' || s === 'READY_TO_LIFT' || s === 'AREA_NOT_CLEAR') this.say(`${sm?.name ?? 'Signalman'}: ${SIGNAL_TEXT[s]}${s === 'READY_TO_LIFT' && job.containerId ? `, ${job.containerId}` : ''}.`, s === 'READY_TO_LIFT' ? 'ok' : 'warn', 'CREW');
    }
    // The signalman stands on the waterside walkway abreast of the work, in the operator's view.
    const focus = v?.attachedId ? null : job.containerId ? this.world.get(job.containerId) : undefined;
    const z = focus ? focus.position.z : this.craneZ;
    const g = this.geometry;
    this.crew.signalPost = this.layout.walkwayPoint('STBD', Math.min(g.cargoMaxZ - 1, Math.max(g.cargoMinZ + 1, z + 2)));
  }

  /** Is the operator cleared to lift the job container (lashings off, nobody in the lift zone)? */
  crewClearance(containerId: string | null): boolean | null {
    if (!containerId) return null;
    const c = this.world.get(containerId);
    if (!c) return null;
    const st = c.lifecycle.state;
    if (st === 'SECURED' || st === 'UNLASHING') return false;
    if (st === 'CLEARED') return this.crewInLiftZone(c).length === 0;
    return null;
  }

  // ---------------------------------------------------------------------------
  // Operator display
  // ---------------------------------------------------------------------------

  /** The crane's current assignment for the HUD and cab display. */
  currentJob(): CraneJob {
    const v = this.plan.vessel;
    const held = [...this.world.containers.values()].find((c) => c.attached);
    const hatchStatus = (): CraneJob | null => {
      const b = [...this.hatchProcedures.keys()][0];
      if (b === undefined) return null;
      const h = this.hatches.condition(b);
      const doing = h === 'OPENING' ? 'opening' : h === 'CLOSING' ? 'closing' : this.hatchProcedures.get(b) === 'OPEN' ? 'knocking off cleats' : 'fitting cleats';
      return { kind: 'HATCH', containerId: null, from: null, to: null, targetSlot: null, status: `Hatch crew ${doing}, bay ${bayLabel(b)}: stand by` };
    };
    if (this.phase === 'LOAD' || (held && this.manifest.get(held.instance.containerId)?.direction === 'EXPORT')) {
      const id = held?.instance.containerId ?? this.loadJob;
      const e = id ? this.manifest.get(id) : undefined;
      if (e && e.assignedSlot) {
        const truck = id ? this.trucks.truckCarrying(id) : undefined;
        const status = held
          ? 'Land in assigned position'
          : e.lifecycle.state === 'BEING_LOADED'
            ? `Pick up from truck ${truck?.plate ?? ''} in lane ${truck?.lane ?? '?'}`
            : truck
              ? `Truck ${truck.plate} bringing it: ${this.trucks.status(truck).toLowerCase()}`
              : 'Waiting for the truck';
        return { kind: 'LOAD', containerId: id, from: held ? 'SPREADER' : (e.quayLocation ?? 'TERMINAL YARD'), to: formatSlot(v, e.assignedSlot), targetSlot: e.assignedSlot, status };
      }
      const hs = hatchStatus();
      if (hs) return hs;
      const securing = this.manifest.all().find((x) => x.lifecycle.state === 'SECURING');
      return {
        kind: 'NONE',
        containerId: null,
        from: null,
        to: null,
        targetSlot: null,
        status: this.phase === 'LOAD' ? (securing ? `Lashing gang securing ${securing.container.containerId}` : 'Waiting for the next container') : 'Port call complete',
      };
    }
    if (this.phase === 'COMPLETE') return { kind: 'NONE', containerId: null, from: null, to: null, targetSlot: null, status: 'Port call complete' };
    const heldImport = held ? this.manifest.get(held.instance.containerId) : undefined;
    const truckTo = (): string => {
      const t = this.acceptingTrucks()[0];
      return t ? `TRUCK ${t.plate} · LANE ${t.lane}` : 'QUAY TRUCK';
    };
    if (heldImport) {
      const t = this.acceptingTrucks()[0];
      return { kind: 'DISCHARGE', containerId: heldImport.container.containerId, from: 'SPREADER', to: truckTo(), targetSlot: null, status: t ? `Set down on the truck in lane ${t.lane}` : 'Truck coming: hold the box clear of the lanes' };
    }
    const rank = (e: ManifestEntry) => (e.lifecycle.state === 'CLEARED' ? 0 : this.lashing.isReleased(e.container.containerId) ? 1 : 2);
    const ready = this.activeImports().sort((a, b) => rank(a) - rank(b) || this.bayDistance(a.slot!.bayIndex) - this.bayDistance(b.slot!.bayIndex))[0];
    if (!ready) return hatchStatus() ?? { kind: 'NONE', containerId: null, from: null, to: null, targetSlot: null, status: 'Waiting for the lashing crew' };
    const id = ready.container.containerId;
    const st = ready.lifecycle.state;
    const crew = this.lashing.crewRestraints(id);
    const done = crew.filter((r) => r.state === 'RELEASED').length;
    return {
      kind: 'DISCHARGE',
      containerId: id,
      from: formatSlot(v, ready.slot!),
      to: truckTo(),
      targetSlot: null,
      status:
        st === 'CLEARED'
          ? 'Cleared: pick up'
          : this.lashing.isReleased(id)
            ? 'Unlashed: waiting for the crew to stand clear'
            : `Lashing gang unlashing (${done}/${crew.length} restraints off)`,
    };
  }

  // ---------------------------------------------------------------------------
  // Cargo world rules (called by the crane simulation)
  // ---------------------------------------------------------------------------

  private entryOf(c: WorldContainer): ManifestEntry | undefined {
    return this.manifest.get(c.instance.containerId);
  }

  onLifted(c: WorldContainer): void {
    const e = this.entryOf(c);
    if (!e) return;
    const id = e.container.containerId;
    if (e.slot) {
      this.stowage.remove(id);
      e.slot = null;
    }
    // Automatic twistlocks release as it lifts; everything else is already off.
    this.lashing.remove(id);
    for (const o of this.crew.ordersFor(id)) this.crew.cancel(o);
    const truck = this.trucks.cargoLifted(id);
    if (truck) this.say(`${id} lifted off truck ${truck.plate}. Truck departs once the spreader is clear.`, 'info', 'TRUCK');
    e.quayLocation = null;
    this.manifest.touch();
    // The crew can now start on whatever this one was covering.
    if (this.phase === 'DISCHARGE') this.topUpClearances();
  }

  /** The bay-plan position a landed container is standing in, if it is standing square in one. */
  slotAtPose(c: WorldContainer, pose: Pose): { slot: SlotRef; dx: number; dz: number; dy: number } | null {
    const type = c.instance.type;
    const cell = this.geometry.nearestCell(pose.position.x, pose.position.z, lengthUnits(type.size));
    if (!cell) return null;
    const bottom = pose.position.y - type.dimensions.height / 2;
    const zone = bottom >= 2.6 - 0.2 ? 'DECK' : 'HOLD';
    if (!this.geometry.rowsIn(zone).includes(cell.rowIndex)) return null;
    // Tier: the first tier whose base matches the landed height.
    const tiers = this.geometry.tiersIn(zone);
    for (let t = 0; t < tiers; t++) {
      const slot: SlotRef = { bayIndex: cell.bayIndex, half: cell.half, rowIndex: cell.rowIndex, zone, tierIndex: t };
      const halves = cell.half === 'BOTH' ? ([0, 1] as const) : cell.half === 'FORE' ? ([0] as const) : ([1] as const);
      const bases = halves.map((h) => this.stowage.cellBaseY(cell.bayIndex, cell.rowIndex, zone, t, h));
      if (bases.some((b) => Number.isNaN(b))) return null;
      const base = Math.max(...bases);
      if (Math.abs(bottom - base) < LEVEL_TOLERANCE) return { slot, dx: cell.dx, dz: cell.dz, dy: bottom - base };
    }
    return null;
  }

  validatePlacement(c: WorldContainer, pose: Pose): PlacementVerdict {
    const e = this.entryOf(c);
    const v = this.plan.vessel;
    const type = c.instance.type;
    const bottom = pose.position.y - type.dimensions.height / 2;
    const onQuay = pose.position.x < QUAY_EDGE_X && Math.abs(bottom - QUAY_TOP_Y) < LEVEL_TOLERANCE;
    const assigned = e?.assignedSlot && !e.slot ? e.assignedSlot : null;

    if (!assigned) {
      // Discharged (or re-handled) cargo goes onto a truck's chassis.
      const t = this.truckUnder(c, pose);
      if (!t) {
        if (onQuay) return { ok: false, reason: 'Set down on a truck chassis, not the quay deck', location: 'GROUND', label: null };
        return { ok: false, reason: pose.position.x >= QUAY_EDGE_X ? 'No stowage assignment: discharge to a quay truck' : 'Set down on a truck chassis, not on other cargo', location: 'GROUND', label: null };
      }
      const off = this.trucks.offsetOf(t, pose.position, pose.yaw);
      const yawErr = wrapHalfTurn(off.yaw);
      const label = `TRUCK ${t.plate} · LANE ${t.lane}`;
      const guide: PlacementGuide = {
        target: label,
        width: type.dimensions.width,
        targetWidth: type.dimensions.width + 2 * CHASSIS_TOLERANCE,
        offsetX: off.across,
        marginMinus: CHASSIS_TOLERANCE + off.across,
        marginPlus: CHASSIS_TOLERANCE - off.across,
        yawErrorDeg: (yawErr * 180) / Math.PI,
        yawLimitDeg: (CHASSIS_YAW_TOLERANCE * 180) / Math.PI,
        offsetZ: off.along,
        zLimit: CHASSIS_TOLERANCE,
      };
      const verdict = (reason: string | null): PlacementVerdict => ({ ok: !reason, reason, location: 'TRUCK', label, guide });
      if (t.mission !== 'DISCHARGE' || t.cargoId) return verdict(`Truck ${t.plate} is not taking cargo`);
      if (t.state !== 'PARKED') return verdict(`Truck ${t.plate} not parked: wait for it to stop`);
      if (Math.abs(off.across) > CHASSIS_TOLERANCE || Math.abs(off.along) > CHASSIS_TOLERANCE) return verdict('Not on the chassis cones: lift and realign');
      if (Math.abs(yawErr) > CHASSIS_YAW_TOLERANCE) return verdict('Not square to the chassis');
      return verdict(null);
    }

    if (onQuay) return { ok: false, reason: `Load to ${formatSlot(v, assigned)}`, location: 'GROUND', label: null };
    const at = this.slotAtPose(c, pose);
    if (!at) return { ok: false, reason: `Not seated in a stowage position: load to ${formatSlot(v, assigned)}`, location: 'SHIP', label: null };
    if (!sameSlot(at.slot, assigned)) return { ok: false, reason: `Wrong position ${formatSlot(v, at.slot)}: assigned ${formatSlot(v, assigned)}`, location: 'SHIP', label: formatSlot(v, at.slot) };
    if (Math.abs(at.dx) > SLOT_TOLERANCE || Math.abs(at.dz) > SLOT_TOLERANCE || Math.abs(wrapHalfTurn(pose.yaw)) > SLOT_YAW_TOLERANCE) {
      return { ok: false, reason: 'Not seated on the cones: lift and realign', location: 'SHIP', label: formatSlot(v, at.slot) };
    }
    if (at.slot.zone === 'DECK' && this.geometry.onHatch(at.slot.rowIndex) && !this.hatchSecured(at.slot.bayIndex)) {
      return { ok: false, reason: 'Hatch cover not closed and cleated', location: 'SHIP', label: formatSlot(v, at.slot) };
    }
    const violations = this.deps.validateLoading({ containerId: c.instance.containerId, type, grossMass: c.instance.grossMass }, at.slot, { assignedSlot: assigned });
    if (violations.length) return { ok: false, reason: violations[0].message, location: 'SHIP', label: formatSlot(v, at.slot) };
    return { ok: true, reason: null, location: 'SHIP', label: formatSlot(v, at.slot) };
  }

  seatingTarget(c: WorldContainer, pose: Pose): SeatingTarget | null {
    if (pose.position.x < QUAY_EDGE_X) {
      // Chassis cones guide a box landed close to a waiting truck's centre.
      const t = this.truckUnder(c, pose);
      if (!t || !this.trucks.accepting(t)) return null;
      const off = this.trucks.offsetOf(t, pose.position, pose.yaw);
      this.measureLanding(c, Math.hypot(off.across, off.along));
      if (Math.hypot(off.across, off.along) > SEAT_CAPTURE || Math.abs(wrapHalfTurn(off.yaw)) > 0.08) return null;
      const p = this.trucks.trailerPose(t);
      return { x: p.x, z: p.z, yaw: p.yaw + Math.round(off.yaw / Math.PI) * Math.PI };
    }
    const cell = this.geometry.nearestCell(pose.position.x, pose.position.z, lengthUnits(c.instance.type.size));
    if (cell) this.measureLanding(c, Math.hypot(cell.dx, cell.dz));
    if (!cell || Math.hypot(cell.dx, cell.dz) > SEAT_CAPTURE || Math.abs(wrapHalfTurn(pose.yaw)) > 0.08) return null;
    return { x: this.geometry.rowX(cell.rowIndex), z: this.geometry.slotZ(cell.bayIndex, cell.half), yaw: Math.round(pose.yaw / Math.PI) * Math.PI };
  }

  /**
   * Set-down target for the alignment sensor while a container is hoisted:
   * its assigned stowage position when loading, otherwise the nearest truck
   * waiting for discharge cargo. Read-only and valid at any height.
   */
  approachTarget(c: WorldContainer, pose: Pose): ApproachTarget | null {
    const e = this.entryOf(c);
    const dims = c.instance.type.dimensions;
    const assigned = e?.assignedSlot && !e.slot ? e.assignedSlot : null;
    if (assigned) {
      return {
        label: formatSlot(this.plan.vessel, assigned),
        x: this.geometry.rowX(assigned.rowIndex),
        z: this.geometry.slotZ(assigned.bayIndex, assigned.half),
        yaw: Math.round(pose.yaw / Math.PI) * Math.PI,
        length: dims.length,
        width: dims.width,
        tolerance: SLOT_TOLERANCE,
        yawTolerance: SLOT_YAW_TOLERANCE,
        capture: SEAT_CAPTURE,
      };
    }
    let best: { t: Truck; d: number } | null = null;
    for (const t of this.trucks.active()) {
      if (!this.trucks.accepting(t)) continue;
      const p = this.trucks.trailerPose(t);
      const d = Math.hypot(p.x - pose.position.x, p.z - pose.position.z);
      if (!best || d < best.d) best = { t, d };
    }
    if (!best) return null;
    const p = this.trucks.trailerPose(best.t);
    return {
      label: `TRUCK ${best.t.plate} · LANE ${best.t.lane}`,
      x: p.x,
      z: p.z,
      yaw: p.yaw,
      length: dims.length,
      width: dims.width,
      tolerance: CHASSIS_TOLERANCE,
      yawTolerance: CHASSIS_YAW_TOLERANCE,
      capture: SEAT_CAPTURE,
    };
  }

  /** First touchdown after a landing: how far off the target centre the operator set it down. */
  private measureLanding(c: WorldContainer, error: number): void {
    const m = this.move;
    if (!m || !m.measuring || m.containerId !== c.instance.containerId) return;
    m.landingError = error;
    m.measuring = false;
  }

  private recordMove(e: ManifestEntry, to: 'TRUCK' | 'HOLD' | 'DECK'): void {
    const id = e.container.containerId;
    const m = this.move?.containerId === id ? this.move : null;
    this.move = null;
    this.moved.add(id);
    if (e.direction !== 'IMPORT' && e.direction !== 'EXPORT') return;
    this.emitRecord({
      type: 'MOVE',
      containerId: id,
      direction: e.direction,
      size: e.container.type.size,
      grossMass: e.container.grossMass,
      to,
      landingError: m?.landingError ?? null,
      landingSpeed: m?.landingSpeed ?? 0,
      collisions: m?.collisions ?? 0,
      worstCollision: m?.worstCollision ?? 0,
    });
  }

  onReleased(c: WorldContainer, verdict: PlacementVerdict): void {
    const e = this.entryOf(c);
    if (!e) return;
    const id = c.instance.containerId;
    if (verdict.location === 'SHIP' && e.assignedSlot) {
      this.recordMove(e, e.assignedSlot.zone === 'HOLD' ? 'HOLD' : 'DECK');
      this.stowage.place({ containerId: id, slot: e.assignedSlot, type: e.container.type, grossMass: e.container.grossMass });
      e.slot = e.assignedSlot;
      e.lifecycle.transition('POSITIONED');
      e.lifecycle.transition('SECURING');
      const q = this.exportQueue.indexOf(id);
      if (q >= 0) this.exportQueue.splice(q, 1);
      // Automatic twistlocks lock as it lands; the lashing gang does the rest.
      this.lashing.fit(id, e.slot, e.container.type, 'RELEASED');
      if (e.slot.zone === 'HOLD') {
        this.say(`${id} positioned in the cell guides at ${formatSlot(this.plan.vessel, e.slot)}.`, 'ok');
        this.finishSecuring(e);
      } else {
        this.postContainerWork(e, 'SECURE');
        this.refreshLashingStatus(id);
        this.say(`${id} positioned at ${formatSlot(this.plan.vessel, e.slot)}. Lashing gang securing.`, 'ok');
      }
    } else if (verdict.location === 'TRUCK') {
      const t = this.truckUnder(c, { position: c.position, yaw: c.yaw });
      e.lifecycle.transition('ON_TRUCK');
      if (t) this.trucks.cargoPlaced(t, c);
      e.quayLocation = verdict.label;
      if (e.direction === 'IMPORT' && e.transferredAt === null) {
        e.transferredAt = this.time;
        this.recordMove(e, 'TRUCK');
        this.say(`${id} discharged to ${verdict.label}. ${this.remainingImports().length} left to discharge.`, 'ok');
      }
    } else {
      e.lifecycle.transition('AWAITING_TRUCK');
      e.quayLocation = verdict.label;
      if (e.direction === 'IMPORT' && e.transferredAt === null) {
        e.transferredAt = this.time;
        this.say(`${id} discharged to ${verdict.label}. ${this.remainingImports().length} left to discharge.`, 'ok');
      }
    }
    this.manifest.touch();
  }
}
