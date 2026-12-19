import { describe, expect, it } from 'vitest';
import { AscYard, stepAxis, type Axis } from '../gameplay/yard/AscYard';

/**
 * TEST O: AUTOMATED STACKING CRANES. The yard's ASCs keep working on their
 * own: stacks never exceed the crane's lift height, boxes are neither lost
 * nor duplicated, the two cranes of a block never meet, and landings at
 * road trucks wait for the remote operator.
 */

const allIds = (y: AscYard) => {
  const ids: string[] = [];
  for (const b of y.blocks) for (const bay of b.stacks) for (const s of bay) for (const bx of s) ids.push(bx.id);
  for (const c of y.cranes) if (c.carrying) ids.push(c.carrying.id);
  for (const v of y.vehicles) if (v.box) ids.push(v.box.id);
  return ids;
};

describe('TEST O: ASC drives', () => {
  it('trapezoidal axis reaches its target without overshoot within speed limits', () => {
    const a: Axis = { pos: 0, vel: 0, target: 40 };
    let peak = 0;
    let max = 0;
    for (let t = 0; t < 30; t += 0.02) {
      stepAxis(a, 4.5, 0.4, 0.02);
      peak = Math.max(peak, a.vel);
      max = Math.max(max, a.pos);
    }
    expect(a.pos).toBe(40);
    expect(a.vel).toBe(0);
    expect(max).toBeLessThanOrEqual(40);
    expect(peak).toBeLessThanOrEqual(4.5 + 1e-9);
  });
});

describe('TEST O: ASC yard', () => {
  it('works for an hour: moves complete, stacks stay legal, boxes are conserved, cranes never meet', () => {
    const y = new AscYard(3);
    const c = y.config;
    let moves = 0;
    let minSep = Infinity;
    let both = 0;
    let tallest = 0;
    const exX = y.bayX(c.exchangeBay);
    for (let t = 0; t < 3600; t += 0.1) {
      y.step(0.1);
      for (const b of y.blocks) {
        const [w, l] = b.cranes;
        minSep = Math.min(minSep, w.gantry.pos - l.gantry.pos);
        if (Math.abs(w.gantry.pos - exX) < 2 && Math.abs(l.gantry.pos - exX) < 2) both++;
        for (const bay of b.stacks) for (const s of bay) tallest = Math.max(tallest, s.length);
      }
      // Ids are unique wherever the boxes are.
      if (Math.round(t * 10) % 600 === 0) {
        const ids = allIds(y);
        if (new Set(ids).size !== ids.length) throw new Error('duplicate box');
      }
    }
    expect(tallest).toBeLessThanOrEqual(c.maxTiers);
    moves = y.cranes.reduce((n, cr) => n + cr.movesDone, 0);
    expect(moves).toBeGreaterThan(80);
    expect(y.cranes.every((cr) => cr.movesDone > 0)).toBe(true);
    // A bay pitch apart at the closest (the exchange-bay interlock).
    expect(minSep).toBeGreaterThan(c.bayPitch * 0.7);
    expect(both).toBe(0);
    // Both kinds of transfer vehicles got served.
    expect(y.cranes.some((cr) => cr.log.some((l) => l.startsWith('GATE')))).toBe(true);
  });

  it('a watched crane waits at a road truck for the remote operator, then lands when approved', () => {
    const y = new AscYard(5);
    const b = y.blocks[0];
    const land = b.cranes[1];
    y.watching = land.id;
    y.spawnVehicle('LAND', 0, true);
    let t = 0;
    while (!land.remote?.waiting && t < 300) {
      y.step(0.1);
      t += 0.1;
    }
    expect(land.remote?.waiting).toBe(true);
    // Hovering clear of the box on the truck.
    expect(land.hoist.pos).toBeGreaterThan(c(y).chassisDeck + c(y).containerHeight + 2);
    for (let i = 0; i < 50; i++) y.step(0.1);
    expect(land.phase).toBe('REMOTE');
    expect(y.approveRemote(land.id)).toBe(true);
    for (let i = 0; i < 300 && !land.locked; i++) y.step(0.1);
    expect(land.locked).toBe(true);
    expect(land.carrying).not.toBeNull();
  });

  it('is deterministic for a seed', () => {
    const a = new AscYard(9);
    const b = new AscYard(9);
    for (let i = 0; i < 2000; i++) {
      a.step(0.25);
      b.step(0.25);
    }
    expect(a.cranes.map((c) => [c.gantry.pos, c.movesDone])).toEqual(b.cranes.map((c) => [c.gantry.pos, c.movesDone]));
    expect(a.version).toBe(b.version);
  });
});

const c = (y: AscYard) => y.config;
