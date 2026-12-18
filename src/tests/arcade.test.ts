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

  it('parks trucks while the crane works nearby and sends them after it when it moves bays', () => {
    const g = newGame();
    const t = g.trucks[0];
    const z0 = t.z;
    run(g, 0.6, () => ({ ...NEUTRAL_INPUT, trolleyHorizontal: 1 }), () => false);
    run(g, 0.5, () => NEUTRAL_INPUT, () => false);
    expect(Math.abs(t.z - z0)).toBeLessThan(0.01);
    run(g, 4, () => toward(g, g.trolley, z0 + 30, g.bodyBottom), () => false);
    run(g, 4, () => NEUTRAL_INPUT, () => false);
    expect(Math.abs(t.z - (g.gantry + t.offset))).toBeLessThan(0.5);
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
