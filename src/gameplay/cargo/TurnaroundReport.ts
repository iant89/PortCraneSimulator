import type { ShipOperations } from './ShipOperations';
import { formatSlot, sameSlot } from './Vessel';

/**
 * Ship turnaround completion (spec §26 steps 34–37): verify the whole cargo
 * manifest against the physical ship, confirm every securing operation, and
 * work out the call's statistics. A port call only counts as complete when
 * this verification passes.
 */

export interface TurnaroundCheck {
  id: string;
  label: string;
  ok: boolean;
  /** Up to a few offending containers or bays, for the operator. */
  details: string[];
}

export interface TurnaroundStats {
  /** Shift time the call started and finished, s. */
  startedAt: number;
  finishedAt: number;
  dischargeDuration: number;
  loadDuration: number;
  totalDuration: number;
  discharged: number;
  loaded: number;
  /** Containers handled by the crane per hour over the whole call. */
  movesPerHour: number;
  trucks: number;
  crewOrders: number;
  hatchCycles: number;
  hardLandings: number;
  damaged: number;
  collisions: number;
  safetyViolations: number;
  safetyFines: number;
  skipped: number;
}

export interface TurnaroundReport {
  vessel: string;
  ok: boolean;
  checks: TurnaroundCheck[];
  stats: TurnaroundStats;
}

const MAX_DETAILS = 4;
const POSITION_TOLERANCE = 0.05;

const check = (id: string, label: string, bad: string[]): TurnaroundCheck => ({ id, label, ok: bad.length === 0, details: bad.slice(0, MAX_DETAILS) });

export const buildTurnaroundReport = (ops: ShipOperations): TurnaroundReport => {
  const v = ops.plan.vessel;
  const all = ops.manifest.all();
  const imports = all.filter((e) => e.direction === 'IMPORT' && !ops.skipped.has(e.container.containerId));
  const exports = all.filter((e) => e.direction === 'EXPORT' && !ops.skipped.has(e.container.containerId));
  const through = all.filter((e) => e.direction === 'THROUGH');

  // 34. Verify the entire cargo manifest.
  const notAshore = imports.filter((e) => e.slot !== null || e.lifecycle.state !== 'ON_TRUCK' || e.transferredAt === null).map((e) => e.container.containerId);
  const notStowed = exports
    .filter((e) => !e.slot || !e.assignedSlot || !sameSlot(e.slot, e.assignedSlot) || ops.stowage.get(e.container.containerId) === undefined)
    .map((e) => `${e.container.containerId} (${e.assignedSlot ? formatSlot(v, e.assignedSlot) : 'no plan'})`);
  const moved = through.filter((e) => !e.slot || !e.arrivalSlot || !sameSlot(e.slot, e.arrivalSlot)).map((e) => e.container.containerId);
  // Bay plan and physical ship agree: every stowed box stands where the plan says, on what is below it.
  const misplaced: string[] = [];
  for (const u of ops.stowage.all()) {
    const c = ops.world.get(u.containerId);
    const want = ops.stowage.centreOf(u.slot, u.type);
    if (!c || c.attached || Math.hypot(c.position.x - want.x, c.position.y - want.y, c.position.z - want.z) > POSITION_TOLERANCE) misplaced.push(`${u.containerId} @ ${formatSlot(v, u.slot)}`);
  }
  const unplanned = all.filter((e) => e.slot && ops.stowage.get(e.container.containerId) === undefined).map((e) => e.container.containerId);

  // 35. Confirm all required securing operations.
  const unsecured = [...exports, ...through]
    .filter((e) => e.slot && (!['FULLY_SECURED', 'SECURED'].includes(e.lifecycle.state) || !ops.lashing.isSecured(e.container.containerId)))
    .map((e) => e.container.containerId);
  const hatches = [...Array(v.bays).keys()].filter((b) => !ops.hatchSecured(b)).map((b) => `bay ${String(4 * b + 2).padStart(2, '0')}`);

  const checks = [
    check('imports', 'Every import discharged onto a truck', notAshore),
    check('exports', 'Every export stowed in its planned position', notStowed),
    check('through', 'Through cargo left in place', moved),
    check('bayplan', 'Bay plan matches the ship', [...misplaced, ...unplanned]),
    check('securing', 'Every container aboard lashed and locked', unsecured),
    check('hatches', 'Hatch covers closed and cleated', hatches),
  ];

  // 37. Statistics.
  const handled = [...imports, ...exports];
  const t = ops.timeline;
  const finishedAt = t.loadDoneAt ?? ops.time;
  const totalDuration = Math.max(0, finishedAt - t.startedAt);
  const discharged = imports.filter((e) => e.transferredAt !== null).length;
  const loaded = exports.filter((e) => e.lifecycle.state === 'FULLY_SECURED').length;
  const stats: TurnaroundStats = {
    startedAt: t.startedAt,
    finishedAt,
    dischargeDuration: Math.max(0, (t.dischargeDoneAt ?? finishedAt) - t.startedAt),
    loadDuration: t.dischargeDoneAt !== null ? Math.max(0, finishedAt - t.dischargeDoneAt) : 0,
    totalDuration,
    discharged,
    loaded,
    movesPerHour: totalDuration > 0 ? ((discharged + loaded) * 3600) / totalDuration : 0,
    trucks: ops.trucks.trucks.length,
    crewOrders: ops.counters.crewOrders,
    hatchCycles: ops.counters.hatchCycles,
    hardLandings: handled.reduce((n, e) => n + e.lifecycle.record.damage.hardLandings, 0),
    damaged: handled.filter((e) => e.lifecycle.record.damage.damaged).length,
    collisions: ops.counters.collisions,
    safetyViolations: ops.safety.count(),
    safetyFines: ops.safety.totalPenalties,
    skipped: ops.skipped.size,
  };
  return { vessel: ops.plan.identity.name, ok: checks.every((c) => c.ok), checks, stats };
};
