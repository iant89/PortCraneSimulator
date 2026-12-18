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
}

/**
 * The ship berth (Stage 3): the production crane simulation working a
 * generated port call, with the crane management system choosing jobs and
 * validating every placement.
 */
export class BerthRuntime extends CraneRuntime<BerthScene> {
  readonly ops: ShipOperations;

  constructor(craneConfig: CraneConfig, readonly scenario: BerthScenario, conditions: ShiftConditions = DEFAULT_CONDITIONS) {
    const vessel = getVesselClass(scenario.vesselClassId);
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), {
      ...scenario.options,
      maxGrossMass: Math.min(30000, craneConfig.hoist.ratedCapacity),
    });
    const crane = cloneCraneConfig(craneConfig);
    const ops = new ShipOperations(plan, crane);
    // The gantry rails run the length of the berth.
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    const start = ops.currentJob();
    const startZ = start.containerId ? (ops.world.get(start.containerId)?.position.z ?? 0) : 0;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 4, initialGantryPosition: startZ, initialCableLength: 26,
      environment: {
        startHour: conditions.startHour,
        weather: conditions.weather,
        initialWeather: 'CLEAR',
        driveWind: true,
        seed: (scenario.options.seed ?? 1) * 31 + 7,
      },
    });
    super(sim, new BerthScene(crane, ops));
    this.ops = ops;
    ops.craneZ = startZ;
    ops.bindCrane(sim);
    this.radio('CMS', `${plan.identity.name} alongside. ${ops.manifest.summary().toDischarge} to discharge, ${plan.loadSequence.length} to load.`, 'info');
    for (const e of ops.drainEvents()) this.radio(e.from ?? 'CMS', e.text, e.level);
  }

  /** Keep a container in view on the cab displays when nothing is under the spreader. */
  protected override onFrame(): void {
    for (const e of this.ops.drainEvents()) this.radio(e.from ?? 'CMS', e.text, e.level);
    const job = this.ops.currentJob();
    if (job.containerId) this.sim.setFocus(job.containerId);
    const target = job.targetSlot && job.containerId ? this.targetMarker(job) : this.truckMarker(job);
    this.scene.setJobMarkers(job.kind === 'NONE' || job.kind === 'HATCH' ? null : job.containerId, target);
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

  protected override instrumentData(state: CraneSimulationState): InstrumentData {
    const job = this.ops.currentJob();
    return {
      ...super.instrumentData(state),
      mode: this.ops.phase === 'COMPLETE' ? 'CALL COMPLETE' : this.sim.isAttached ? `${this.ops.phase} · LOADED` : `${this.ops.phase} · EMPTY`,
      cargoAssignment: job.to ?? job.status,
      crewClearance: this.ops.crewClearance(job.containerId),
      containersHandled: this.ops.manifest.summary().completedTransfers,
    };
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
    };
  }
}
