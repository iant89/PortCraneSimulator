import { describe, expect, it } from 'vitest';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { readAlignment } from '../gameplay/spreader/AlignmentSensor';
import { applyCabLook, LEAN_PER_RAD, SEATED_PITCH_MIN } from '../environments/shared/cabLook';
import { TestOperator } from './autopilot';
import { container, FAST_CREW, FAST_TRUCKS } from './helpers';

const SAFE_Y = 18;

const groundSim = () =>
  new CraneSimulation({
    crane: getCraneGeneration(3),
    container: container(20000),
    initialTrolleyPosition: 0,
    initialCableLength: 30,
    containerPlacement: { x: 0, z: 0 },
  });

describe('alignment sensor', () => {
  it('picking up: reads the offset and height over the container below and the drive moves that centre it', () => {
    const sim = groundSim();
    const op = new TestOperator(sim);
    expect(op.travelTo(0.4, -0.25)).toBe(true);
    const r = readAlignment(sim);
    expect(r.mode).toBe('PICK');
    expect(r.status).toBe('ADJUST');
    expect(r.label).toBe(sim.state.container.id);
    expect(r.moveTrolley).toBeCloseTo(-sim.load.state.position.x, 6);
    expect(r.moveGantry).toBeCloseTo(-sim.load.state.position.z, 6);
    expect(r.moveTrolley).toBeLessThan(-0.3);
    expect(r.moveGantry).toBeGreaterThan(0.15);
    expect(r.height).toBeGreaterThan(5);
    expect(r.height).toBeCloseTo(sim.state.loadClearance, 1);

    expect(op.travelTo(0, 0)).toBe(true);
    const centred = readAlignment(sim);
    expect(centred.status).toBe('ALIGNED');
    expect(Math.abs(centred.moveTrolley)).toBeLessThan(centred.tolerance);
  });

  it('with nothing below the empty spreader there is no target', () => {
    const sim = groundSim();
    const op = new TestOperator(sim);
    expect(op.travelTo(20, 0)).toBe(true);
    const r = readAlignment(sim);
    expect(r).toMatchObject({ mode: 'PICK', status: 'NONE', label: null, target: null });
  });

  it('setting down: guides a hoisted discharge box onto the waiting chassis from any height', () => {
    const vessel = getVesselClass('coastal-feeder');
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { seed: 3, importShare: 0.08, exports: 3, hatchWorkBays: 0 });
    const crane = getCraneGeneration(3);
    const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS);
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
    ops.bindCrane(sim);
    const op = new TestOperator(sim);
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const c = ops.world.get(ops.currentJob().containerId!)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.waitUntil(() => ops.acceptingTrucks().length > 0, 120)).toBe(true);
    const truck = ops.acceptingTrucks()[0];
    const p = ops.trucks.trailerPose(truck);

    // Still over the ship: the sensor already points at the truck.
    const far = readAlignment(sim);
    expect(far).toMatchObject({ mode: 'SET', status: 'ADJUST', label: `TRUCK ${truck.plate} · LANE ${truck.lane}` });
    expect(far.moveTrolley).toBeCloseTo(p.x - sim.load.state.position.x, 6);
    expect(far.moveTrolley).toBeLessThan(-5);

    expect(op.travelTo(p.x, p.z)).toBe(true);
    const over = readAlignment(sim);
    expect(over.status).toBe('ALIGNED');
    // Height above the chassis deck, not the quay.
    const bottom = sim.load.state.position.y - c.instance.type.dimensions.height / 2;
    expect(over.height).toBeCloseTo(bottom - ops.truckConfig.trailer.deckHeight, 1);
  }, 30000);
});

describe('cab look and lean', () => {
  const seated = { yaw: 0, pitch: -1.2, lean: 0 };

  it('tilts down to the steepest seated angle, then leans forward with more drag', () => {
    const a = applyCabLook(seated, 0, -0.3);
    expect(a.pitch).toBeCloseTo(SEATED_PITCH_MIN, 9);
    expect(a.lean).toBe(0);
    const b = applyCabLook(a, 0, -LEAN_PER_RAD / 2);
    expect(b.pitch).toBeCloseTo(SEATED_PITCH_MIN, 9);
    expect(b.lean).toBeCloseTo(0.5, 9);
  });

  it('fully forward, the head tips to look plumb down but no further', () => {
    const v = applyCabLook(seated, 0, -10);
    expect(v.lean).toBe(1);
    expect(v.pitch).toBeLessThan(SEATED_PITCH_MIN);
    expect(v.pitch).toBeGreaterThan(-Math.PI / 2);
  });

  it('looking back up sits back before the view tilts up again', () => {
    const forward = applyCabLook(seated, 0, -10);
    const head = applyCabLook(forward, 0, SEATED_PITCH_MIN - forward.pitch);
    expect(head.pitch).toBeCloseTo(SEATED_PITCH_MIN, 9);
    expect(head.lean).toBe(1);
    const back = applyCabLook(head, 0, LEAN_PER_RAD);
    expect(back.lean).toBeCloseTo(0, 9);
    expect(back.pitch).toBeCloseTo(SEATED_PITCH_MIN, 9);
    const up = applyCabLook(back, 0, 0.4);
    expect(up.pitch).toBeCloseTo(SEATED_PITCH_MIN + 0.4, 9);
    expect(applyCabLook(up, 0, 5).pitch).toBeCloseTo(0.3, 9);
  });
});
