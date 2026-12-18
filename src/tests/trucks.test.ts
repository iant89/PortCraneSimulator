import { describe, expect, it } from 'vitest';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { CargoWorld } from '../gameplay/simulation/CargoWorld';
import { TruckSystem } from '../gameplay/trucks/TruckSystem';
import { DEFAULT_TRUCKS, laneCentreX, truckConfig, type TruckOverrides } from '../gameplay/trucks/TruckConfig';
import { TestOperator } from './autopilot';
import { FAST_CREW, FAST_TRUCKS } from './helpers';

const SAFE_Y = 18;
const DT = 1 / 120;

const berth = (opts: { seed?: number; importShare?: number; exports?: number; trucks?: TruckOverrides } = {}) => {
  const vessel = getVesselClass('coastal-feeder');
  const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), {
    seed: opts.seed ?? 3,
    importShare: opts.importShare ?? 0.08,
    exports: opts.exports ?? 3,
    hatchWorkBays: 0,
  });
  const crane = getCraneGeneration(3);
  const ops = new ShipOperations(plan, crane, FAST_CREW, { ...FAST_TRUCKS, ...opts.trucks });
  const [g0, g1] = ops.gantryRange();
  crane.gantry.travelMin = g0;
  crane.gantry.travelMax = g1;
  const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
  ops.bindCrane(sim);
  return { plan, ops, sim, op: new TestOperator(sim) };
};

describe('truck driving (spec §13.3)', () => {
  it('drives in from the terminal road, steers into its lane and brakes to a stop with the chassis under the crane', () => {
    const world = new CargoWorld(0);
    const ts = new TruckSystem(world, truckConfig());
    const events: string[] = [];
    ts.listener = (e) => events.push(e.type);
    const t = ts.dispatch('DISCHARGE', 12, null, 3);
    expect(t.x).toBeCloseTo(DEFAULT_TRUCKS.route.roadX, 3);
    let maxSteer = 0;
    let maxSpeed = 0;
    let maxDecel = 0;
    let lastV = t.speed;
    for (let i = 0; i < 120 * 120 && t.state === 'INBOUND'; i++) {
      ts.step(DT);
      maxSteer = Math.max(maxSteer, Math.abs(t.steer));
      maxSpeed = Math.max(maxSpeed, t.speed);
      maxDecel = Math.max(maxDecel, (lastV - t.speed) / DT);
      lastV = t.speed;
    }
    expect(t.state).toBe('PARKED');
    expect(events).toEqual(['ARRIVED']);
    // Steered through the turn-in; accelerated and braked within the truck's limits.
    expect(maxSteer).toBeGreaterThan(0.1);
    expect(maxSteer).toBeLessThanOrEqual(DEFAULT_TRUCKS.tractor.maxSteer + 1e-9);
    expect(maxSpeed).toBeLessThanOrEqual(DEFAULT_TRUCKS.drive.roadSpeed + 1e-6);
    expect(maxDecel).toBeLessThanOrEqual(DEFAULT_TRUCKS.drive.maxBraking + 1e-6);
    expect(t.wheelAngle).toBeGreaterThan(100);
    // Chassis straight in the lane, stopped on its mark.
    const p = ts.trailerPose(t);
    expect(Math.abs(p.x - laneCentreX(ts.cfg, 3))).toBeLessThan(0.05);
    expect(Math.abs(p.z - 12)).toBeLessThan(0.08);
    expect(Math.abs(p.yaw)).toBeLessThan(0.005);
    expect(t.speed).toBe(0);
    // The chassis is a solid deck at cone height in the cargo world.
    const deck = world.statics.find((b) => b.id === `${t.id}-deck`)!;
    expect(deck.max.y).toBeCloseTo(DEFAULT_TRUCKS.trailer.deckHeight, 6);
    expect((deck.min.z + deck.max.z) / 2).toBeCloseTo(p.z, 1);
  });

  it('honks three times, standing still, before pulling out', () => {
    const world = new CargoWorld(0);
    const ts = new TruckSystem(world, truckConfig());
    const t = ts.dispatch('DISCHARGE', 0, null, 2);
    for (let i = 0; i < 120 * 120 && t.state === 'INBOUND'; i++) ts.step(DT);
    ts.sendAway(t);
    const s0 = t.s;
    for (let i = 0; i < 120 * 1.2; i++) ts.step(DT);
    expect(t.honkCount).toBeGreaterThanOrEqual(1);
    expect(t.honkCount).toBeLessThan(3);
    expect(t.s).toBe(s0);
    for (let i = 0; i < 120 * 4; i++) ts.step(DT);
    expect(t.honkCount).toBe(3);
    expect(t.s).toBeGreaterThan(s0);
  });

  it('leaves along the lane, turns out to the road and is removed from the berth', () => {
    const world = new CargoWorld(0);
    const ts = new TruckSystem(world, truckConfig());
    const t = ts.dispatch('DISCHARGE', 0, null, 2);
    for (let i = 0; i < 120 * 120 && t.state === 'INBOUND'; i++) ts.step(DT);
    ts.sendAway(t);
    expect(t.state).toBe('DEPARTING');
    let minSteer = 0;
    for (let i = 0; i < 120 * 120 && t.state !== 'GONE'; i++) {
      ts.step(DT);
      minSteer = Math.min(minSteer, t.steer);
    }
    expect(t.state).toBe('GONE');
    // Turned left (toward −x) back to the road.
    expect(minSteer).toBeLessThan(-0.1);
    expect(world.statics.length).toBe(0);
    expect(ts.laneOccupied(2)).toBe(false);
  });

  it('keeps its distance behind a truck stopped ahead in the same lane', () => {
    const world = new CargoWorld(0);
    const ts = new TruckSystem(world, truckConfig({ quay: { spawnHeadway: 0 } }));
    const a = ts.dispatch('DISCHARGE', 0, null, 3);
    for (let i = 0; i < 120 * 60 && a.state === 'INBOUND'; i++) ts.step(DT);
    // A second truck sent further along the same lane must queue behind the first.
    const b = ts.dispatch('DISCHARGE', 40, null, 3);
    for (let i = 0; i < 120 * 90; i++) ts.step(DT);
    expect(a.state).toBe('PARKED');
    expect(b.state).toBe('INBOUND');
    expect(b.speed).toBeLessThan(0.05);
    const rear = ts.trailerPose(a).z - ts.cfg.trailer.length / 2;
    const gap = rear - ts.front(b).z;
    expect(gap).toBeGreaterThan(ts.cfg.drive.followGap - 0.6);
    expect(gap).toBeLessThan(ts.cfg.drive.followGap + 1.5);
  });

  it('stops for a load hanging low in its path', () => {
    const world = new CargoWorld(0);
    const ts = new TruckSystem(world, truckConfig());
    let blocked = true;
    ts.context = { overheadClear: () => !blocked, hold: (t) => (blocked && t.s > 60 ? 'Load overhead' : null) };
    const t = ts.dispatch('DISCHARGE', 0, null, 3);
    for (let i = 0; i < 120 * 40; i++) ts.step(DT);
    expect(t.state).toBe('INBOUND');
    expect(t.speed).toBe(0);
    expect(t.holding).toBe('Load overhead');
    expect(t.s).toBeLessThan(75);
    blocked = false;
    for (let i = 0; i < 120 * 60 && t.state === 'INBOUND'; i++) ts.step(DT);
    expect(t.state).toBe('PARKED');
  });
});

describe('truck transfers with the crane (spec §13.1, §13.2)', { timeout: 60000 }, () => {
  it('Test J: container placed onto a trailer, released, secured by the driver; the truck departs and the manifest updates', () => {
    const { ops, op, sim } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const id = ops.currentJob().containerId!;
    const e = ops.manifest.get(id)!;
    const c = ops.world.get(id)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.waitUntil(() => ops.acceptingTrucks().length > 0, 120)).toBe(true);
    const truck = ops.acceptingTrucks()[0];
    const p = ops.trucks.trailerPose(truck);
    expect(op.travelTo(p.x, p.z)).toBe(true);
    expect(op.land()).toBe(true);
    // The chassis cones seat it.
    const v = sim.state.placement!.verdict;
    expect(v).toMatchObject({ ok: true, location: 'TRUCK', label: `TRUCK ${truck.plate} · LANE ${truck.lane}` });
    expect(Math.abs(v.guide!.offsetX)).toBeLessThan(0.1);
    expect(Math.abs(v.guide!.offsetZ!)).toBeLessThan(0.1);
    op.unlock();
    expect(e.lifecycle.state).toBe('ON_TRUCK');
    expect(truck.cargoId).toBe(id);
    expect(truck.state).toBe('SECURING');

    // Trucks must not depart before the transfer is complete: the spreader still sits on the box.
    op.wait(4);
    expect(truck.state).toBe('SECURING');
    expect(truck.s).toBeCloseTo(truck.stopS, 1);

    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.waitUntil(() => truck.state === 'DEPARTING', 30)).toBe(true);
    // The box rides away on the chassis.
    const z0 = ops.world.get(id)!.position.z;
    op.wait(3);
    expect(ops.world.get(id)!.position.z).toBeGreaterThan(z0 + 1);
    expect(ops.world.get(id)!.position.y).toBeCloseTo(ops.truckConfig.trailer.deckHeight + c.instance.type.dimensions.height / 2, 6);
    expect(op.waitUntil(() => truck.state === 'GONE', 120)).toBe(true);
    expect(ops.world.get(id)).toBeUndefined();
    expect(ops.manifest.locationLabel(e)).toBe(`DEPARTED · TRUCK ${truck.plate}`);
    expect(ops.manifest.summary().discharged).toBe(1);
    expect(e.lifecycle.state).toBe('ON_TRUCK');
  });

  it('refuses a box set down off the chassis cones, with the sensor showing the overhang', () => {
    const { ops, op, sim } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const c = ops.world.get(ops.currentJob().containerId!)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.waitUntil(() => ops.acceptingTrucks().length > 0, 120)).toBe(true);
    const truck = ops.acceptingTrucks()[0];
    const p = ops.trucks.trailerPose(truck);
    expect(op.travelTo(p.x + 0.6, p.z)).toBe(true);
    expect(op.land()).toBe(true);
    const v = sim.state.placement!.verdict;
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/chassis cones/);
    expect(v.guide!.marginPlus).toBeLessThan(0);
    op.unlock();
    expect(sim.isAttached).toBe(true);
    expect(truck.state).toBe('PARKED');
  });

  it('brings an export on a truck: driver unlocks it, crane lifts it, the empty truck leaves once the spreader is clear', () => {
    const { ops, op, sim } = berth({ importShare: 0, exports: 4, seed: 11, trucks: { driver: { secureTime: 1, unlockTime: 150, clearHeight: 1.5, clearMargin: 1 } } });
    op.wait(0.1);
    expect(ops.phase).toBe('LOAD');
    const id = ops.currentJob().containerId!;
    const e = ops.manifest.get(id)!;
    const truck = ops.trucks.truckCarrying(id)!;
    expect(truck.mission).toBe('EXPORT');
    expect(e.quayLocation).toBe(`TRUCK ${truck.plate} · LANE ${truck.lane}`);
    expect(e.lifecycle.record.location).toBe('TRUCK');
    // Parked but still locked to the chassis: the spreader may not take it yet.
    expect(op.waitUntil(() => truck.state === 'UNLOCKING', 120)).toBe(true);
    const c = ops.world.get(id)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    expect(truck.state).toBe('UNLOCKING');
    op.lock();
    expect(op.events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'NOT_CLEARED' });
    expect(sim.isAttached).toBe(false);
    expect(op.waitUntil(() => e.lifecycle.state === 'BEING_LOADED', 160)).toBe(true);
    expect(truck.state).toBe('READY');
    op.lock();
    expect(sim.attachedContainerId).toBe(id);
    expect(op.hoistTo(3)).toBe(true);
    expect(truck.cargoId).toBeNull();
    // Box only just off the chassis: the truck waits.
    op.wait(1);
    expect(truck.state).toBe('READY');
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.waitUntil(() => truck.state === 'DEPARTING', 10)).toBe(true);
    const slot = e.assignedSlot!;
    expect(op.moveAndLand(ops.geometry.rowX(slot.rowIndex), ops.geometry.slotZ(slot.bayIndex, slot.half), SAFE_Y)).toBe(true);
    expect(sim.state.placement?.verdict).toMatchObject({ ok: true, location: 'SHIP' });
    op.unlock();
    expect(e.lifecycle.state).toBe('SECURING');
    expect(ops.loadJob).not.toBe(id);
  });

  it('keeps empty trucks coming during discharge, one lane each, and sends them away when discharge is over', () => {
    const { ops, op } = berth();
    op.wait(30);
    const discharge = ops.trucks.active().filter((t) => t.mission === 'DISCHARGE');
    expect(discharge.length).toBe(ops.truckConfig.quay.dischargeTrucks);
    expect(new Set(discharge.map((t) => t.lane)).size).toBe(discharge.length);
    expect(discharge.every((t) => t.state === 'PARKED')).toBe(true);
  });
});
