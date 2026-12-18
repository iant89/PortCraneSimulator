import { CraneSimulation, type CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import { cloneCraneConfig, type CraneConfig } from '../../gameplay/crane/CraneConfig';
import { generatePortCall, getVesselClass } from '../../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations, type CraneJob } from '../../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../../gameplay/cargo/Vessel';
import { CraneRuntime } from '../shared/CraneRuntime';
import type { InstrumentData } from '../shared/CabDisplays';
import { BerthScene } from './BerthScene';
import type { BerthScenario } from './scenarios';

/** Port-call state for the berth UI (read alongside the telemetry snapshot). */
export interface BerthSnapshot {
  job: CraneJob;
  phase: ShipOperations['phase'];
  manifestVersion: number;
  progress: number;
}

/**
 * The ship berth (Stage 3): the production crane simulation working a
 * generated port call, with the crane management system choosing jobs and
 * validating every placement.
 */
export class BerthRuntime extends CraneRuntime<BerthScene> {
  readonly ops: ShipOperations;

  constructor(craneConfig: CraneConfig, readonly scenario: BerthScenario) {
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
    const startZ = start.containerId ? ops.world.get(start.containerId)!.position.z : 0;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 4, initialGantryPosition: startZ, initialCableLength: 26 });
    super(sim, new BerthScene(crane, ops));
    this.ops = ops;
    ops.craneZ = startZ;
    sim.onStep = (dt) => {
      ops.craneZ = sim.state.gantry.position;
      ops.update(dt);
    };
    this.radio('CMS', `${plan.identity.name} alongside. ${ops.manifest.summary().toDischarge} to discharge, ${plan.loadSequence.length} to load.`, 'info');
    for (const e of ops.drainEvents()) this.radio('CMS', e.text, e.level);
  }

  /** Keep a container in view on the cab displays when nothing is under the spreader. */
  protected override onFrame(): void {
    for (const e of this.ops.drainEvents()) this.radio('CMS', e.text, e.level);
    const job = this.ops.currentJob();
    if (job.containerId) this.sim.setFocus(job.containerId);
    const target = job.targetSlot && job.containerId ? this.targetMarker(job) : null;
    this.scene.setJobMarkers(job.kind === 'NONE' || job.kind === 'HATCH' ? null : job.containerId, target);
  }

  private targetMarker(job: CraneJob) {
    const c = this.ops.world.get(job.containerId!)!;
    const slot = job.targetSlot!;
    const centre = this.ops.stowage.centreOf(slot, c.instance.type);
    if (Number.isNaN(centre.y)) return null;
    return { slot, centre, dims: c.instance.type.dimensions };
  }

  protected override instrumentData(state: CraneSimulationState): InstrumentData {
    const job = this.ops.currentJob();
    const st = state.container.record.state;
    return {
      ...super.instrumentData(state),
      mode: this.ops.phase === 'COMPLETE' ? 'CALL COMPLETE' : this.sim.isAttached ? `${this.ops.phase} · LOADED` : `${this.ops.phase} · EMPTY`,
      cargoAssignment: job.to ?? job.status,
      crewClearance: st === 'SECURED' || st === 'UNLASHING' ? false : st === 'CLEARED' ? true : null,
      containersHandled: this.ops.manifest.summary().completedTransfers,
    };
  }

  berthSnapshot(): BerthSnapshot {
    const s = this.ops.manifest.summary();
    const total = s.discharged + s.toDischarge + s.loaded + s.toLoad;
    return { job: this.ops.currentJob(), phase: this.ops.phase, manifestVersion: this.ops.manifest.version, progress: total ? s.completedTransfers / total : 1 };
  }
}
