import { describe, expect, it } from 'vitest';
import { ArcadeGame, type ArcadeEvent } from '../gameplay/arcade/ArcadeGame';
import { ArcadeScoring } from '../gameplay/arcade/ArcadeScoring';
import { arcadeConfig } from '../gameplay/arcade/arcadeConfig';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { NEUTRAL_INPUT, type CraneInput } from '../gameplay/input/CraneInput';
import { clamp } from '../engine/math/scalar';

/** Test O: Arcade Rush — kinematic crane, auto grab and drop, multiplier ladder. */

const DT = 1 / 60;

const toward = (g: ArcadeGame, x: number, z: number, bottom: number): CraneInput => ({
  ...NEUTRAL_INPUT,
  trolleyVertical: clamp((x - g.trolley) * 0.6, -1, 1),
  trolleyHorizontal: clamp((z - g.gantry) * 0.6, -1, 1),
  hoist: clamp((bottom - g.bodyBottom) * 0.5, -1, 1),
});

/** Run until a predicate holds, collecting events. */
const run = (g: ArcadeGame, seconds: number, input: () => CraneInput, until: (e: ArcadeEvent[]) => boolean, log: ArcadeEvent[] = []): ArcadeEvent[] => {
  for (let t = 0; t < seconds; t += DT) {
    g.step(DT, input());
    const ev = g.drainEvents();
    log.push(...ev);
    if (until(log)) return log;
  }
  return log;
};

const newGame = (seed = 3) => new ArcadeGame({ crane: getCraneGeneration(4), seed });

describe('Arcade Rush', () => {
  it('starts right above a free box with trucks waiting', () => {
    const g = newGame();
    expect(g.free.size).toBeGreaterThan(40);
    expect(g.aim.lined).toBe(true);
    expect(g.trucks.filter((t) => t.state === 'WAITING')).toHaveLength(2);
    expect(g.scoring.running).toBe(false);
  });

  it('grabs by just lowering, delivers by getting close to a truck, and climbs the ladder', () => {
    const g = newGame();
    const log = run(g, 3, () => ({ ...NEUTRAL_INPUT, hoist: -1 }), (e) => e.some((x) => x.type === 'GRAB'));
    expect(log.some((e) => e.type === 'GRAB')).toBe(true);
    expect(g.attachedId).not.toBeNull();
    expect(g.scoring.running).toBe(true);

    // Lift clear, then go to the nearest truck and come down roughly over it.
    run(g, 2, () => toward(g, g.trolley, g.gantry, 25), () => g.bodyBottom > 22);
    const truck = g.trucks.find((t) => t.state === 'WAITING')!;
    run(g, 8, () => toward(g, truck.x + 0.9, truck.z - 1.5, Math.abs(g.trolley - truck.x) < 1.5 ? 0 : 25), (e) => e.some((x) => x.type === 'DROP'), log);
    const drop = log.find((e) => e.type === 'DROP');
    expect(drop).toBeDefined();
    if (drop?.type !== 'DROP') return;
    expect(drop.score.points).toBeGreaterThan(0);
    expect(drop.score.perfect).toBe(false);
    expect(g.attachedId).toBeNull();
    expect(g.scoring.multiplier).toBeGreaterThanOrEqual(2);
    expect(drop.score.cycle).toBeLessThan(8);
    expect(g.scoring.timeLeft).toBeGreaterThan(55);
    // The loaded truck leaves; a fresh one is on its way.
    expect(g.trucks.find((t) => t.id === drop.truckId)?.state).toMatch(/LOADED|LEAVING/);
    expect(g.trucks.filter((t) => t.state === 'ARRIVING' || t.state === 'WAITING').length).toBe(2);
  });

  it('works one row at a time: only that row grabs, clearing it pays a bonus and moves the trucks on', () => {
    const g = newGame();
    const row = g.activeBay;
    expect(g.grabbable.size).toBeGreaterThan(0);
    for (const id of g.grabbable) expect(g.bayOf(g.world.get(id)!.position.z)).toBe(row);
    // A free box in another row does not grab, however close the spreader gets.
    const other = [...g.free].find((id) => !g.grabbable.has(id))!;
    const o = g.world.get(other)!;
    g.trolley = o.position.x;
    g.gantry = o.position.z;
    g.spreaderBottom = o.position.y + o.instance.type.dimensions.height / 2 + 0.3;
    g.step(DT, NEUTRAL_INPUT);
    expect(g.attachedId).toBeNull();

    // Work the row: teleport over each box and onto a truck.
    const log: ArcadeEvent[] = [];
    for (let i = 0; i < 80 && !log.some((e) => e.type === 'ROW_CLEARED'); i++) {
      const id = [...g.grabbable][0];
      const c = g.world.get(id)!;
      g.trolley = c.position.x;
      g.gantry = c.position.z;
      g.spreaderBottom = c.position.y + c.instance.type.dimensions.height / 2 + 0.3;
      g.step(DT, NEUTRAL_INPUT);
      expect(g.attachedId).toBe(id);
      let t = g.trucks.find((x) => x.state === 'WAITING');
      for (let k = 0; k < 600 && !t; k++) {
        g.step(DT, NEUTRAL_INPUT);
        t = g.trucks.find((x) => x.state === 'WAITING');
      }
      g.trolley = t!.x;
      g.gantry = t!.z;
      g.spreaderBottom = 1.45 + c.instance.type.dimensions.height + 0.4;
      g.step(DT, NEUTRAL_INPUT);
      expect(g.attachedId).toBeNull();
      log.push(...g.drainEvents());
    }
    const cleared = log.find((e) => e.type === 'ROW_CLEARED');
    expect(cleared).toBeDefined();
    if (cleared?.type !== 'ROW_CLEARED') return;
    expect(cleared.bonus).toBeGreaterThan(0);
    expect(g.rowRemaining(row)).toBe(0);
    expect(g.activeBay).not.toBe(row);
    expect(g.rowsCleared).toBe(1);
    // Waiting trucks drive up to the new row.
    for (let k = 0; k < 600; k++) g.step(DT, NEUTRAL_INPUT);
    for (const t of g.trucks.filter((x) => x.state === 'WAITING')) expect(Math.abs(t.z - (g.bayZ(g.activeBay) + t.offset))).toBeLessThan(0.5);
  });

  it('never swings: the spreader hangs plumb under the trolley through hard starts and stops', () => {
    const g = newGame();
    for (let t = 0; t < 2; t += DT) {
      const input = t < 1 ? { ...NEUTRAL_INPUT, trolleyVertical: -1, trolleyHorizontal: 1 } : NEUTRAL_INPUT;
      g.step(DT, input);
      const r = g.renderState();
      expect(r.spreaderPosition.x).toBeCloseTo(r.trolleyPosition, 6);
      expect(r.spreaderPosition.z).toBeCloseTo(r.gantryPosition, 6);
      expect(r.spreaderRotation.w).toBe(1);
    }
  });

  it('never lets the spreader sink into the cargo, and blocks a box swung into a stack', () => {
    const g = newGame(5);
    run(g, 2, () => ({ ...NEUTRAL_INPUT, hoist: -1, trolleyHorizontal: 0 }), (e) => e.some((x) => x.type === 'GRAB'));
    // Carry it low across the ship: the stacks stop it, nothing passes through.
    for (let t = 0; t < 3; t += DT) {
      g.step(DT, { ...NEUTRAL_INPUT, hoist: -1, trolleyVertical: 1 });
      const c = g.world.get(g.attachedId!)!;
      const foot = { x: g.trolley, z: g.gantry, yaw: 0, hx: c.instance.type.dimensions.width / 2 - 0.05, hz: c.instance.type.dimensions.length / 2 - 0.05 };
      expect(g.world.sideContact(foot, g.bodyBottom + 0.01, g.bodyBottom + 2, g.attachedId)).toBeNull();
    }
  });

  it('times out, and the multiplier decays when the heat runs dry', () => {
    const cfg = arcadeConfig({ round: { startTime: 20 } });
    const s = new ArcadeScoring(cfg);
    s.start();
    s.delivered({ perfect: true, hot: false });
    expect(s.level).toBe(2); // first delivery inside 5 s: blazing, two rungs
    expect(s.multiplier).toBe(3);
    expect(s.perfects).toBe(1);
    // Wait out the window: drop a rung, then recover half a bar.
    for (let t = 0; t < s.window + 0.1; t += 0.05) s.step(0.05);
    expect(s.level).toBe(1);
    expect(s.drainEvents().some((e) => e.type === 'LEVEL_DOWN')).toBe(true);
    for (let t = 0; t < 40 && !s.over; t += 0.05) s.step(0.05);
    expect(s.over).toBe(true);
    expect(s.drainEvents().some((e) => e.type === 'TIME_UP')).toBe(true);
  });

  it('pays more for fast, hot and perfect deliveries', () => {
    const cfg = arcadeConfig();
    const slow = new ArcadeScoring(cfg);
    slow.start();
    for (let t = 0; t < 13; t += 0.1) slow.step(0.1);
    const a = slow.delivered({ perfect: false, hot: false });
    const fast = new ArcadeScoring(cfg);
    fast.start();
    for (let t = 0; t < 3; t += 0.1) fast.step(0.1);
    const b = fast.delivered({ perfect: true, hot: true });
    expect(a.speedBonus).toBe(0);
    expect(b.points).toBeGreaterThan(a.points * 4);
    expect(b.timeBonus).toBe(cfg.round.timePerBox + cfg.round.timePerfect + cfg.round.timeHot);
  });
});
