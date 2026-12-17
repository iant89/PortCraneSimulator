import { wrapHalfTurn } from '../spreader/SpreaderSystem';
import type { CraneConfig } from '../crane/CraneConfig';
import { CargoWorld, type CargoWorldRules, type PlacementVerdict, type Pose, type SeatingTarget, type WorldContainer } from '../simulation/CargoWorld';
import { ContainerLifecycle } from './ContainerLifecycle';
import { lengthUnits } from './ContainerTypes';
import { CargoDependencySystem } from './CargoDependencySystem';
import { CargoManifestSystem, type ManifestEntry } from './CargoManifestSystem';
import { IMPORT_LANES_X, type PortCallPlan } from './CargoGenerator';
import { Stowage } from './Stowage';
import { formatSlot, sameSlot, VesselGeometry, type SlotRef, type VesselPlacement } from './Vessel';

/**
 * Crane management system for a port call (spec §12.3, §26): owns the
 * manifest, the bay plan and the dependency graph, decides which container
 * the crane works next, and validates every placement. It is the cargo
 * world's rule set, so the crane simulation consults it when the spreader
 * lifts, lands and releases containers.
 *
 * Until the ground crew (Stage 4) and trucks (Stage 5) exist, short timed
 * stand-ins do the lashing work and the hatch covers; the dependency rules
 * they obey are the real ones.
 */

export type OperationsPhase = 'DISCHARGE' | 'LOAD' | 'COMPLETE';

export type CrewTask =
  | { kind: 'UNLASH'; containerId: string; remaining: number }
  | { kind: 'SECURE'; containerId: string; remaining: number }
  | { kind: 'HATCH_OPEN'; bayIndex: number; remaining: number; duration: number }
  | { kind: 'HATCH_CLOSE'; bayIndex: number; remaining: number; duration: number };

export interface OperationsEvent {
  text: string;
  level: 'info' | 'ok' | 'warn';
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

export interface ShipOperationsTiming {
  /** Lashing crew stand-in: time to unlash one container, s. */
  unlash: number;
  /** Time to fit lashings / twistlocks after loading, s. */
  secure: number;
  /** Hatch cover lift or replace, s. */
  hatch: number;
}

export const DEFAULT_TIMING: ShipOperationsTiming = { unlash: 10, secure: 8, hatch: 16 };

/** Quay apron surface and edge, m. */
export const QUAY_EDGE_X = 18;
export const QUAY_TOP_Y = 0;
/** Where the ship lies: port side against the fenders. */
export const BERTH_PLACEMENT: VesselPlacement = { portSideX: QUAY_EDGE_X + 1.5, cargoCentreZ: 0 };

/** Placement tolerances: cones and cell guides take up only a few centimetres. */
const SLOT_TOLERANCE = 0.12;
const SLOT_YAW_TOLERANCE = (2.5 * Math.PI) / 180;
const SEAT_CAPTURE = 0.35;
const QUAY_YAW_TOLERANCE = (6 * Math.PI) / 180;
const LEVEL_TOLERANCE = 0.06;
/** Containers being unlashed or cleared ahead of the crane. */
const CLEARANCE_AHEAD = 2;

export class ShipOperations implements CargoWorldRules {
  readonly geometry: VesselGeometry;
  readonly stowage: Stowage;
  readonly deps: CargoDependencySystem;
  readonly manifest: CargoManifestSystem;
  readonly world: CargoWorld;
  phase: OperationsPhase = 'DISCHARGE';
  readonly tasks: CrewTask[] = [];
  /** Crane-side position for job selection (gantry z), m. */
  craneZ = 0;
  time = 0;
  /** Imports the crane cannot handle (e.g. over the crane's rated capacity). */
  readonly skipped = new Map<string, string>();
  private readonly events: OperationsEvent[] = [];
  private loadJob: string | null = null;

  constructor(
    readonly plan: PortCallPlan,
    public crane: CraneConfig,
    readonly timing: ShipOperationsTiming = DEFAULT_TIMING,
    world?: CargoWorld,
  ) {
    this.geometry = new VesselGeometry(plan.vessel, BERTH_PLACEMENT);
    this.stowage = new Stowage(this.geometry);
    this.deps = new CargoDependencySystem(this.geometry, this.stowage);
    this.manifest = new CargoManifestSystem(plan.vessel, plan.identity, plan.port, plan.rotation);
    this.world = world ?? new CargoWorld(-25);
    this.buildWorld();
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

  /** Gantry travel along the berth that reaches every bay and staging spot, m. */
  gantryRange(): [number, number] {
    const g = this.geometry;
    return [g.bayCentreZ(0) - 4, g.bayCentreZ(g.vessel.bays - 1) + 4];
  }

  drainEvents(): OperationsEvent[] {
    return this.events.splice(0, this.events.length);
  }

  private say(text: string, level: OperationsEvent['level'] = 'info'): void {
    this.events.push({ text, level });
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

  private hatchTaskFor(bayIndex: number): CrewTask | undefined {
    return this.tasks.find((t) => (t.kind === 'HATCH_OPEN' || t.kind === 'HATCH_CLOSE') && t.bayIndex === bayIndex);
  }

  private startHatch(kind: 'HATCH_OPEN' | 'HATCH_CLOSE', bayIndex: number): void {
    if (this.hatchTaskFor(bayIndex)) return;
    this.tasks.push({ kind, bayIndex, remaining: this.timing.hatch, duration: this.timing.hatch });
    const bay = String(4 * bayIndex + 2).padStart(2, '0');
    this.say(kind === 'HATCH_OPEN' ? `Hatch crew lifting hatch cover, bay ${bay}.` : `Hatch crew replacing hatch cover, bay ${bay}.`, 'info');
  }

  /** Containers in hand or being prepared for the crane. */
  private activeImports(): ManifestEntry[] {
    return this.remainingImports().filter((e) => ['UNLASHING', 'CLEARED', 'HOOKING', 'HOOKED'].includes(e.lifecycle.state));
  }

  private topUpClearances(): void {
    let active = this.activeImports().length;
    for (const e of this.nextDischargeCandidates()) {
      if (active >= CLEARANCE_AHEAD) break;
      const id = e.container.containerId;
      const limit = this.craneLimitation(e);
      if (limit) {
        this.skipped.set(id, limit);
        this.say(`${id} cannot be worked by this crane: ${limit}.`, 'warn');
        continue;
      }
      const blockers = this.deps.dischargeBlockers(id);
      if (blockers.some((b) => b.kind === 'HATCH')) {
        if (this.deps.canOpenHatch(e.slot!.bayIndex)) this.startHatch('HATCH_OPEN', e.slot!.bayIndex);
        // Wait for the hatch before preparing anything else in the hold.
        break;
      }
      e.lifecycle.transition('UNLASHING');
      this.tasks.push({ kind: 'UNLASH', containerId: id, remaining: this.timing.unlash });
      this.say(`Lashing crew unlashing ${id} at ${formatSlot(this.plan.vessel, e.slot!)}.`, 'info');
      active++;
    }
  }

  private nextLoad(): ManifestEntry | null {
    const zoneRank = (e: ManifestEntry) => (e.assignedSlot!.zone === 'HOLD' ? 0 : 1);
    const ready = this.remainingExports()
      .filter((e) => {
        const s = e.assignedSlot!;
        // Supports present and nothing in the way, ignoring the hatch (the crew can move it).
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
    if (s.zone === 'HOLD' && !this.deps.hatchOpen(s.bayIndex)) {
      if (this.deps.canOpenHatch(s.bayIndex)) this.startHatch('HATCH_OPEN', s.bayIndex);
      return;
    }
    if (s.zone === 'DECK' && this.geometry.onHatch(s.rowIndex) && this.deps.hatchOpen(s.bayIndex)) {
      if (!holdLeft) this.startHatch('HATCH_CLOSE', s.bayIndex);
      return;
    }
    e.lifecycle.transition('BEING_LOADED');
    this.loadJob = id;
    this.manifest.touch();
    this.say(`Load ${id} (${e.container.type.label}, ${(e.container.grossMass / 1000).toFixed(1)} t) from ${e.quayLocation} to ${formatSlot(this.plan.vessel, s)}.`, 'info');
  }

  /** Advance crew stand-ins and the job plan. Call once per physics step (or with any dt). */
  update(dt: number): void {
    this.time += dt;
    for (const t of [...this.tasks]) {
      t.remaining -= dt;
      if (t.remaining > 0) continue;
      this.tasks.splice(this.tasks.indexOf(t), 1);
      this.finishTask(t);
    }
    if (this.hatchBusy()) return;
    if (this.phase === 'DISCHARGE') {
      this.topUpClearances();
      const left = this.remainingImports().length;
      const inHand = this.world.containers.size && [...this.world.containers.values()].some((c) => c.attached);
      if (left === 0 && !inHand) {
        this.phase = 'LOAD';
        this.say(`Discharge complete. ${this.remainingExports().length} export containers to load.`, 'ok');
      }
    }
    if (this.phase === 'LOAD') {
      this.callForwardLoad();
      if (!this.loadJob && this.remainingExports().length === 0 && !this.tasks.some((t) => t.kind === 'SECURE')) {
        const open = [...this.deps.openHatches];
        if (open.length) {
          this.startHatch('HATCH_CLOSE', open[0]);
          return;
        }
        this.phase = 'COMPLETE';
        this.say(`Port call complete: ${this.plan.identity.name} ready for departure.`, 'ok');
      }
    }
  }

  private hatchBusy(): boolean {
    return this.tasks.some((t) => t.kind === 'HATCH_OPEN' || t.kind === 'HATCH_CLOSE');
  }

  private finishTask(t: CrewTask): void {
    switch (t.kind) {
      case 'UNLASH': {
        const e = this.manifest.get(t.containerId)!;
        if (e.lifecycle.state === 'UNLASHING') e.lifecycle.transition('CLEARED');
        this.say(`${t.containerId} cleared for lifting. Crew clear.`, 'ok');
        break;
      }
      case 'SECURE': {
        const e = this.manifest.get(t.containerId)!;
        if (e.lifecycle.state === 'SECURING') e.lifecycle.transition('FULLY_SECURED');
        this.say(`${t.containerId} secured at ${formatSlot(this.plan.vessel, e.slot!)}.`, 'ok');
        break;
      }
      case 'HATCH_OPEN':
        this.deps.openHatches.add(t.bayIndex);
        this.world.setStaticEnabled(this.geometry.hatchId(t.bayIndex), false);
        this.say(`Hatch cover off, bay ${String(4 * t.bayIndex + 2).padStart(2, '0')}. Hold open.`, 'ok');
        break;
      case 'HATCH_CLOSE':
        this.deps.openHatches.delete(t.bayIndex);
        this.world.setStaticEnabled(this.geometry.hatchId(t.bayIndex), true);
        this.say(`Hatch cover on, bay ${String(4 * t.bayIndex + 2).padStart(2, '0')}.`, 'ok');
        break;
    }
    this.manifest.touch();
  }

  /** Progress 0 (closed) … 1 (open) of a hatch cover, for animation. */
  hatchOpenness(bayIndex: number): number {
    const t = this.hatchTaskFor(bayIndex);
    if (t && (t.kind === 'HATCH_OPEN' || t.kind === 'HATCH_CLOSE')) {
      const p = 1 - t.remaining / t.duration;
      return t.kind === 'HATCH_OPEN' ? p : 1 - p;
    }
    return this.deps.hatchOpen(bayIndex) ? 1 : 0;
  }

  /** The crane's current assignment for the HUD and cab display. */
  currentJob(): CraneJob {
    const v = this.plan.vessel;
    const held = [...this.world.containers.values()].find((c) => c.attached);
    if (this.hatchBusy()) {
      const t = this.tasks.find((x) => x.kind === 'HATCH_OPEN' || x.kind === 'HATCH_CLOSE')! as Extract<CrewTask, { kind: 'HATCH_OPEN' | 'HATCH_CLOSE' }>;
      return { kind: 'HATCH', containerId: null, from: null, to: null, targetSlot: null, status: `Hatch crew at work, bay ${String(4 * t.bayIndex + 2).padStart(2, '0')}: stand by` };
    }
    if (this.phase === 'LOAD' || (held && this.manifest.get(held.instance.containerId)?.direction === 'EXPORT')) {
      const id = held?.instance.containerId ?? this.loadJob;
      const e = id ? this.manifest.get(id) : undefined;
      if (e && e.assignedSlot) {
        return { kind: 'LOAD', containerId: id, from: e.quayLocation ?? 'SPREADER', to: formatSlot(v, e.assignedSlot), targetSlot: e.assignedSlot, status: held ? 'Land in assigned position' : 'Pick up from staging lane' };
      }
      return { kind: 'NONE', containerId: null, from: null, to: null, targetSlot: null, status: this.phase === 'LOAD' ? 'Waiting for the next container' : 'Port call complete' };
    }
    if (this.phase === 'COMPLETE') return { kind: 'NONE', containerId: null, from: null, to: null, targetSlot: null, status: 'Port call complete' };
    const heldImport = held ? this.manifest.get(held.instance.containerId) : undefined;
    if (heldImport) return { kind: 'DISCHARGE', containerId: heldImport.container.containerId, from: 'SPREADER', to: 'QUAY TRANSFER LANES', targetSlot: null, status: 'Set down in a transfer lane' };
    const ready = this.activeImports().sort((a, b) => Number(b.lifecycle.state === 'CLEARED') - Number(a.lifecycle.state === 'CLEARED'))[0];
    if (!ready) return { kind: 'NONE', containerId: null, from: null, to: null, targetSlot: null, status: 'Waiting for the lashing crew' };
    return {
      kind: 'DISCHARGE',
      containerId: ready.container.containerId,
      from: formatSlot(v, ready.slot!),
      to: 'QUAY TRANSFER LANES',
      targetSlot: null,
      status: ready.lifecycle.state === 'CLEARED' ? 'Cleared: pick up' : 'Lashing crew unlashing',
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
    if (e.slot) {
      this.stowage.remove(e.container.containerId);
      e.slot = null;
    }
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
      if (pose.position.x - type.dimensions.width / 2 < x0 || pose.position.x + type.dimensions.width / 2 > x1) return { ok: false, reason: 'Outside the quay transfer lanes', location: 'GROUND', label: null };
      if (Math.abs(wrapHalfTurn(pose.yaw)) > QUAY_YAW_TOLERANCE) return { ok: false, reason: 'Not square to the transfer lanes', location: 'GROUND', label: null };
      const lane = Math.round((pose.position.x - x0 - 1.5) / 3) + 1;
      return { ok: true, reason: null, location: 'GROUND', label: `TRANSFER LANE ${lane}` };
    }

    if (onQuay) return { ok: false, reason: `Load to ${formatSlot(v, assigned)}`, location: 'GROUND', label: null };
    const at = this.slotAtPose(c, pose);
    if (!at) return { ok: false, reason: `Not seated in a stowage position: load to ${formatSlot(v, assigned)}`, location: 'SHIP', label: null };
    if (!sameSlot(at.slot, assigned)) return { ok: false, reason: `Wrong position ${formatSlot(v, at.slot)}: assigned ${formatSlot(v, assigned)}`, location: 'SHIP', label: formatSlot(v, at.slot) };
    if (Math.abs(at.dx) > SLOT_TOLERANCE || Math.abs(at.dz) > SLOT_TOLERANCE || Math.abs(wrapHalfTurn(pose.yaw)) > SLOT_YAW_TOLERANCE) {
      return { ok: false, reason: 'Not seated on the cones: lift and realign', location: 'SHIP', label: formatSlot(v, at.slot) };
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
      e.transferredAt = this.time;
      this.tasks.push({ kind: 'SECURE', containerId: id, remaining: this.timing.secure });
      if (this.loadJob === id) this.loadJob = null;
      this.say(`${id} positioned at ${formatSlot(this.plan.vessel, e.slot)}. Crew securing.`, 'ok');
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
