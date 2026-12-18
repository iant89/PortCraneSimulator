import { describe, expect, it } from 'vitest';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { Stowage } from '../gameplay/cargo/Stowage';
import { CargoDependencySystem } from '../gameplay/cargo/CargoDependencySystem';
import { getContainerType } from '../gameplay/cargo/ContainerTypes';
import { DeckLayout } from '../gameplay/crew/DeckLayout';
import { DEFAULT_GROUND_CREW, groundCrewConfig } from '../gameplay/crew/GroundCrewConfig';
import { LashingSystem } from '../gameplay/lashing/LashingSystem';
import { SafetySystem } from '../gameplay/safety/SafetySystem';
import { TestOperator } from './autopilot';
import { FAST_CREW, FAST_TRUCKS } from './helpers';

const SAFE_Y = 18;
const feeder = getVesselClass('coastal-feeder');

const berth = (opts: { seed?: number; importShare?: number; exports?: number; hatchWorkBays?: number; crew?: typeof FAST_CREW } = {}) => {
  const plan = generatePortCall(feeder, new VesselGeometry(feeder, BERTH_PLACEMENT), {
    seed: opts.seed ?? 3,
    importShare: opts.importShare ?? 0.08,
    exports: opts.exports ?? 3,
    hatchWorkBays: opts.hatchWorkBays ?? 0,
  });
  const crane = getCraneGeneration(3);
  const ops = new ShipOperations(plan, crane, opts.crew ?? FAST_CREW, FAST_TRUCKS);
  const [g0, g1] = ops.gantryRange();
  crane.gantry.travelMin = g0;
  crane.gantry.travelMax = g1;
  const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
  ops.bindCrane(sim);
  return { plan, ops, sim, op: new TestOperator(sim) };
};

/** A small bay plan to exercise the lashing rules directly. */
const lashingRig = () => {
  const g = new VesselGeometry(feeder, BERTH_PLACEMENT);
  const st = new Stowage(g);
  const layout = new DeckLayout(g);
  const lashing = new LashingSystem(layout, st, DEFAULT_GROUND_CREW.reach);
  const deps = new CargoDependencySystem(g, st);
  deps.lashingBlock = (id, half) => (lashing.unfittedUnder(id, half).length ? `Lashings on ${id} not fitted yet` : null);
  const t40 = getContainerType('40GP');
  const t20 = getContainerType('20GP');
  const put = (id: string, rowIndex: number, tierIndex: number, half: 'BOTH' | 'FORE' | 'AFT' = 'BOTH', state: 'SECURED' | 'RELEASED' = 'SECURED') => {
    const slot = { bayIndex: 2, half, rowIndex, zone: 'DECK' as const, tierIndex };
    const type = half === 'BOTH' ? t40 : t20;
    st.place({ containerId: id, slot, type, grossMass: 20000 });
    lashing.fit(id, slot, type, state);
    return slot;
  };
  return { g, st, lashing, deps, put, t40 };
};

describe('lashing equipment (spec §9)', () => {
  it('fits twistlocks, lashing rods and turnbuckles where real ships carry them', () => {
    const { lashing, put } = lashingRig();
    for (let t = 0; t < 4; t++) put(`S${t}`, 4, t);
    put('P0F', 2, 0, 'FORE');
    put('P0A', 2, 0, 'AFT');
    const kinds = (id: string) => lashing.restraintsOf(id).map((r) => r.kind);
    // Every deck container is locked at its four bottom corners.
    for (const id of ['S0', 'S1', 'S2', 'S3', 'P0F']) expect(kinds(id).filter((k) => k.startsWith('TWISTLOCK')).length).toBe(4);
    // Rods and turnbuckles on the lower tiers, at both bay-end faces.
    for (const id of ['S0', 'S1', 'S2']) {
      expect(kinds(id).filter((k) => k === 'LASHING_ROD').length).toBe(4);
      expect(kinds(id).filter((k) => k === 'TURNBUCKLE').length).toBe(4);
    }
    expect(kinds('S3')).not.toContain('LASHING_ROD');
    // First tier is lashed at its top castings from the coaming; higher tiers at their bottom castings from the bridge.
    expect(lashing.restraintsOf('S0').filter((r) => r.kind === 'LASHING_ROD').every((r) => r.casting === 'TOP' && r.anchor === 'LASHING_EYE')).toBe(true);
    expect(lashing.restraintsOf('S1').filter((r) => r.kind === 'LASHING_ROD').every((r) => r.casting === 'BOTTOM' && r.anchor === 'BRIDGE_PLATE')).toBe(true);
    // Nobody can reach the mid-bay ends of a 20 ft pair: fully automatic twistlocks there, and no rods.
    const mid = lashing.restraintsOf('P0F').filter((r) => r.end === 'AFT');
    expect(mid.every((r) => r.kind === 'TWISTLOCK_FATL' && r.face === null)).toBe(true);
    expect(lashing.restraintsOf('P0F').filter((r) => r.end === 'FORE').some((r) => r.kind === 'TWISTLOCK_SATL')).toBe(true);
  });

  it('puts fully automatic twistlocks where a lasher cannot reach with a pole', () => {
    const { lashing, put } = lashingRig();
    for (let t = 0; t < 5; t++) put(`T${t}`, 4, t);
    const reach = DEFAULT_GROUND_CREW.reach.pole;
    for (const r of lashing.restraintsOf('T4').filter((x) => x.kind.startsWith('TWISTLOCK'))) {
      if (r.kind === 'TWISTLOCK_SATL') expect(r.position.y - r.level!.y).toBeLessThanOrEqual(reach);
      else expect(r.face).toBeNull();
    }
    expect(lashing.restraintsOf('T0').filter((r) => r.kind.startsWith('TWISTLOCK')).every((r) => r.kind === 'TWISTLOCK_SATL')).toBe(true);
  });

  it('enforces the procedure: turnbuckle before rod, and no reaching under a container', () => {
    const { lashing, st, put } = lashingRig();
    put('L0', 4, 0);
    put('L1', 4, 1);
    const rod = lashing.restraintsOf('L1').find((r) => r.kind === 'LASHING_ROD')!;
    const tb = lashing.get(rod.id.replace(':ROD', ':TB'))!;
    expect(lashing.release(rod.id)).toBe(false);
    expect(lashing.releaseRefusal(rod)).toMatch(/Turnbuckle/);
    expect(lashing.release(tb.id)).toBe(true);
    expect(lashing.release(rod.id)).toBe(true);
    expect(lashing.condition('L1')).toBe('PARTIALLY_RELEASED');
    // L0's top-casting rods sit under L1: structurally inaccessible until L1 is gone.
    const lower = lashing.restraintsOf('L0').filter((r) => r.casting === 'TOP');
    expect(lower.length).toBeGreaterThan(0);
    for (const r of lower) {
      expect(lashing.blockedBy(r)).toBe('L1');
      expect(lashing.release(r.id)).toBe(false);
    }
    st.remove('L1');
    lashing.remove('L1');
    const tbs = lower.filter((r) => r.kind === 'TURNBUCKLE');
    for (const r of tbs) expect(lashing.release(r.id)).toBe(true);
    for (const r of lower.filter((x) => x.kind === 'LASHING_ROD')) expect(lashing.release(r.id)).toBe(true);
  });

  it('will not load on top of a container whose top lashings are not fitted yet', () => {
    const { deps, lashing, put, t40 } = lashingRig();
    put('B0', 4, 0, 'BOTH', 'RELEASED');
    const above = { bayIndex: 2, half: 'BOTH' as const, rowIndex: 4, zone: 'DECK' as const, tierIndex: 1 };
    const codes = () => deps.validateLoading({ containerId: 'N', type: t40, grossMass: 20000 }, above).map((v) => v.code);
    expect(codes()).toContain('LASHING_INCOMPLETE');
    for (const r of lashing.unfittedUnder('B0')) {
      if (r.kind === 'LASHING_ROD') lashing.secure(r.id);
    }
    for (const r of lashing.unfittedUnder('B0')) lashing.secure(r.id);
    expect(codes()).not.toContain('LASHING_INCOMPLETE');
  });
});

describe('ground crew at work (spec §8.1, §9.1)', { timeout: 60000 }, () => {
  it('walks to the container, removes each restraint in turn, stands clear, then the container is cleared', () => {
    const { ops } = berth({ crew: {} });
    const lasher = ops.crew.lashers[0];
    const start = { ...lasher.position };
    const seen = new Set<string>();
    let travelled = 0;
    let last = { ...lasher.position };
    let partial = false;
    let clearedAt = -1;
    let target: string | null = null;
    for (let t = 0; t < 400 * 10 && clearedAt < 0; t++) {
      ops.update(0.1);
      for (const m of ops.crew.lashers) seen.add(m.activity);
      travelled += Math.hypot(lasher.position.x - last.x, lasher.position.z - last.z);
      last = { ...lasher.position };
      target ??= ops.manifest.all().find((e) => e.lifecycle.state === 'UNLASHING' && ops.lashing.crewRestraints(e.container.containerId).length > 0)?.container.containerId ?? null;
      if (target && ops.manifest.get(target)!.lifecycle.record.lashing === 'PARTIALLY_RELEASED') partial = true;
      if (target && ops.manifest.get(target)!.lifecycle.state === 'CLEARED') clearedAt = ops.time;
    }
    expect(target).not.toBeNull();
    expect(clearedAt).toBeGreaterThan(0);
    expect(partial).toBe(true);
    for (const a of ['WALKING', 'INSPECTING', 'UNLASHING', 'CONFIRMING', 'SIGNALLING']) expect(seen).toContain(a);
    expect(travelled).toBeGreaterThan(5);
    expect(Math.hypot(lasher.position.x - start.x, lasher.position.z - start.z)).toBeGreaterThan(0);
    // Real work takes real time: at least the restraint work of one end.
    const w = DEFAULT_GROUND_CREW.work;
    const restraints = ops.lashing.restraintsOf(target!).length || 1;
    expect(clearedAt).toBeGreaterThan(DEFAULT_GROUND_CREW.crew.inspectTime + Math.min(w.twistlockUnlock, w.turnbuckleSlacken) * Math.min(2, restraints));
    // Every restraint a lasher handles is off; nobody is left in the lift zone.
    expect(ops.lashing.isReleased(target!)).toBe(true);
    expect(ops.crewInLiftZone(ops.world.get(target!)!)).toHaveLength(0);
  });

  it('Test H: the spreader refuses a container the crew is still unlashing, and the attempt is logged', () => {
    const { ops, op, sim } = berth();
    const partly = () => ops.manifest.all().find((x) => x.lifecycle.record.lashing === 'PARTIALLY_RELEASED');
    expect(op.waitUntil(() => !!partly(), 60)).toBe(true);
    const e = partly()!;
    const c = ops.world.get(e.container.containerId)!;
    // The gang stops for a break: the container stays partially released while we try.
    ops.crew.update = () => {};
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    expect(e.lifecycle.state).not.toBe('CLEARED');
    op.lock();
    expect(op.events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'NOT_CLEARED' });
    expect(sim.isAttached).toBe(false);
    expect(ops.safety.count('UNAUTHORIZED_LIFT')).toBe(1);
    // The signalman only calls "area not clear" for the container being worked, not any lashed box under the spreader.
    expect(ops.signal).toBe(ops.currentJob().containerId === e.container.containerId ? 'AREA_NOT_CLEAR' : 'NONE');
  });

  it('secures a loaded container: automatic locks on landing, crew fits the rest, then it counts as loaded', () => {
    const { ops, op, sim } = berth({ importShare: 0, exports: 4, seed: 11 });
    op.wait(0.1);
    const job = ops.currentJob();
    const id = job.containerId!;
    const e = ops.manifest.get(id)!;
    expect(op.waitUntil(() => e.lifecycle.state === 'BEING_LOADED', 120)).toBe(true);
    const c = ops.world.get(id)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    const slot = e.assignedSlot!;
    expect(op.moveAndLand(ops.geometry.rowX(slot.rowIndex), ops.geometry.slotZ(slot.bayIndex, slot.half), SAFE_Y)).toBe(true);
    op.unlock();
    expect(sim.isAttached).toBe(false);
    expect(e.lifecycle.state).toBe('SECURING');
    const rs = ops.lashing.restraintsOf(id);
    expect(rs.filter((r) => r.kind === 'TWISTLOCK_FATL').every((r) => r.state === 'SECURED')).toBe(true);
    if (slot.zone === 'DECK') expect(ops.crew.ordersFor(id).length).toBeGreaterThan(0);
    op.hoistTo(SAFE_Y);
    expect(op.waitUntil(() => e.lifecycle.state === 'FULLY_SECURED', 120)).toBe(true);
    expect(ops.lashing.isSecured(id)).toBe(true);
    expect(ops.manifest.summary().loaded).toBe(1);
  });
});

describe('hatch covers worked by the crew', { timeout: 60000 }, () => {
  /** Strip the deck cargo off one hatch so the hold below can be worked. */
  const clearHatch = (ops: ShipOperations, b: number) => {
    for (const u of ops.deps.deckCargoOnHatch(b)) {
      ops.stowage.remove(u.containerId);
      ops.lashing.remove(u.containerId);
      ops.world.removeContainer(u.containerId);
      ops.manifest.get(u.containerId)!.slot = null;
      ops.skipped.set(u.containerId, 'test');
    }
  };

  it('knocks off cleats, then runs the hydraulics; the panels fold gradually and the hold opens', () => {
    const { ops } = berth({ crew: FAST_CREW, importShare: 0.1 });
    const b = 1;
    clearHatch(ops, b);
    // Nobody can open a cleated cover.
    ops.hatches.command(b, 1);
    ops.hatches.step(0.1);
    expect(ops.hatches.cover(b).inhibit).toBe('Cleats fitted');
    expect(ops.hatches.cover(b).angle).toBe(0);
    ops.hatches.command(b, 0);

    ops.requestHatch('OPEN', b);
    const angles: number[] = [];
    let cleatsOffBeforeMoving = true;
    for (let t = 0; t < 3000 && ops.hatchBusy(b); t++) {
      ops.update(0.05);
      const a = ops.hatches.cover(b).angle;
      if (a > 0 && !ops.hatches.cleatsReleased(b)) cleatsOffBeforeMoving = false;
      angles.push(a);
    }
    expect(ops.hatches.isOpen(b)).toBe(true);
    expect(cleatsOffBeforeMoving).toBe(true);
    // Rate-limited hydraulics: many steps between closed and open, never a jump.
    const moving = angles.filter((a) => a > 0 && a < DEFAULT_GROUND_CREW.hatch.openAngle);
    expect(moving.length).toBeGreaterThan(10);
    const jumps = angles.slice(1).map((a, i) => a - angles[i]);
    expect(Math.max(...jumps)).toBeLessThanOrEqual(FAST_CREW.hatch!.maxRate! * 0.05 + 1e-9);
    // Physics follows: the cover no longer supports anything, the folded panels are solid.
    const hatch = ops.world.statics.find((s) => s.id === ops.geometry.hatchId(b))!;
    expect(hatch.enabled).toBe(false);
    expect(ops.world.statics.find((s) => s.id === ops.hatches.foldId(b, 'FORE'))!.enabled).toBe(true);
    expect(ops.deps.hatchOpen(b)).toBe(true);
    // An operator stood at the control stand on the walkway to do it.
    expect(ops.crew.lashers.some((m) => Math.abs(m.position.x - ops.layout.portWalkwayX) < 0.1)).toBe(true);

    // And back: fold down, then cleat it.
    ops.requestHatch('CLOSE', b);
    for (let t = 0; t < 3000 && ops.hatchBusy(b); t++) ops.update(0.05);
    expect(ops.hatches.condition(b)).toBe('CLOSED_CLEATED');
    expect(hatch.enabled).toBe(true);
  });

  it('will not swing the panels while anyone is in their sweep', () => {
    const { ops } = berth();
    const b = 2;
    clearHatch(ops, b);
    for (const k of ops.hatches.cover(b).cleats) ops.hatches.setCleat(k.id, false);
    const m = ops.crew.lashers[0];
    m.position = { x: ops.geometry.centreX, y: 2.6, z: ops.geometry.bayCentreZ(b) + 6.25 };
    expect(ops.hatches.driveRefusal(b, 1)).toBe('Crew in the way of the panels');
  });
});

describe('signals and safety (spec §8.3, §8.4)', { timeout: 60000 }, () => {
  it('signals the operator through a lift: ready, raise, move toward dock, landed', () => {
    const { ops, op } = berth();
    const signals = new Set<string>();
    const orig = ops.update.bind(ops);
    ops.update = (dt: number) => {
      orig(dt);
      signals.add(ops.signal);
    };
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const id = ops.currentJob().containerId!;
    const c = ops.world.get(id)!;
    op.wait(0.2);
    expect(ops.signal).toBe('READY_TO_LIFT');
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(ops.signal).toBe('RAISE');
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    expect(op.travelTo(4, c.position.z)).toBe(true);
    expect(op.land()).toBe(true);
    for (const s of ['READY_TO_LIFT', 'RAISE', 'MOVE_TOWARD_DOCK', 'LOWER_SLOWLY', 'CONTAINER_LANDED']) expect(signals).toContain(s);
  });

  it('records a load carried over crew, the STOP signal, and a STOP ignored', () => {
    const { ops, op, sim } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const id = ops.currentJob().containerId!;
    const c = ops.world.get(id)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    // Park the signalman on the quay-side walkway right under the load's path, and keep him there.
    const sm = ops.crew.signalman!;
    const spot = ops.layout.walkwayPoint('PORT', c.position.z);
    sm.position = { ...spot };
    ops.crew.signalPost = spot;
    const keep = ops.crew.update.bind(ops.crew);
    ops.crew.update = (dt: number) => {
      keep(dt);
      sm.position = { ...spot };
      sm.steps = [];
    };
    // Drive across without stopping.
    expect(op.travelTo(spot.x, c.position.z, 0.05, 120)).toBe(true);
    expect(ops.safety.count('LOAD_OVER_CREW')).toBeGreaterThanOrEqual(1);
    expect(ops.signal).toBe('STOP');
    // Keep the gantry running under STOP past the grace period.
    sim.setInputProvider(() => ({ ...sim.state.input, trolleyHorizontal: 0.6, trolleyVertical: 0, hoist: 0 }));
    for (let i = 0; i < Math.round((DEFAULT_GROUND_CREW.safety.stopGrace + 1.5) / sim.dt); i++) sim.step();
    expect(ops.safety.count('IGNORED_STOP')).toBeGreaterThanOrEqual(1);
    expect(ops.safety.totalPenalties).toBeGreaterThan(0);
  });

  it('logs an attempted release of a hanging load', () => {
    const { ops, op } = berth();
    expect(op.waitUntil(() => ops.currentJob().status.startsWith('Cleared'), 120)).toBe(true);
    const c = ops.world.get(ops.currentJob().containerId!)!;
    expect(op.moveAndLand(c.position.x, c.position.z, SAFE_Y)).toBe(true);
    op.lock();
    expect(op.hoistTo(SAFE_Y)).toBe(true);
    op.unlock();
    expect(op.events).toContainEqual({ type: 'UNLOCK_REFUSED', reason: 'UNDER_LOAD' });
    expect(ops.safety.count('UNSUPPORTED_RELEASE')).toBe(1);
  });

  it('warns first, then fines repeat offences', () => {
    const s = new SafetySystem(groundCrewConfig({ safety: { warningsBeforeFine: 1 } }).safety);
    const a = s.record('UNAUTHORIZED_LIFT', 0, 'first');
    const b = s.record('UNAUTHORIZED_LIFT', 1, 'second');
    expect(a.warning).toBe(true);
    expect(a.penalty).toBe(0);
    expect(b.warning).toBe(false);
    expect(b.penalty).toBe(DEFAULT_GROUND_CREW.safety.penalties.UNAUTHORIZED_LIFT);
    expect(s.totalPenalties).toBe(b.penalty);
  });
});
