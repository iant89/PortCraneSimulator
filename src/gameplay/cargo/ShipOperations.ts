import type { Vec3 } from '../../engine/math/vec3';
import { wrapHalfTurn, type SpreaderEvent } from '../spreader/SpreaderSystem';
import type { CraneConfig } from '../crane/CraneConfig';
import type { CraneSimulation } from '../simulation/CraneSimulation';
import {
  CargoWorld,
  footprintOf,
  pointFootprintDistance,
  type CargoWorldRules,
  type PlacementGuide,
  type PlacementVerdict,
  type Pose,
  type SeatingTarget,
  type WorldContainer,
} from '../simulation/CargoWorld';
import { ContainerLifecycle } from './ContainerLifecycle';
import { lengthUnits } from './ContainerTypes';
import { CargoDependencySystem } from './CargoDependencySystem';
import { CargoManifestSystem, type ManifestEntry } from './CargoManifestSystem';
import { IMPORT_LANES_X, type PortCallPlan } from './CargoGenerator';
import { HatchCoverSystem } from './HatchCovers';
import { Stowage } from './Stowage';
import { BAY_PITCH, formatSlot, sameSlot, VesselGeometry, type SlotRef, type VesselPlacement } from './Vessel';
import { DeckLayout } from '../crew/DeckLayout';
import { groundCrewConfig, type GroundCrewConfig, type GroundCrewOverrides } from '../crew/GroundCrewConfig';
import { GroundCrewSystem, SIGNAL_TEXT, type CrewMember, type CrewSignal, type CrewStep, type WorkOrder } from '../crew/GroundCrewSystem';
import { LashingSystem, type Restraint } from '../lashing/LashingSystem';
import { SafetySystem, VIOLATION_LABEL } from '../safety/SafetySystem';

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
 * Trucks (Stage 5) still stand in as quay transfer lanes.
 */

export type OperationsPhase = 'DISCHARGE' | 'LOAD' | 'COMPLETE';

export interface OperationsEvent {
  text: string;
  level: 'info' | 'ok' | 'warn';
  from?: 'CMS' | 'CREW' | 'SAFETY';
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
/** Slack beyond the painted lane edge (m): lines are 0.15 m wide. */
const LANE_LINE_TOLERANCE = 0.1;
const QUAY_YAW_TOLERANCE = (6 * Math.PI) / 180;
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
  phase: OperationsPhase = 'DISCHARGE';
  /** Crane-side position for job selection (gantry z), m. */
  craneZ = 0;
  time = 0;
  /** Imports the crane cannot handle (e.g. over the crane's rated capacity). */
  readonly skipped = new Map<string, string>();
  /** Current hand signal from the signalman. */
  signal: CrewSignal = 'NONE';
  view: CraneView | null = null;
  private readonly events: OperationsEvent[] = [];
  private loadJob: string | null = null;
  private readonly hatchProcedures = new Map<number, HatchProcedure>();
  private landedAt = -Infinity;
  private stopSince: number | null = null;
  private stopViolated = false;
  private readonly underLoad = new Set<string>();

  constructor(
    readonly plan: PortCallPlan,
    public crane: CraneConfig,
    crew: GroundCrewOverrides = {},
    world?: CargoWorld,
  ) {
    this.crewConfig = groundCrewConfig(crew);
    this.geometry = new VesselGeometry(plan.vessel, BERTH_PLACEMENT);
    this.stowage = new Stowage(this.geometry);
    this.deps = new CargoDependencySystem(this.geometry, this.stowage);
    this.manifest = new CargoManifestSystem(plan.vessel, plan.identity, plan.port, plan.rotation);
    this.world = world ?? new CargoWorld(-25);
    this.layout = new DeckLayout(this.geometry);
    this.lashing = new LashingSystem(this.layout, this.stowage, this.crewConfig.reach);
    this.safety = new SafetySystem(this.crewConfig.safety);
    this.crew = new GroundCrewSystem(this.layout, this.crewConfig);
    this.buildWorld();
    this.hatches = new HatchCoverSystem(this.geometry, this.layout, this.crewConfig.hatch, this.world);
    this.wireSystems();
    this.world.rules = this;
    this.update(0);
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
      const position = g.arrivalSlot
        ? this.stowage.centreOf(g.arrivalSlot, g.instance.type)
        : { x: g.staging!.x, y: QUAY_TOP_Y + g.instance.type.dimensions.height / 2, z: g.staging!.z };
      w.addContainer({ instance: g.instance, lifecycle, position, yaw: 0, attached: false });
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
        quayLocation: g.staging?.label ?? null,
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
          this.say(`Hatch open, bay ${bayLabel(b)}. Hold clear for the crane.`, 'ok', 'CREW');
        } else if (!h.cleatsReleased(b)) this.postCleatWork(b, false);
        else this.postHatchDrive(b, true);
      } else {
        const c = h.cover(b);
        if (c.angle > 0) this.postHatchDrive(b, false);
        else if (!h.cleatsFitted(b)) this.postCleatWork(b, true);
        else {
          this.hatchProcedures.delete(b);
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

  private nextLoad(): ManifestEntry | null {
    const zoneRank = (e: ManifestEntry) => (e.assignedSlot!.zone === 'HOLD' ? 0 : 1);
    const ready = this.remainingExports()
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

  private callForwardLoad(): void {
    if (this.loadJob) return;
    const e = this.nextLoad();
    if (!e) return;
    const s = e.assignedSlot!;
    const id = e.container.containerId;
    const limit = this.craneLimitation(e);
    if (limit) {
      this.skipped.set(id, limit);
      this.say(`${id} cannot be worked by this crane: ${limit}.`, 'warn');
      return;
    }
    const holdLeft = this.remainingExports().some((x) => x.assignedSlot!.bayIndex === s.bayIndex && x.assignedSlot!.zone === 'HOLD');
    if (this.hatchBusy(s.bayIndex)) return;
    if (s.zone === 'HOLD' && !this.deps.hatchOpen(s.bayIndex)) {
      if (this.deps.canOpenHatch(s.bayIndex)) this.requestHatch('OPEN', s.bayIndex);
      return;
    }
    if (s.zone === 'DECK' && this.geometry.onHatch(s.rowIndex) && !this.hatchSecured(s.bayIndex)) {
      if (!holdLeft && !this.securingInHold(s.bayIndex)) this.requestHatch('CLOSE', s.bayIndex);
      return;
    }
    e.lifecycle.transition('BEING_LOADED');
    this.loadJob = id;
    this.manifest.touch();
    this.say(`Load ${id} (${e.container.type.label}, ${(e.container.grossMass / 1000).toFixed(1)} t) from ${e.quayLocation} to ${formatSlot(this.plan.vessel, s)}.`, 'info');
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
    if (this.phase === 'DISCHARGE') {
      if (!this.hatchBusy()) this.topUpClearances();
      const left = this.remainingImports().length;
      const inHand = [...this.world.containers.values()].some((c) => c.attached);
      if (left === 0 && !inHand) {
        this.phase = 'LOAD';
        this.say(`Discharge complete. ${this.remainingExports().length} export containers to load.`, 'ok');
      }
    }
    if (this.phase === 'LOAD') {
      this.callForwardLoad();
      if (!this.loadJob && this.remainingExports().length === 0 && !this.securingPending() && !this.hatchBusy()) {
        const open = [...Array(this.geometry.vessel.bays).keys()].filter((b) => this.hatches.condition(b) !== 'CLOSED_CLEATED');
        if (open.length) {
          this.requestHatch('CLOSE', open[0]);
          return;
        }
        this.phase = 'COMPLETE';
        this.say(`Port call complete: every container secured, hatches closed. ${this.plan.identity.name} ready for departure.`, 'ok');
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
    this.say(`${VIOLATION_LABEL[kind]}: ${text}${r.warning ? ' Warning issued.' : ` Fine ${r.penalty.toLocaleString('en-GB')} cr.`}`, 'warn', 'SAFETY');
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
        break;
      }
      case 'PLACED':
        this.landedAt = this.time;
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
      else if (!held && target && (v.spreaderLanded || v.loadClearance < 4) && (['SECURED', 'UNLASHING'].includes(target.lifecycle.state) || (this.manifest.get(target.instance.containerId)?.slot && this.crewInLiftZone(target).length))) {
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
        return { kind: 'LOAD', containerId: id, from: e.quayLocation ?? 'SPREADER', to: formatSlot(v, e.assignedSlot), targetSlot: e.assignedSlot, status: held ? 'Land in assigned position' : 'Pick up from staging lane' };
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
    if (heldImport) return { kind: 'DISCHARGE', containerId: heldImport.container.containerId, from: 'SPREADER', to: 'QUAY TRANSFER LANES', targetSlot: null, status: 'Set down in a transfer lane' };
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
      to: 'QUAY TRANSFER LANES',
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
      // Discharged (or re-handled) cargo goes to the quay transfer lanes.
      if (!onQuay) return { ok: false, reason: pose.position.x >= QUAY_EDGE_X ? 'No stowage assignment: discharge to the quay transfer lanes' : 'Set down on the quay deck, not on other cargo', location: 'GROUND', label: null };
      const [x0, x1] = IMPORT_LANES_X;
      const half = type.dimensions.width / 2;
      const marginMinus = pose.position.x - half - x0;
      const marginPlus = x1 - (pose.position.x + half);
      const yawErr = wrapHalfTurn(pose.yaw);
      const guide: PlacementGuide = {
        target: 'TRANSFER LANES',
        width: type.dimensions.width,
        targetWidth: x1 - x0,
        offsetX: pose.position.x - (x0 + x1) / 2,
        marginMinus,
        marginPlus,
        yawErrorDeg: (yawErr * 180) / Math.PI,
        yawLimitDeg: (QUAY_YAW_TOLERANCE * 180) / Math.PI,
      };
      // The painted lines are 15 cm wide: standing on a line counts as inside.
      if (marginMinus < -LANE_LINE_TOLERANCE || marginPlus < -LANE_LINE_TOLERANCE) return { ok: false, reason: 'Outside the quay transfer lanes', location: 'GROUND', label: null, guide };
      if (Math.abs(yawErr) > QUAY_YAW_TOLERANCE) return { ok: false, reason: 'Not square to the transfer lanes', location: 'GROUND', label: null, guide };
      const lane = Math.round((pose.position.x - x0 - 1.5) / 3) + 1;
      return { ok: true, reason: null, location: 'GROUND', label: `TRANSFER LANE ${lane}`, guide };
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
    if (pose.position.x < QUAY_EDGE_X) return null;
    const cell = this.geometry.nearestCell(pose.position.x, pose.position.z, lengthUnits(c.instance.type.size));
    if (!cell || Math.hypot(cell.dx, cell.dz) > SEAT_CAPTURE || Math.abs(wrapHalfTurn(pose.yaw)) > 0.08) return null;
    return { x: this.geometry.rowX(cell.rowIndex), z: this.geometry.slotZ(cell.bayIndex, cell.half), yaw: Math.round(pose.yaw / Math.PI) * Math.PI };
  }

  onReleased(c: WorldContainer, verdict: PlacementVerdict): void {
    const e = this.entryOf(c);
    if (!e) return;
    const id = c.instance.containerId;
    if (verdict.location === 'SHIP' && e.assignedSlot) {
      this.stowage.place({ containerId: id, slot: e.assignedSlot, type: e.container.type, grossMass: e.container.grossMass });
      e.slot = e.assignedSlot;
      e.lifecycle.transition('POSITIONED');
      e.lifecycle.transition('SECURING');
      if (this.loadJob === id) this.loadJob = null;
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
