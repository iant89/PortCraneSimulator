import type { ShipOperations } from '../gameplay/cargo/ShipOperations';
import type { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { TestOperator } from './autopilot';

/** Height every move rises to before travelling (clears the highest deck stacks and the trucks). */
export const SAFE_Y = 18;

export interface PilotLog {
  moves: number;
  discharged: string[];
  loaded: string[];
  stalls: string[];
}

/**
 * A scripted crane operator who works a whole port call (Test K): follows
 * the CMS job card, waits for crew clearance and trucks, picks each box up,
 * carries it, sets it down where the CMS says and releases it. Uses only
 * the joystick commands a player has. Tests only.
 */
export class PortCallPilot {
  readonly op: TestOperator;
  readonly log: PilotLog = { moves: 0, discharged: [], loaded: [], stalls: [] };

  constructor(
    readonly ops: ShipOperations,
    readonly sim: CraneSimulation,
  ) {
    this.op = new TestOperator(sim);
  }

  /** Lift a resting box and come up to the safe height. */
  private pick(id: string): boolean {
    const c = this.ops.world.get(id)!;
    if (!this.op.moveAndLand(c.position.x, c.position.z, SAFE_Y)) return this.stall(`could not land on ${id}`);
    this.op.lock();
    if (this.sim.attachedContainerId !== id) return this.stall(`lock failed on ${id}: ${JSON.stringify(this.op.events.slice(-2))}`);
    return this.op.hoistTo(SAFE_Y) || this.stall(`could not lift ${id}`);
  }

  /** Set the held box down at (x, z) and release it; rise clear afterwards. */
  private place(x: number, z: number, what: string): boolean {
    if (!this.op.travelTo(x, z)) return this.stall(`could not reach ${what}`);
    if (!this.op.land()) return this.stall(`could not land at ${what}`);
    const v = this.sim.state.placement?.verdict;
    if (!v?.ok) return this.stall(`placement refused at ${what}: ${v?.reason}`);
    this.op.unlock();
    if (this.sim.isAttached) return this.stall(`release failed at ${what}`);
    this.log.moves++;
    return this.op.hoistTo(SAFE_Y) || this.stall('could not rise clear');
  }

  private stall(why: string): false {
    this.log.stalls.push(why);
    return false;
  }

  /** Do the current job, if there is one ready. Returns false when nothing could be done. */
  step(): boolean {
    const ops = this.ops;
    const job = ops.currentJob();
    if (job.kind === 'DISCHARGE' && job.containerId && ops.world.get(job.containerId)?.lifecycle.state === 'CLEARED' && ops.crewClearance(job.containerId)) {
      const id = job.containerId;
      if (!this.pick(id)) return false;
      if (!this.op.waitUntil(() => ops.acceptingTrucks().length > 0, 180)) return this.stall('no truck came');
      const p = ops.trucks.trailerPose(ops.acceptingTrucks()[0]);
      if (!this.place(p.x, p.z, `truck for ${id}`)) return false;
      this.log.discharged.push(id);
      return true;
    }
    if (job.kind === 'LOAD' && job.containerId && job.targetSlot && ops.manifest.get(job.containerId)?.lifecycle.state === 'BEING_LOADED') {
      const id = job.containerId;
      const s = job.targetSlot;
      if (!this.pick(id)) return false;
      if (!this.place(ops.geometry.rowX(s.rowIndex), ops.geometry.slotZ(s.bayIndex, s.half), `slot for ${id}`)) return false;
      this.log.loaded.push(id);
      return true;
    }
    return false;
  }

  /** Work until the port call is complete (or the clock runs out). */
  run(maxSimSeconds = 10 * 3600): boolean {
    const start = this.sim.state.time;
    while (this.ops.phase !== 'COMPLETE' && this.sim.state.time - start < maxSimSeconds) {
      if (this.log.stalls.length > 3) return false;
      if (!this.step()) this.op.wait(1);
    }
    return this.ops.phase === 'COMPLETE';
  }
}
