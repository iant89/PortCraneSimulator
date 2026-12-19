/**
 * Test M: career and progression (spec Stage 8, §19, §23, §25, §32.4).
 * Earnings and penalties, upgrades that change the real physics within each
 * crane's limits, anti-sway progression, career statistics and saves.
 */
import { describe, expect, it } from 'vitest';
import { container, makeSim, runFor, scripted } from './helpers';
import { FAST_CREW, FAST_TRUCKS } from './helpers';
import { PortCallPilot } from './portCallPilot';
import { buildCraneConfig, CRANE_MODELS, factoryConfig, getCategory, getModel, UPGRADES, UPGRADE_CATEGORIES, tierBlocked } from '../gameplay/career/CraneCatalogue';
import { CareerSystem, handlingAccuracy, newCareer } from '../gameplay/career/CareerSystem';
import { MemoryStorage, parseSave, SaveSystem, SAVE_KEY } from '../gameplay/career/SaveSystem';
import { ECONOMY, ShiftLedger } from '../gameplay/career/ShiftLedger';
import { CareerSession } from '../gameplay/career/CareerSession';
import type { OperationsRecord } from '../gameplay/cargo/ShipOperations';
import type { CraneConfig } from '../gameplay/crane/CraneConfig';
import type { TurnaroundReport } from '../gameplay/cargo/TurnaroundReport';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCranePreset } from '../gameplay/crane/cranePresets';

const GEN1 = 'sts-articulated-panamax';
const GEN2 = 'sts-raised-post-panamax';
const GEN3 = 'sts-super-post-panamax';

const read = (c: CraneConfig, path: string): number => (path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown>)[k], c) as number | undefined) ?? 0;

describe('Test M1: crane models and upgrades', () => {
  it('every model with any combination of fitted tiers is a valid crane', () => {
    for (const m of CRANE_MODELS) {
      for (const cat of UPGRADES) {
        for (let t = 0; t <= cat.tiers.length; t++) expect(() => buildCraneConfig(m.craneId, { [cat.id]: t })).not.toThrow();
      }
      const all = Object.fromEntries(UPGRADES.map((c) => [c.id, c.tiers.length]));
      expect(() => buildCraneConfig(m.craneId, all)).not.toThrow();
    }
  });

  it('upgrades move parameters toward the model limit and never past it (spec §32.4)', () => {
    for (const m of CRANE_MODELS) {
      const base = factoryConfig(m.craneId);
      const full = buildCraneConfig(m.craneId, Object.fromEntries(UPGRADES.map((c) => [c.id, c.tiers.length])));
      for (const [path, limit] of Object.entries(m.limits)) {
        const from = read(base, path);
        const to = read(full, path);
        const lo = Math.min(from, limit) - 1e-9;
        const hi = Math.max(from, limit) + 1e-9;
        expect(to, `${m.craneId} ${path}`).toBeGreaterThanOrEqual(lo);
        expect(to, `${m.craneId} ${path}`).toBeLessThanOrEqual(hi);
      }
    }
  });

  it('a fully upgraded old crane is still not a newer model', () => {
    const fullGen1 = buildCraneConfig(GEN1, Object.fromEntries(UPGRADES.map((c) => [c.id, c.tiers.length])));
    const gen2 = factoryConfig(GEN2);
    expect(fullGen1.trolley.maxSpeed).toBeLessThan(gen2.trolley.maxSpeed);
    expect(fullGen1.trolley.motorMaxForce).toBeLessThan(gen2.trolley.motorMaxForce);
    expect(fullGen1.hoist.ratedCapacity).toBeLessThan(gen2.hoist.ratedCapacity);
    expect(fullGen1.antiSwayLevel).toBe(getModel(GEN1).antiSwayMax);
  });

  it('upgrades change the actual parameters, not a bonus on the result', () => {
    const base = factoryConfig(GEN1);
    const motors = buildCraneConfig(GEN1, { motors: 2 });
    expect(motors.trolley.motorMaxForce).toBeGreaterThan(base.trolley.motorMaxForce);
    expect(motors.trolley.motorResponseTime).toBeLessThan(base.trolley.motorResponseTime);
    expect(motors.trolley.maxBraking).toBe(base.trolley.maxBraking);
    const brakes = buildCraneConfig(GEN1, { braking: 3 });
    expect(brakes.trolley.maxBraking).toBeCloseTo(getModel(GEN1).limits['trolley.maxBraking'], 6);
    const ropes = buildCraneConfig(GEN1, { cable: 3 });
    expect(ropes.cable.axialStiffness).toBeGreaterThan(base.cable.axialStiffness);
    const spreader = buildCraneConfig(GEN1, { spreader: 3 });
    expect(spreader.spreader.compatibleSizes).toContain('45ft');
    expect(spreader.spreader.alignmentAssist).toBe(true);
    expect(spreader.spreader.twistlockTime).toBeLessThan(base.spreader.twistlockTime);
    const cab = buildCraneConfig(GEN1, { cab: 3 });
    expect(cab.cab).toMatchObject({ instrumentation: 3, cctv: true });
    const lights = buildCraneConfig(GEN1, { lighting: 1 });
    expect(lights.lighting!.boomIntensityCd).toBeGreaterThan(base.lighting!.boomIntensityCd);
  });

  it('the safe working load is set by the weaker of the hoist and the ropes', () => {
    const base = factoryConfig(GEN1).hoist.ratedCapacity;
    expect(buildCraneConfig(GEN1, { hoist: 3 }).hoist.ratedCapacity).toBe(base);
    expect(buildCraneConfig(GEN1, { cable: 3 }).hoist.ratedCapacity).toBe(base);
    const one = buildCraneConfig(GEN1, { hoist: 3, cable: 1 }).hoist.ratedCapacity;
    const both = buildCraneConfig(GEN1, { hoist: 3, cable: 3 }).hoist.ratedCapacity;
    expect(one).toBeGreaterThan(base);
    expect(both).toBeGreaterThan(one);
    expect(both).toBeCloseTo(getModel(GEN1).limits['hoist.ratedCapacity'], 6);
  });

  it('crane floodlights follow the fitted lighting (spec §19.2 LIGHTING)', () => {
    const dim = new CraneSimulation({ crane: factoryConfig(GEN1), container: container() });
    const bright = new CraneSimulation({ crane: buildCraneConfig(GEN1, { lighting: 3 }), container: container() });
    const total = (s: CraneSimulation, g: string) => s.environment.lighting.fixtures.filter((f) => f.group === g).reduce((a, f) => a + f.intensityCd, 0);
    expect(total(dim, 'CRANE')).toBeCloseTo(getModel(GEN1).lighting.boomIntensityCd, 0);
    expect(total(bright, 'CRANE')).toBeGreaterThan(total(dim, 'CRANE') * 3);
    expect(total(bright, 'WORK')).toBeGreaterThan(total(dim, 'WORK') * 3);
    const p = { x: 30, y: 0, z: 0 };
    const pose = { gantryZ: 0, trolleyX: 30 };
    const on = { DOCK: false, CRANE: true, WORK: true, SHIP: false };
    expect(bright.environment.lighting.artificialLux(p, pose, on)).toBeGreaterThan(dim.environment.lighting.artificialLux(p, pose, on) * 3);
  });
});

/** Trolley run: full stick for `drive` seconds, then neutral until stopped. */
const trolleyRun = (crane: CraneConfig, drive = 12) => {
  const sim = makeSim({ crane, initialTrolleyPosition: 0, initialCableLength: 20 });
  sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < drive ? 1 : 0 })));
  let peakSpeed = 0;
  let stopAt = 0;
  let xAtRelease = 0;
  runFor(sim, drive + 20, (s) => {
    const v = s.state.trolley.velocity;
    peakSpeed = Math.max(peakSpeed, v);
    if (s.state.time <= drive) xAtRelease = s.state.trolley.position;
    else if (!stopAt && Math.abs(v) < 0.01) stopAt = s.state.time;
  });
  return { sim, peakSpeed, distance: sim.state.trolley.position, stoppingDistance: sim.state.trolley.position - xAtRelease, stopAt };
};

describe('Test M2: the player feels the difference', { timeout: 120000 }, () => {
  it('motor upgrades make the trolley go further in the same time', () => {
    const base = trolleyRun(factoryConfig(GEN1));
    const up = trolleyRun(buildCraneConfig(GEN1, { motors: 3 }));
    expect(up.peakSpeed).toBeGreaterThan(base.peakSpeed + 0.2);
    expect(up.distance).toBeGreaterThan(base.distance * 1.15);
  });

  it('brake upgrades stop the trolley in a shorter distance from the same speed', () => {
    // Same motors, so the same speed at release.
    const base = trolleyRun(factoryConfig(GEN1));
    const braked = trolleyRun(buildCraneConfig(GEN1, { braking: 3 }));
    expect(braked.peakSpeed).toBeCloseTo(base.peakSpeed, 1);
    expect(braked.stoppingDistance).toBeLessThan(base.stoppingDistance * 0.8);
  });

  it('crane models are different machines: the modern crane outruns the old one', () => {
    const old = trolleyRun(factoryConfig(GEN1));
    const modern = trolleyRun(factoryConfig(GEN3));
    expect(modern.distance).toBeGreaterThan(old.distance * 1.8);
  });

  it('anti-sway progression: fitting assistance to the old crane damps the swing it leaves after a stop', () => {
    const swing = (crane: CraneConfig) => {
      const sim = makeSim({ crane, initialTrolleyPosition: 0, initialCableLength: 25 });
      sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 10 ? 1 : 0 })));
      runFor(sim, 22);
      let peak = 0;
      runFor(sim, 20, (s) => (peak = Math.max(peak, Math.abs(s.state.load.swingAngleX))));
      return peak;
    };
    const manual = swing(buildCraneConfig(GEN1, { motors: 3, braking: 3 }));
    const assisted = swing(buildCraneConfig(GEN1, { motors: 3, braking: 3, antiSway: 2 }));
    expect(buildCraneConfig(GEN1, { antiSway: 2 }).antiSwayLevel).toBe(2);
    expect(assisted).toBeLessThan(manual * 0.7);
  });

  it('anti-sway cannot be fitted beyond what the crane can carry', () => {
    expect(tierBlocked(GEN1, 'antiSway', 3)).not.toBeNull();
    expect(buildCraneConfig(GEN1, { antiSway: 4 }).antiSwayLevel).toBe(2);
  });
});

const move = (over: Partial<Extract<OperationsRecord, { type: 'MOVE' }>> = {}): OperationsRecord => ({
  type: 'MOVE',
  containerId: 'MSCU 100001-0',
  direction: 'IMPORT',
  size: '40ft',
  grossMass: 20000,
  to: 'TRUCK',
  landingError: 0.02,
  landingSpeed: 0.1,
  collisions: 0,
  worstCollision: 0,
  ...over,
});

const report = (over: Partial<TurnaroundReport['stats']> = {}, ok = true): TurnaroundReport => ({
  vessel: 'TEST VESSEL',
  ok,
  checks: [],
  stats: {
    startedAt: 0,
    finishedAt: 3600,
    dischargeDuration: 1800,
    loadDuration: 1800,
    totalDuration: 3600,
    discharged: 6,
    loaded: 6,
    movesPerHour: 12,
    trucks: 12,
    crewOrders: 4,
    hatchCycles: 0,
    hardLandings: 0,
    damaged: 0,
    collisions: 0,
    safetyViolations: 0,
    safetyFines: 0,
    skipped: 0,
    ...over,
  },
});

describe('Test M3: earnings and penalties (spec §23)', () => {
  const e = ECONOMY;
  const base40 = e.move.base['40ft'] + e.move.perTonne * 20;

  it('pays each move by size and weight, with accuracy and safe-handling bonuses', () => {
    const l = new ShiftLedger(3);
    const [excellent] = l.record(move());
    expect(excellent.amount).toBe(Math.round(base40 * (1 + e.accuracy.excellentBonus + e.safe.bonus)));
    const [fair] = l.record(move({ landingError: 0.09, landingSpeed: 0.6 }));
    expect(fair.amount).toBe(Math.round(base40));
    const [small] = l.record(move({ size: '20ft', grossMass: 10000, landingError: 0.05, collisions: 1 }));
    expect(small.amount).toBe(Math.round((e.move.base['20ft'] + e.move.perTonne * 10) * (1 + e.accuracy.goodBonus)));
    const [hold] = l.record(move({ to: 'HOLD', direction: 'EXPORT', landingError: 0.09, landingSpeed: 0.6 }));
    expect(hold.amount).toBe(Math.round(base40 + e.move.hold));
    expect(l.totals).toMatchObject({ moves: 4, discharged: 3, loaded: 1, measured: 4, accurate: 2 });
  });

  it('charges damage, drops, collisions, overloads and safety fines', () => {
    const l = new ShiftLedger(3);
    const [hard] = l.record({ type: 'DAMAGE', containerId: 'A', impactSpeed: 1.3, cause: 'LANDING' });
    expect(hard.amount).toBe(-Math.round(e.penalties.damagedContainer + e.penalties.damagePerMps * 0.5));
    const [drop] = l.record({ type: 'DAMAGE', containerId: 'B', impactSpeed: 3, cause: 'LANDING' });
    expect(drop.amount).toBe(-e.penalties.droppedContainer);
    expect(l.record({ type: 'COLLISION', containerId: 'A', impactSpeed: 0.05, hit: null })).toEqual([]);
    const [bump] = l.record({ type: 'COLLISION', containerId: 'A', impactSpeed: 0.5, hit: 'C' });
    expect(bump.amount).toBe(-Math.round(e.penalties.collisionMin + e.penalties.collisionPerMps * 0.5));
    const [over] = l.record({ type: 'OVERLOAD', containerId: 'A' });
    expect(over.amount).toBe(-e.penalties.overload);
    const violation = { id: 1, kind: 'IGNORED_STOP' as const, time: 0, text: 'kept moving', penalty: 0, warning: true, containerId: null };
    expect(l.record({ type: 'VIOLATION', violation })).toEqual([]);
    const [fine] = l.record({ type: 'VIOLATION', violation: { ...violation, penalty: 3000, warning: false } });
    expect(fine.amount).toBe(-3000);
    expect(l.totals).toMatchObject({ damaged: 2, collisions: 2, violations: 2, overloads: 1, fines: 3000 });
    expect(l.totals.net).toBe(-l.totals.charged);
  });

  it('a completed call pays a completion bonus, more when clean, and a productivity bonus that never deducts', () => {
    const clean = new ShiftLedger(3).record({ type: 'CALL_COMPLETE', report: report() });
    const base = e.completion.base + 12 * e.completion.perMove;
    expect(clean[0].amount).toBe(Math.round(base * (1 + e.completion.cleanBonus)));
    expect(clean[1].kind).toBe('PRODUCTIVITY');
    expect(clean[1].amount).toBe(12 * e.productivity.perMoveAtTarget);
    const dirty = new ShiftLedger(3).record({ type: 'CALL_COMPLETE', report: report({ damaged: 1, movesPerHour: 2 }) });
    expect(dirty).toHaveLength(1);
    expect(dirty[0].amount).toBe(Math.round(base));
    // The old crane has a lower productivity target: the same pace earns the full bonus there.
    const slowOld = new ShiftLedger(1).record({ type: 'CALL_COMPLETE', report: report({ movesPerHour: 6 }) });
    expect(slowOld[1].amount).toBe(12 * e.productivity.perMoveAtTarget);
    const failed = new ShiftLedger(3).record({ type: 'CALL_COMPLETE', report: report({}, false) });
    expect(failed[0].amount).toBe(Math.round(base * (1 + e.completion.cleanBonus) * e.completion.failedChecksFactor));
  });
});

describe('Test M4: career purchases and statistics', () => {
  it('starts on the old crane and buys upgrades in order with earned money', () => {
    const c = new CareerSystem();
    expect(c.state.activeCraneId).toBe(GEN1);
    expect(c.craneConfig().generation).toBe(1);
    c.state.balance = 0;
    expect(c.buyUpgrade(GEN1, 'motors')).toMatchObject({ ok: false });
    c.bank([{ id: 1, time: 0, kind: 'MOVE', label: '', detail: [], amount: 50000, containerId: null }]);
    const first = c.buyUpgrade(GEN1, 'motors');
    expect(first).toMatchObject({ ok: true, tier: 1 });
    expect(c.fittedTier(GEN1, 'motors')).toBe(1);
    expect(c.buyUpgrade(GEN1, 'motors')).toMatchObject({ ok: true, tier: 2 });
    expect(c.craneConfig().trolley.motorMaxForce).toBe(buildCraneConfig(GEN1, { motors: 2 }).trolley.motorMaxForce);
    expect(c.balance).toBe(50000 - c.state.stats.spent);
    expect(c.state.stats.totalEarnings).toBe(50000);
  });

  it('skips tiers the factory fit already has, refuses tiers the crane cannot carry', () => {
    const c = new CareerSystem();
    c.state.balance = 10_000_000;
    expect(c.buyCrane(GEN3)).toMatchObject({ ok: true, price: getModel(GEN3).price });
    expect(c.state.activeCraneId).toBe(GEN3);
    // The modern crane already has automatic anti-sway (level 2): the first purchase is level 3.
    expect(c.buyUpgrade(GEN3, 'antiSway')).toMatchObject({ ok: true, tier: 3 });
    expect(c.craneConfig().antiSwayLevel).toBe(3);
    c.setActiveCrane(GEN1);
    expect(c.buyUpgrade(GEN1, 'antiSway')).toMatchObject({ ok: true, tier: 1 });
    expect(c.buyUpgrade(GEN1, 'antiSway')).toMatchObject({ ok: true, tier: 2 });
    expect(c.checkUpgrade(GEN1, 'antiSway')).toMatchObject({ ok: false });
    expect(c.buyCrane(GEN3)).toMatchObject({ ok: false, reason: 'Already owned' });
  });

  it('every category has tiers to buy on the starting crane', () => {
    const c = new CareerSystem();
    c.state.balance = 10_000_000;
    for (const id of UPGRADE_CATEGORIES) {
      const n = getCategory(id).tiers.length;
      for (let i = 0; i < Math.min(n, id === 'antiSway' ? 2 : n); i++) expect(c.buyUpgrade(GEN1, id), `${id} ${i + 1}`).toMatchObject({ ok: true });
    }
  });

  it('counts the career statistics from the work records', () => {
    const c = new CareerSystem();
    c.observe(move());
    c.observe(move({ direction: 'EXPORT', landingError: 0.2 }));
    c.observe({ type: 'CALL_COMPLETE', report: report() });
    c.observe({ type: 'VIOLATION', violation: { id: 1, kind: 'IGNORED_STOP', time: 0, text: '', penalty: 0, warning: true, containerId: null } });
    expect(c.state.stats).toMatchObject({ containersMoved: 2, discharged: 1, loaded: 1, shipsUnloaded: 1, shipsLoaded: 1, turnarounds: 1, safetyViolations: 1, measuredMoves: 2, accurateMoves: 1 });
    expect(handlingAccuracy(c.state.stats)).toBe(0.5);
  });
});

describe('Test M5: persistent saves', () => {
  it('round-trips the career and the current shift', () => {
    const storage = new MemoryStorage();
    const saves = new SaveSystem(storage);
    expect(saves.load()).toBeNull();
    const c = new CareerSystem();
    c.state.balance = 1_000_000;
    c.buyCrane(GEN2);
    c.buyUpgrade(GEN2, 'cable');
    const shift = { scenarioId: 'feeder', seed: 7, craneId: GEN2, startHour: 19, weather: 'RAIN', moves: 3, net: 1800, vessel: 'X', complete: false, savedAt: 'now' };
    expect(saves.save(c.state, shift)).toBe(true);
    const back = new SaveSystem(storage).load()!;
    expect(back.career).toEqual(c.state);
    expect(back.shift).toEqual(shift);
    expect(new CareerSystem(back.career).craneConfig()).toEqual(c.craneConfig());
  });

  it('keeps an unreadable save aside instead of overwriting it', () => {
    const storage = new MemoryStorage();
    storage.setItem(SAVE_KEY, '{not json');
    const saves = new SaveSystem(storage);
    expect(saves.load()).toBeNull();
    expect(saves.lastError).toMatch(/backup/);
    expect(storage.getItem(`${SAVE_KEY}.unreadable`)).toBe('{not json');
  });

  it('never trusts stored values: unknown cranes, impossible tiers and bad numbers are cleaned up', () => {
    const f = parseSave(
      JSON.stringify({
        format: 'pcs-career',
        version: 1,
        career: { balance: 'lots', activeCraneId: 'gen9-imaginary', cranes: [{ craneId: 'gen9-imaginary' }, { craneId: GEN2, upgrades: { motors: 99, nitro: 3, cable: -2 } }], stats: { containersMoved: -5, turnarounds: 4, accurateMoves: 10, measuredMoves: 2 } },
      }),
    )!;
    expect(f.career.cranes.map((c) => c.craneId)).toEqual([GEN1, GEN2]);
    expect(f.career.cranes[1].upgrades).toEqual({ motors: getCategory('motors').tiers.length });
    expect(f.career.activeCraneId).toBe(GEN1);
    expect(f.career.balance).toBe(newCareer().balance);
    expect(f.career.stats).toMatchObject({ containersMoved: 0, turnarounds: 4, accurateMoves: 2 });
  });

  it('migrates a version 0 save and imports exported text', () => {
    const old = { balance: 4200, activeCraneId: GEN1, cranes: [{ craneId: GEN1, upgrades: { braking: 1 } }] };
    const f = parseSave(JSON.stringify(old))!;
    expect(f.career).toMatchObject({ version: 1, balance: 4200 });
    expect(f.shift).toBeNull();
    const a = new SaveSystem(new MemoryStorage());
    a.save(f.career);
    const b = new SaveSystem(new MemoryStorage());
    expect(b.importText(a.exportText()!)).toBe(true);
    expect(b.load()!.career).toEqual(f.career);
    expect(b.importText('hello')).toBe(false);
  });
});

describe('Test M6: a career shift at the berth', { timeout: 900000 }, () => {
  it('works a short call: pays every move, banks it, counts the call and saves as it goes', () => {
    const storage = new MemoryStorage();
    const saves = new SaveSystem(storage);
    const career = new CareerSystem();
    career.state.balance = 1_000_000;
    career.buyCrane(GEN3);
    const startBalance = career.balance;

    const crane = career.craneConfig();
    const vessel = getVesselClass('coastal-feeder');
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { seed: 21, importShare: 0.04, exports: 4, hatchWorkBays: 0 });
    const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS);
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
    ops.bindCrane(sim);
    const session = new CareerSession(career, ops, { scenarioId: 'short', seed: 21, craneId: GEN3, startHour: 8, weather: 'CLEAR' }, saves);
    const records: OperationsRecord[] = [];
    ops.onRecord((r) => records.push(r));

    const pilot = new PortCallPilot(ops, sim);
    expect(pilot.run()).toBe(true);
    session.dispose();

    const moves = records.filter((r): r is Extract<OperationsRecord, { type: 'MOVE' }> => r.type === 'MOVE');
    expect(moves).toHaveLength(pilot.log.moves);
    // Every move's landing was measured against its target (chassis cones or cell).
    for (const m of moves) {
      expect(m.landingError, m.containerId).not.toBeNull();
      expect(m.landingError!).toBeLessThan(0.36);
    }
    const t = session.ledger.totals;
    expect(t.moves).toBe(pilot.log.moves);
    expect(session.ledger.entries.filter((e) => e.kind === 'COMPLETION')).toHaveLength(1);
    expect(t.earned).toBeGreaterThan(pilot.log.moves * ECONOMY.move.base['20ft']);
    expect(career.balance).toBe(startBalance + t.net);
    expect(career.state.stats).toMatchObject({ containersMoved: pilot.log.moves, turnarounds: 1, shifts: 1, measuredMoves: pilot.log.moves });
    expect(career.state.stats.operatingSeconds).toBeGreaterThan(60);
    expect(career.state.stats.safetyViolations).toBe(ops.safety.count());

    const saved = saves.load()!;
    expect(saved.career.balance).toBe(career.balance);
    expect(saved.shift).toMatchObject({ scenarioId: 'short', moves: pilot.log.moves, complete: true, net: t.net });
    // Default preset cranes (sandbox and old tests) are unaffected by the career data.
    expect(getCranePreset(GEN3).lighting).toBeUndefined();
  });
});

describe('Test M7: a half-finished call is saved and resumed', { timeout: 900000 }, () => {
  const SHORT = { seed: 21, importShare: 0.04, exports: 4, hatchWorkBays: 0 } as const;
  const setupFor = (career: CareerSystem, storage: MemoryStorage, resume: ReturnType<SaveSystem['load']> extends infer F ? (F extends { shift: infer S } ? S : null) : null = null) => {
    const saves = new SaveSystem(storage);
    const crane = career.craneConfig();
    const vessel = getVesselClass('coastal-feeder');
    const maxGrossMass = resume?.maxGrossMass ?? Math.min(30000, crane.hoist.ratedCapacity);
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { ...SHORT, maxGrossMass });
    const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS, resume?.progress ?? null);
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
    ops.bindCrane(sim);
    const session = new CareerSession(career, ops, { scenarioId: 'short', seed: SHORT.seed, craneId: GEN3, startHour: 8, weather: 'CLEAR', maxGrossMass }, saves, null, resume ?? null);
    return { saves, ops, sim, session };
  };

  it('picks the same ship up where it was left, pays nothing twice and finishes the call', () => {
    const storage = new MemoryStorage();
    const career = new CareerSystem();
    career.state.balance = 1_000_000;
    career.buyCrane(GEN3);

    // First sitting: discharge everything and load one export, then quit.
    const first = setupFor(career, storage);
    const pilot = new PortCallPilot(first.ops, first.sim);
    const start = first.sim.state.time;
    while (!(first.ops.phase === 'LOAD' && pilot.log.loaded.length >= 1) && first.sim.state.time - start < 4 * 3600) {
      expect(pilot.log.stalls).toEqual([]);
      if (!pilot.step()) pilot.op.wait(1);
    }
    expect(pilot.log.loaded.length).toBeGreaterThanOrEqual(1);
    first.session.dispose();
    const before = first.ops.manifest.summary();
    const paidBefore = first.session.ledger.totals.net;
    const balanceBefore = career.balance;
    const shiftsBefore = career.state.stats.shifts;

    // The save holds the call's progress.
    const shift = first.saves.load()!.shift!;
    expect(shift.complete).toBe(false);
    expect(shift.progress!.discharged.map((d) => d.id).sort()).toEqual([...pilot.log.discharged].sort());
    expect(shift.progress!.loaded.map((l) => l.id)).toEqual(expect.arrayContaining(pilot.log.loaded));
    // ...and survives a round trip through text.
    const reread = parseSave(JSON.stringify(first.saves.load()))!.shift!;
    expect(reread.progress).toEqual(shift.progress);

    // Second sitting: the same ship with the same cargo left to work.
    const second = setupFor(career, storage, reread);
    expect(second.ops.resumeRejected).toBeNull();
    expect(second.ops.resumed).toBe(true);
    expect(second.ops.phase).toBe('LOAD');
    // An export still being lashed when the operator quit comes back secured.
    const loadedNow = pilot.log.loaded.length;
    expect(second.ops.manifest.summary()).toMatchObject({ discharged: before.discharged, loaded: loadedNow, toLoad: before.toLoad + before.loaded - loadedNow, toDischarge: 0 });
    for (const id of pilot.log.discharged) expect(second.ops.world.get(id)).toBeUndefined();
    for (const id of pilot.log.loaded) {
      const e = second.ops.manifest.get(id)!;
      expect(e.lifecycle.state).toBe('FULLY_SECURED');
      expect(e.slot).toEqual(e.assignedSlot);
      expect(second.ops.lashing.isSecured(id)).toBe(true);
      const c = second.ops.world.get(id)!;
      const want = second.ops.stowage.centreOf(e.slot!, e.container.type);
      expect(c.position.y).toBeCloseTo(want.y, 3);
    }
    // Same shift: no new shift on the record, the pay slip carries on.
    expect(career.state.stats.shifts).toBe(shiftsBefore);
    expect(second.session.ledger.totals.net).toBe(paidBefore);
    expect(second.session.ledger.totals.moves).toBe(pilot.log.moves);

    const pilot2 = new PortCallPilot(second.ops, second.sim);
    expect(pilot2.run()).toBe(true);
    second.session.dispose();
    const report = second.ops.report!;
    expect(report.ok, JSON.stringify(report.checks.filter((c) => !c.ok))).toBe(true);
    expect(report.stats.discharged + report.stats.loaded).toBe(pilot.log.moves + pilot2.log.moves);
    // Every move paid exactly once across both sittings.
    expect(second.session.ledger.totals.moves).toBe(pilot.log.moves + pilot2.log.moves);
    expect(career.balance).toBe(balanceBefore + second.session.ledger.totals.net - paidBefore);
    expect(career.state.stats.turnarounds).toBe(1);
    expect(second.saves.load()!.shift!.complete).toBe(true);
  });

  it('resumes in the middle of hold work: covers start closed and the crew reopens them', () => {
    const FEEDER = { seed: 7, importShare: 0.12, exports: 10, hatchWorkBays: 1 };
    const vessel = getVesselClass('coastal-feeder');
    const build = (progress: ShipOperations['progress'] extends () => infer P ? P | null : null) => {
      const crane = getCranePreset(GEN3);
      const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { ...FEEDER, maxGrossMass: 30000 });
      const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS, progress);
      const [g0, g1] = ops.gantryRange();
      crane.gantry.travelMin = g0;
      crane.gantry.travelMax = g1;
      const sim = new CraneSimulation({ crane, world: ops.world, initialTrolleyPosition: 5, initialGantryPosition: 0, initialCableLength: 24 });
      ops.bindCrane(sim);
      return { ops, sim };
    };
    const first = build(null);
    const pilot = new PortCallPilot(first.ops, first.sim);
    const holdDone = () => pilot.log.discharged.some((id) => first.ops.manifest.get(id)!.arrivalSlot!.zone === 'HOLD');
    const t0 = first.sim.state.time;
    while (!holdDone() && first.sim.state.time - t0 < 6 * 3600) {
      expect(pilot.log.stalls).toEqual([]);
      if (!pilot.step()) pilot.op.wait(1);
    }
    expect(holdDone()).toBe(true);
    const progress = JSON.parse(JSON.stringify(first.ops.progress()));

    const second = build(progress);
    expect(second.ops.resumeRejected).toBeNull();
    const bays = [...Array(vessel.bays).keys()];
    expect(bays.every((b) => second.ops.hatches.condition(b) === 'CLOSED_CLEATED')).toBe(true);
    const pilot2 = new PortCallPilot(second.ops, second.sim);
    expect(pilot2.run(), JSON.stringify(pilot2.log.stalls)).toBe(true);
    expect(second.ops.report!.ok, JSON.stringify(second.ops.report!.checks.filter((c) => !c.ok))).toBe(true);
    expect(new Set([...pilot.log.discharged, ...pilot2.log.discharged]).size).toBe(pilot.log.discharged.length + pilot2.log.discharged.length);
    expect(second.ops.report!.stats.discharged + second.ops.report!.stats.loaded).toBe(second.ops.manifest.all().filter((e) => (e.direction === 'IMPORT' || e.direction === 'EXPORT') && !second.ops.skipped.has(e.container.containerId)).length);
  });

  it('starts the call from the beginning when a checkpoint does not fit the ship', () => {
    const vessel = getVesselClass('coastal-feeder');
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), SHORT);
    const bogus = { time: 10, timeline: { startedAt: 0, dischargeDoneAt: null, loadDoneAt: null }, counters: { crewOrders: 0, hatchCycles: 0, collisions: 0 }, discharged: [{ id: 'ZZZU 000000-0', at: 5, quay: null }], loaded: [], damage: [], violations: [] };
    const ops = new ShipOperations(plan, getCranePreset(GEN3), FAST_CREW, FAST_TRUCKS, bogus);
    expect(ops.resumed).toBe(false);
    expect(ops.resumeRejected).toMatch(/ZZZU/);
    expect(ops.manifest.summary().discharged).toBe(0);

    // Discharging a box from under another one is not a valid checkpoint either.
    const bottom = ops.manifest.all().find((e) => e.direction === 'IMPORT' && ops.deps.dischargeBlockers(e.container.containerId).some((b) => b.kind === 'CONTAINER'));
    if (bottom) {
      const again = new ShipOperations(plan, getCranePreset(GEN3), FAST_CREW, FAST_TRUCKS, { ...bogus, discharged: [{ id: bottom.container.containerId, at: 5, quay: null }] });
      expect(again.resumed).toBe(false);
    }
  });
});
