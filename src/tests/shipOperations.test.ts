import { describe, expect, it } from 'vitest';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry, DECK_BASE_Y } from '../gameplay/cargo/Vessel';
import { TestOperator } from './autopilot';
import { CargoWorld } from '../gameplay/simulation/CargoWorld';
import { ContainerLifecycle } from '../gameplay/cargo/ContainerLifecycle';
import { getContainerType } from '../gameplay/cargo/ContainerTypes';
import { container, FAST_CREW, FAST_TRUCKS } from './helpers';

const SAFE_Y = 18;

const berth = (opts: { seed?: number; generation?: number; importShare?: number; exports?: number; hatchWorkBays?: number } = {}) => {
  const vessel = getVesselClass('coastal-feeder');
  const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), {
    seed: opts.seed ?? 3,
    importShare: opts.importShare ?? 0.08,
    exports: opts.exports ?? 3,
    hatchWorkBays: opts.hatchWorkBays ?? 0,
  });
  const crane = getCraneGeneration(opts.generation ?? 3);
  const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS);
  const [g0, g1] = ops.gantryRange();
  crane.gantry.travelMin = g0;
  crane.gantry.travelMax = g1;
  const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
  ops.bindCrane(sim);
  return { plan, ops, sim, op: new TestOperator(sim) };
};

describe('ship operations: crane working a real bay plan (spec §12, §26)', { timeout: 60000 }, () => {
  it('starts with the ship stowed, imports lashed and the crew clearing the first containers', () => {
    const { ops, sim, op } = berth();
    // Everything aboard is in the cargo world; exports wait in the terminal yard for their trucks.
    expect(ops.world.containers.size).toBe(ops.plan.containers.filter((c) => c.arrivalSlot).length);
    expect(ops.manifest.all().filter((e) => e.direction === 'EXPORT').every((e) => e.quayLocation === 'TERMINAL YARD')).toBe(true);
    expect(ops.manifest.summary().toDischarge).toBeGreaterThan(0);
    // Everything aboard rests on what is below it: nothing floats or overlaps.
    for (const c of ops.world.containers.values()) {
      const e = ops.manifest.get(c.instance.containerId)!;
      if (!e.slot) continue;
      const bottom = c.position.y - c.instance.type.dimensions.height / 2;
      if (e.slot.tierIndex === 0) expect(bottom).toBeCloseTo(e.slot.zone === 'DECK' ? DECK_BASE_Y : ops.geometry.holdFloorY, 6);
    }
    const anyCleared = () => ops.manifest.all().some((e) => e.lifecycle.state === 'CLEARED');
    expect(op.waitUntil(anyCleared, 120)).toBe(true);
    const cleared = ops.manifest.all().filter((e) => e.lifecycle.state === 'CLEARED');
    expect(cleared.length).toBeGreaterThan(0);
    expect(cleared.every((e) => e.direction === 'IMPORT')).toBe(true);
    expect(sim.state.time).toBeGreaterThan(2);
  });

  it('Test H on the ship: the spreader refuses to lock onto cargo that is still lashed', () => {
    const { ops, op, sim } = berth();
    // A through container on top of a stack: never cleared at this port.
    const through = ops.manifest
      .all()
      .find((e) => e.direction === 'THROUGH' && e.slot && e.slot.zone === 'DECK' && ops.deps.canDischarge(e.container.containerId) && e.container.type.size === '40ft')!;
    const c = ops.world.get(through.container.containerId)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    expect(sim.state.spreader.landed).toBe(true);
    op.lock();
    expect(op.events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'NOT_CLEARED' });
    expect(sim.isAttached).toBe(false);
  });

  it('discharges a cleared container onto a quay truck: lock, lift, carry, land on the chassis, release, manifest updated', () => {
    const { ops, op, sim } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const job = ops.currentJob();
    expect(job.kind).toBe('DISCHARGE');
    const id = job.containerId!;
    const e = ops.manifest.get(id)!;
    const c = ops.world.get(id)!;
    const fromSlot = e.slot!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(sim.attachedContainerId).toBe(id);
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    // Lifting it off the ship frees its position in the bay plan.
    expect(e.slot).toBeNull();
    expect(ops.stowage.get(id)).toBeUndefined();
    expect(op.waitUntil(() => ops.acceptingTrucks().length > 0, 120)).toBe(true);
    const truck = ops.acceptingTrucks()[0];
    const p = ops.trucks.trailerPose(truck);
    expect(ops.currentJob().to).toBe(`TRUCK ${truck.plate} · LANE ${truck.lane}`);
    expect(op.travelTo(p.x, p.z)).toBe(true);
    expect(op.land()).toBe(true);
    expect(sim.state.placement?.verdict).toMatchObject({ ok: true, location: 'TRUCK' });
    expect(sim.state.placement?.verdict.guide?.target).toMatch(/TRUCK/);
    op.unlock();
    expect(sim.isAttached).toBe(false);
    expect(e.lifecycle.state).toBe('ON_TRUCK');
    expect(e.lifecycle.record.location).toBe('TRUCK');
    expect(e.transferredAt).not.toBeNull();
    expect(ops.manifest.summary().discharged).toBe(1);
    expect(ops.manifest.locationLabel(e)).toMatch(/TRUCK .* LANE/);
    expect(fromSlot.zone).toBe('DECK');
  });

  it('will not release discharged cargo on the quay deck: it goes on a truck', () => {
    const { ops, op, sim } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const id = ops.currentJob().containerId!;
    const c = ops.world.get(id)!;
    op.moveAndLand(c.position.x, c.position.z, SAFE_Y);
    op.lock();
    op.hoistTo(SAFE_Y);
    // Open quay deck behind the lanes.
    op.travelTo(-8.5, c.position.z + 6.7);
    op.land();
    expect(sim.state.placement?.verdict.ok).toBe(false);
    expect(sim.state.placement?.verdict.reason).toMatch(/truck chassis/);
    op.unlock();
    expect(op.events.some((ev) => ev.type === 'UNLOCK_REFUSED' && ev.reason === 'INVALID_PLACEMENT')).toBe(true);
    expect(op.events.some((ev) => ev.type === 'PLACEMENT_REJECTED')).toBe(true);
    expect(sim.attachedContainerId).toBe(id);
  });

  it('loads an export into its assigned position; the wrong position is refused', () => {
    const { ops, op, sim } = berth({ importShare: 0, exports: 4, seed: 11 });
    op.wait(0.1);
    expect(ops.phase).toBe('LOAD');
    const job = ops.currentJob();
    expect(job.kind).toBe('LOAD');
    const id = job.containerId!;
    const e = ops.manifest.get(id)!;
    // The export comes from the yard on a truck; the driver unlocks it once parked.
    expect(e.lifecycle.state).toBe('AWAITING_LOADING');
    expect(op.waitUntil(() => e.lifecycle.state === 'BEING_LOADED', 120)).toBe(true);
    expect(e.lifecycle.record.location).toBe('TRUCK');
    const c = ops.world.get(id)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(sim.attachedContainerId).toBe(id);
    const slot = e.assignedSlot!;
    const g = ops.geometry;
    const tx = g.rowX(slot.rowIndex);
    const tz = g.slotZ(slot.bayIndex, slot.half);
    // One row off first.
    const wrongRow = slot.rowIndex > 0 ? slot.rowIndex - 1 : slot.rowIndex + 1;
    expect(op.moveAndLand(g.rowX(wrongRow), tz, SAFE_Y)).toBe(true);
    if (sim.state.placement) {
      expect(sim.state.placement.verdict.ok).toBe(false);
      op.unlock();
      expect(sim.attachedContainerId).toBe(id);
    }
    expect(op.moveAndLand(tx, tz, SAFE_Y)).toBe(true);
    expect(sim.state.placement?.verdict).toMatchObject({ ok: true, location: 'SHIP' });
    op.unlock();
    expect(sim.isAttached).toBe(false);
    expect(e.slot).toEqual(slot);
    expect(ops.stowage.get(id)?.slot).toEqual(slot);
    expect(e.lifecycle.state).toBe('SECURING');
    expect(ops.manifest.summary().loaded).toBe(0);
    expect(op.waitUntil(() => e.lifecycle.state === 'FULLY_SECURED', 120)).toBe(true);
    expect(ops.manifest.summary().loaded).toBe(1);
  });
});

describe('side collisions (spec §7)', () => {
  it('stops a hoisted container against a stack in its path instead of passing through it', () => {
    const world = new CargoWorld(0);
    const type = getContainerType('40GP');
    for (const [i, y] of [1.2955, 3.887].entries()) {
      world.addContainer({
        instance: { containerId: `S${i}`, type, grossMass: 20000, centreOfPressureOffset: 0 },
        lifecycle: new ContainerLifecycle('SECURED', 'GROUND'),
        position: { x: 12, y, z: 0 },
        yaw: 0,
        attached: false,
      });
    }
    const sim = new CraneSimulation({ crane: getCraneGeneration(3), container: container(20000), world, initialTrolleyPosition: 0, initialCableLength: 40 });
    const op = new TestOperator(sim);
    op.hoistTo(1.5);
    sim.setInputProvider(() => ({ trolleyHorizontal: 0, trolleyVertical: 0.6, hoist: 0, emergencyStop: false, spreaderLock: false, spreaderUnlock: false }));
    let maxX = -Infinity;
    for (let i = 0; i < 120 * 15; i++) {
      sim.step();
      op.events.push(...sim.drainEvents());
      maxX = Math.max(maxX, sim.state.load.position.x);
    }
    const collision = op.events.find((ev) => ev.type === 'COLLISION');
    expect(collision).toBeDefined();
    // Container faces touch at x = 12 − 2.438; never deeper than a few millimetres.
    expect(maxX).toBeLessThan(12 - 2.438 + 0.01);
    expect(sim.state.container.record.damage.worstImpactSpeed).toBeGreaterThan(0);
  });
});
