import { describe, expect, it } from 'vitest';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass, type PortCallOptions } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { FAST_CREW, FAST_TRUCKS } from './helpers';
import { PortCallPilot } from './portCallPilot';

const call = (options: PortCallOptions) => {
  const vessel = getVesselClass('coastal-feeder');
  const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), options);
  const crane = getCraneGeneration(3);
  const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS);
  const [g0, g1] = ops.gantryRange();
  crane.gantry.travelMin = g0;
  crane.gantry.travelMax = g1;
  const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
  ops.bindCrane(sim);
  return { plan, ops, sim, pilot: new PortCallPilot(ops, sim) };
};

/** Work a whole call with the scripted operator and check the turnaround (spec §26, Test K). */
const turnaround = (options: PortCallOptions) => {
  const { plan, ops, pilot } = call(options);
  const imports = ops.manifest.all().filter((e) => e.direction === 'IMPORT').length;
  const exports = plan.loadSequence.length;
  const throughBefore = new Map(ops.manifest.all().filter((e) => e.direction === 'THROUGH').map((e) => [e.container.containerId, e.slot]));
  const ok = pilot.run();
  expect(pilot.log.stalls).toEqual([]);
  expect(ok).toBe(true);
  const r = ops.report!;
  expect(r).not.toBeNull();
  for (const c of r.checks) expect(c, c.label).toMatchObject({ ok: true, details: [] });
  expect(r.ok).toBe(true);
  // Unloaded and reloaded: every import went ashore on a truck, every export is aboard and secured.
  expect(r.stats.discharged).toBe(imports - ops.skipped.size);
  expect(r.stats.loaded).toBe(exports);
  expect(pilot.log.moves).toBe(r.stats.discharged + r.stats.loaded);
  expect(ops.manifest.summary()).toMatchObject({ toDischarge: ops.skipped.size, toLoad: 0 });
  // Through cargo was never disturbed.
  for (const [id, slot] of throughBefore) expect(ops.manifest.get(id)!.slot).toEqual(slot);
  // Discharge came first, then loading, with the crane working the whole time.
  expect(r.stats.dischargeDuration).toBeGreaterThan(0);
  expect(r.stats.loadDuration).toBeGreaterThan(0);
  expect(r.stats.movesPerHour).toBeGreaterThan(5);
  expect(r.stats.trucks).toBeGreaterThanOrEqual(r.stats.discharged + r.stats.loaded);
  // The scripted operator follows the procedure: no lift before clearance, no release under load.
  // (It does not steer round the crew on deck, so loads carried over them are allowed here.)
  for (const k of ['UNAUTHORIZED_LIFT', 'LIFT_BEFORE_CLEARANCE', 'UNSUPPORTED_RELEASE'] as const) expect(ops.safety.count(k), k).toBe(0);
  expect(r.stats.safetyViolations).toBe(ops.safety.count());
  expect(r.stats.damaged).toBe(0);
  return { ops, r };
};

describe('Test K: complete ship turnaround', { timeout: 900000 }, () => {
  it('short call: unloads every import onto trucks, loads every export, verifies the manifest', () => {
    const { r } = turnaround({ seed: 21, importShare: 0.04, exports: 4, hatchWorkBays: 0 });
    expect(r.stats.hatchCycles).toBe(0);
  });

  it('feeder call: deck and hold discharge with a hatch cover off, reloading and closing up', () => {
    const { ops, r } = turnaround({ seed: 7, importShare: 0.12, exports: 10, hatchWorkBays: 1 });
    // The hatch came off for the hold work and went back on, cleated, before departure.
    expect(r.stats.hatchCycles).toBeGreaterThanOrEqual(2);
    expect(ops.manifest.all().some((e) => e.arrivalSlot?.zone === 'HOLD' && e.direction === 'IMPORT')).toBe(true);
    expect(r.stats.crewOrders).toBeGreaterThan(0);
  });
});
