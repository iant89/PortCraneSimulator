import * as THREE from 'three/webgpu';
import { liveControls } from '../../gameplay/input/controlSettings';
import { CraneSimulation, type CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import { cloneCraneConfig, type CraneConfig } from '../../gameplay/crane/CraneConfig';
import { generatePortCall, getVesselClass } from '../../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations, type CraneJob } from '../../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../../gameplay/cargo/Vessel';
import { CraneRuntime } from '../shared/CraneRuntime';
import type { InstrumentData } from '../shared/CabDisplays';
import { BerthScene } from './BerthScene';
import type { TurnaroundReport } from '../../gameplay/cargo/TurnaroundReport';
import type { BerthScenario } from './scenarios';
import type { CrewMember, CrewSignal } from '../../gameplay/crew/GroundCrewSystem';
import { DEFAULT_CONDITIONS, type ShiftConditions } from '../shared/conditions';
import { CareerSession, type ShiftSetup } from '../../gameplay/career/CareerSession';
import type { CareerFine, CareerRecord, CareerSystem } from '../../gameplay/career/CareerSystem';
import { isResumable, type SaveSystem, type ShiftRecord } from '../../gameplay/career/SaveSystem';
import type { LedgerEntry, LedgerTotals } from '../../gameplay/career/ShiftLedger';
import { DEFAULT_DIFFICULTY } from '../../gameplay/difficulty/Difficulty';
import { usd } from '../../gameplay/career/money';
import { AscYard, type AscCrane } from '../../gameplay/yard/AscYard';
import { ASC_VIEWS, type AscCameraView } from './ascVisuals';
import type { PerspectiveCamera } from 'three/webgpu';

/** A shift worked for the career (pay is banked and saved); absent for practice. */
export interface CareerShift {
  career: CareerSystem;
  saves: SaveSystem | null;
  setup: ShiftSetup;
  /** An unfinished call from the save to pick up where it was left. */
  resume?: ShiftRecord | null;
}

export interface PaySnapshot {
  totals: LedgerTotals;
  /** Newest first. */
  recent: LedgerEntry[];
  entries: LedgerEntry[];
  balance: number;
  version: number;
}

/** Port-call state for the berth UI (read alongside the telemetry snapshot). */
export interface CrewRow {
  id: string;
  name: string;
  role: CrewMember['role'];
  activity: CrewMember['activity'];
  task: string | null;
  waitingFor: string | null;
}

export interface TruckRow {
  id: string;
  plate: string;
  lane: number;
  mission: 'DISCHARGE' | 'EXPORT';
  cargo: string | null;
  status: string;
}

export interface BerthSnapshot {
  job: CraneJob;
  phase: ShipOperations['phase'];
  manifestVersion: number;
  progress: number;
  /** Signalman's current hand signal. */
  signal: CrewSignal;
  /** Operator may lift the job container (null: not applicable). */
  crewClearance: boolean | null;
  crew: CrewRow[];
  trucks: TruckRow[];
  /** Turnaround verification and statistics once the call is complete. */
  report: TurnaroundReport | null;
  safety: { violations: number; warnings: number; fines: number; last: string | null };
  /** Shift pay (career shifts only). */
  pay: PaySnapshot | null;
  /** Fine tickets and permanent record for the operator HUD. */
  fines: CareerFine[];
  careerRecord: CareerRecord | null;
  /** The ASC remote-operator console, while its cameras are on screen. */
  asc: AscConsoleSnapshot | null;
}

export interface AscCraneRow {
  id: string;
  phase: AscCrane['phase'];
  remote: boolean;
}

export interface AscConsoleSnapshot {
  craneId: string;
  view: AscCameraView;
  phase: AscCrane['phase'];
  job: string | null;
  /** Spreader over: bay/row label of the nearest slot. */
  position: string;
  gantryX: number;
  gantrySpeed: number;
  trolleySpeed: number;
  hoistHeight: number;
  loadTonnes: number | null;
  locked: boolean;
  remoteWaiting: boolean;
  remoteLabel: string | null;
  moves: number;
  log: string[];
  cranes: AscCraneRow[];
  yardBoxes: number;
  yardMoves: number;
}

/**
 * The ship berth (Stage 3): the production crane simulation working a
 * generated port call, with the crane management system choosing jobs and
 * validating every placement.
 */
export class BerthRuntime extends CraneRuntime<BerthScene> {
  readonly ops: ShipOperations;
  readonly session: CareerSession | null;
  /** Automated stacking cranes working the yard behind the berth. */
  readonly yard: AscYard;
  /** Watching an ASC through its remote-operator cameras (null: the quay crane's own cameras). */
  private ascView: { craneId: string; view: AscCameraView } | null = null;
  private yardTime = NaN;
  /** Trucks seen moving last frame (an air-brake hiss plays when one comes to a stop). */
  private readonly truckMoving = new Map<string, boolean>();
  /** Horn blasts already played per truck. */
  private readonly honksHeard = new Map<string, number>();
  /** Fine tickets whose arrival alert has already been played. */
  private readonly announcedFines = new Set<string>();
  /** Truck being shown in the departure cut scene. */
  private cutTruck: { id: string; time: number } | null = null;
  private readonly cutCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 2500);
  private readonly cutLook = new THREE.Vector3();

  constructor(craneConfig: CraneConfig, readonly scenario: BerthScenario, conditions: ShiftConditions = DEFAULT_CONDITIONS, careerShift: CareerShift | null = null) {
    const vessel = getVesselClass(scenario.vesselClassId);
    const resume = isResumable(careerShift?.resume) ? careerShift!.resume : null;
    // A resumed call regenerates the same cargo, so it uses the weight limit it was generated with.
    const maxGrossMass = resume?.maxGrossMass ?? Math.min(30000, craneConfig.hoist.ratedCapacity);
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { ...scenario.options, maxGrossMass });
    const crane = cloneCraneConfig(craneConfig);
    const ops = new ShipOperations(plan, crane, {}, {}, resume?.progress ?? null);
    // The gantry rails run the length of the berth.
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    const start = ops.currentJob();
    const startZ = start.containerId ? (ops.world.get(start.containerId)?.position.z ?? 0) : 0;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 4, initialGantryPosition: startZ, initialCableLength: 26,
      difficulty: conditions.difficulty ?? DEFAULT_DIFFICULTY,
      environment: {
        startHour: conditions.startHour,
        weather: conditions.weather,
        initialWeather: 'CLEAR',
        driveWind: true,
        seed: (scenario.options.seed ?? 1) * 31 + 7,
      },
    });
    const yard = new AscYard(scenario.options.seed ?? 1);
    super(sim, new BerthScene(crane, ops, yard));
    this.ops = ops;
    this.yard = yard;
    ops.craneZ = startZ;
    ops.bindCrane(sim);
    this.session = careerShift
      ? new CareerSession(careerShift.career, ops, { ...careerShift.setup, maxGrossMass }, careerShift.saves, () => sim.environment.state.timeOfDay, resume)
      : null;
    if (ops.resumeRejected) this.radio('CMS', `Saved progress could not be restored (${ops.resumeRejected}); starting the call from the beginning.`, 'warn');
    if (!ops.resumed) this.radio('CMS', `${plan.identity.name} alongside. ${ops.manifest.summary().toDischarge} to discharge, ${plan.loadSequence.length} to load.`, 'info');
    for (const e of ops.drainEvents()) this.radio(e.from ?? 'CMS', e.text, e.level);
  }

  /** Keep a container in view on the cab displays when nothing is under the spreader. */
  protected override onFrame(dt = 0): void {
    // Real elapsed time, not just simulation time: ignored tickets must age
    // even while the operator is idle or the game is paused.
    const escalated = this.session?.updateFines() ?? [];
    for (const decision of escalated) {
      this.radio('SAFETY', `Ignored fine escalated to ${usd(decision.amount)} and added a permanent career mark.`, 'warn');
      if (!this.silent) this.sound.beep('Ignored fine escalated; career record updated');
    }
    // The yard runs on simulation time: it pauses with the game.
    const t = this.sim.state.time;
    if (!Number.isNaN(this.yardTime)) this.yard.step(Math.min(t - this.yardTime, 0.5));
    this.yardTime = t;
    this.yard.drainEvents();
    const calls = this.ops.drainEvents();
    // Crew, truck drivers and the CMS come over the handheld. The shared
    // radio path plays the two-tone squelch for each call.
    for (const e of calls) this.radio(e.from ?? 'CMS', e.text, e.level);
    for (const fine of this.session?.career.fineTickets ?? []) {
      if (this.announcedFines.has(fine.id)) continue;
      this.announcedFines.add(fine.id);
      if (!this.silent) this.sound.beep(`Fine ticket issued: ${fine.reason}`);
      this.radio('SAFETY', `Fine ticket issued: ${fine.reason}. Pay or ignore it on the ticket.`, 'warn');
    }
    const job = this.ops.currentJob();
    if (job.containerId) this.sim.setFocus(job.containerId);
    const target = job.targetSlot && job.containerId ? this.targetMarker(job) : this.truckMarker(job);
    this.scene.setJobMarkers(job.kind === 'NONE' || job.kind === 'HATCH' ? null : job.containerId, target);
    // Quay traffic: engine noise by distance from the cab.
    const st = this.sim.state;
    const cabX = st.trolley.position;
    const cabZ = st.gantry.position;
    const cabY = this.sim.config.structure.suspensionHeight;
    // Pan each truck by where it is from the listener: the right of the camera in use.
    const cam = this.scene.cameras[this.cameraMode];
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const right = { x: e[0], z: e[2] };
    const ear = { x: e[12], z: e[14] };
    const panOf = (x: number, z: number) => {
      const dx = x - ear.x;
      const dz = z - ear.z;
      const d = Math.hypot(dx, dz) || 1;
      return (dx * right.x + dz * right.z) / d;
    };
    const trucks = this.ops.trucks.active();
    this.sound.setTrucks(
      trucks.map((t) => ({ distance: Math.hypot(t.x - cabX, cabY, t.z - cabZ), speed: t.speed, pan: panOf(t.x, t.z) })),
      this.silent,
    );
    for (const t of trucks) {
      const heard = this.honksHeard.get(t.id) ?? 0;
      if (t.honkCount > heard) {
        this.honksHeard.set(t.id, t.honkCount);
        if (!this.silent) this.sound.truckHonk(Math.hypot(t.x - cabX, cabY, t.z - cabZ), panOf(t.x, t.z));
        if (!this.cutTruck && !this.cut && this.cameraMode !== 'cab' && liveControls.value.cutscenes && t.honkCount === 1) {
          this.cutTruck = { id: t.id, time: 0 };
          this.cutLook.set(t.x, 2, t.z);
          this.cutCamera.position.set(t.x - 20, 7, t.z + 14);
          this.cutCamera.aspect = cam.aspect;
          this.cutCamera.updateProjectionMatrix();
          this.cut = { camera: this.cutCamera };
        }
      }
      const moving = Math.abs(t.speed) > 0.3;
      if (this.truckMoving.get(t.id) && !moving && !this.silent) this.sound.airBrake(Math.hypot(t.x - cabX, cabY, t.z - cabZ), panOf(t.x, t.z));
      this.truckMoving.set(t.id, moving);
    }
    this.stepCut(trucks, dt);
    if (this.truckMoving.size > trucks.length) for (const id of this.truckMoving.keys()) if (!trucks.some((t) => t.id === id)) this.truckMoving.delete(id);
  }

  /** Departure cut scene: watch the truck honk and pull out, then hand the controls back. */
  private stepCut(trucks: ReturnType<ShipOperations['trucks']['active']>, dt: number): void {
    const c = this.cutTruck;
    if (!c) return;
    c.time += dt;
    const t = trucks.find((x) => x.id === c.id);
    const target = t ? { x: t.x, z: t.z } : null;
    if (!t || !target || c.time > 9 || liveControls.value.cutscenes === false) {
      this.cutTruck = null;
      this.cut = null;
      return;
    }
    this.cutLook.lerp(new THREE.Vector3(target.x, 2, target.z), 0.12);
    this.cutCamera.lookAt(this.cutLook);
  }

  /** Ghost on the chassis of the truck waiting for the box in the spreader. */
  private truckMarker(job: CraneJob) {
    if (job.kind !== 'DISCHARGE' || !this.sim.isAttached || !job.containerId) return null;
    const t = this.ops.acceptingTrucks()[0];
    const c = this.ops.world.get(job.containerId);
    if (!t || !c) return null;
    const p = this.ops.trucks.trailerPose(t);
    const dims = c.instance.type.dimensions;
    return { centre: { x: p.x, y: this.ops.truckConfig.trailer.deckHeight + dims.height / 2, z: p.z }, dims };
  }

  private targetMarker(job: CraneJob) {
    const c = this.ops.world.get(job.containerId!);
    if (!c) return null;
    const slot = job.targetSlot!;
    const centre = this.ops.stowage.centreOf(slot, c.instance.type);
    if (Number.isNaN(centre.y)) return null;
    return { slot, centre, dims: c.instance.type.dimensions };
  }

  // --- ASC remote-operator cameras ---------------------------------------------

  protected override activeCamera(): PerspectiveCamera {
    const v = this.ascView;
    const cr = v && this.yard.crane(v.craneId);
    if (cr && this.scene.asc) return this.scene.asc.aimCamera(cr, v.view);
    return super.activeCamera();
  }

  get ascCameraOn(): boolean {
    return this.ascView !== null;
  }

  /** Show an ASC's camera (keeps the current crane/view when omitted); null returns to the quay crane. */
  setAscView(craneId?: string | null, view?: AscCameraView): void {
    if (craneId === null) {
      this.ascView = null;
      this.yard.watching = null;
      this.scene.ascCameraGain = false;
      return;
    }
    this.scene.ascCameraGain = true;
    const id = craneId ?? this.ascView?.craneId ?? this.yard.cranes[0].id;
    this.ascView = { craneId: id, view: view ?? this.ascView?.view ?? 'TROLLEY' };
    this.yard.watching = id;
  }

  /** Step through the cranes (dir ±1) or the camera views. */
  cycleAsc(dir: 1 | -1): void {
    const ids = this.yard.cranes.map((c) => c.id);
    const i = ids.indexOf(this.ascView?.craneId ?? ids[0]);
    this.setAscView(ids[(i + dir + ids.length) % ids.length]);
  }

  cycleAscView(): void {
    const v = this.ascView?.view ?? 'TROLLEY';
    this.setAscView(undefined, ASC_VIEWS[(ASC_VIEWS.indexOf(v) + 1) % ASC_VIEWS.length]);
  }

  /** Remote operator approves the landing the watched ASC is holding for. */
  approveAscLanding(): boolean {
    return this.ascView ? this.yard.approveRemote(this.ascView.craneId) : false;
  }

  private ascSnapshot(): AscConsoleSnapshot | null {
    const v = this.ascView;
    const cr = v && this.yard.crane(v.craneId);
    if (!v || !cr) return null;
    const y = this.yard;
    const c = y.config;
    const bay = Math.round((c.stackWaterX - cr.gantry.pos) / c.bayPitch - 0.5);
    const row = Math.round((cr.trolley.pos - y.blocks[cr.block].centreZ) / c.rowPitch + (c.rows - 1) / 2);
    const position =
      cr.gantry.pos > c.stackWaterX ? 'WS transfer' : bay >= c.bays ? 'LS transfer' : `B${String(bay + 1).padStart(2, '0')} R${Math.min(c.rows, Math.max(1, row + 1))}`;
    const job = cr.job;
    return {
      craneId: cr.id,
      view: v.view,
      phase: cr.phase,
      job: job ? `${job.kind.replace('_', ' ')} · ${job.boxId} · ${y.describe(job.from)} → ${y.describe(job.to)}` : null,
      position,
      gantryX: cr.gantry.pos,
      gantrySpeed: cr.gantry.vel,
      trolleySpeed: cr.trolley.vel,
      hoistHeight: cr.hoist.pos,
      loadTonnes: cr.carrying ? cr.carrying.mass / 1000 : null,
      locked: cr.locked,
      remoteWaiting: !!cr.remote?.waiting,
      remoteLabel: cr.remote?.waiting && job ? `${cr.leg === 0 ? 'Pick from' : 'Land on'} road truck at ${y.describe(cr.leg === 0 ? job.from : job.to)}` : null,
      moves: cr.movesDone,
      log: cr.log.slice(0, 4),
      cranes: y.cranes.map((k) => ({ id: k.id, phase: k.phase, remote: !!k.remote?.waiting })),
      yardBoxes: y.boxCount,
      yardMoves: y.cranes.reduce((n, k) => n + k.movesDone, 0),
    };
  }

  protected override instrumentData(state: CraneSimulationState): InstrumentData {
    const job = this.ops.currentJob();
    return {
      ...super.instrumentData(state),
      mode: this.ops.phase === 'COMPLETE' ? 'CALL COMPLETE' : this.sim.isAttached ? `${this.ops.phase} · LOADED` : `${this.ops.phase} · EMPTY`,
      cargoAssignment: job.to ?? job.status,
      crewClearance: this.ops.crewClearance(job.containerId),
      containersHandled: this.ops.manifest.summary().completedTransfers,
      earnings: this.session ? this.session.ledger.totals.net : null,
    };
  }

  payFine(id: string) {
    const decision = this.session?.payFine(id) ?? null;
    this.publish();
    return decision;
  }

  ignoreFine(id: string) {
    const decision = this.session?.ignoreFine(id) ?? null;
    this.publish();
    return decision;
  }

  override dispose(): void {
    this.session?.dispose();
    super.dispose();
  }

  berthSnapshot(): BerthSnapshot {
    const s = this.ops.manifest.summary();
    const total = s.discharged + s.toDischarge + s.loaded + s.toLoad;
    const job = this.ops.currentJob();
    const safety = this.ops.safety;
    const last = safety.violations[safety.violations.length - 1];
    return {
      job,
      phase: this.ops.phase,
      manifestVersion: this.ops.manifest.version,
      progress: total ? s.completedTransfers / total : 1,
      signal: this.ops.signal,
      crewClearance: this.ops.crewClearance(job.containerId),
      report: this.ops.report,
      trucks: this.ops.trucks.active().map((t) => ({ id: t.id, plate: t.plate, lane: t.lane, mission: t.mission, cargo: t.cargoId, status: this.ops.trucks.status(t) })),
      crew: this.ops.crew.members.map((m) => ({ id: m.id, name: m.name, role: m.role, activity: m.activity, task: m.order?.label ?? null, waitingFor: m.waitingFor })),
      safety: { violations: safety.count(), warnings: safety.warnings, fines: safety.totalPenalties, last: last ? last.text : null },
      asc: this.ascSnapshot(),
      pay: this.session
        ? { totals: { ...this.session.ledger.totals }, recent: this.session.recent.slice(0, 4), entries: this.session.ledger.entries, balance: this.session.career.balance, version: this.session.ledger.version }
        : null,
      fines: this.session?.career.state.fines.map((fine) => ({ ...fine })) ?? [],
      careerRecord: this.session ? { ...this.session.career.state.careerRecord } : null,
    };
  }
}
