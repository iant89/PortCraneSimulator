import { describe, expect, it } from 'vitest';
import { FixedStepLoop } from '../engine/simulation/FixedStepLoop';
import { FIXED_DELTA_TIME, MAX_STEPS_PER_FRAME, PHYSICS_FREQUENCY } from '../engine/simulation/constants';

describe('FixedStepLoop (spec §16)', () => {
  it('runs physics at a fixed 120 Hz', () => {
    expect(PHYSICS_FREQUENCY).toBe(120);
    expect(FIXED_DELTA_TIME).toBeCloseTo(1 / 120, 15);
  });

  it.each([
    [30, 4],
    [60, 2],
    [120, 1],
  ])('takes exactly %i FPS frames as %i fixed steps each', (fps, stepsPerFrame) => {
    const dts: number[] = [];
    const loop = new FixedStepLoop((dt) => dts.push(dt));
    for (let i = 0; i < 300; i++) {
      expect(loop.advance(1 / fps).steps).toBe(stepsPerFrame);
    }
    expect(new Set(dts)).toEqual(new Set([FIXED_DELTA_TIME]));
  });

  it('accumulates fractional frames and exposes an interpolation alpha', () => {
    const loop = new FixedStepLoop(() => {});
    let total = 0;
    for (let i = 0; i < 90; i++) {
      const r = loop.advance(1 / 90);
      total += r.steps;
      expect(r.alpha).toBeGreaterThanOrEqual(0);
      expect(r.alpha).toBeLessThan(1);
    }
    expect(total).toBeGreaterThanOrEqual(119);
    expect(total).toBeLessThanOrEqual(120);
  });

  it('clamps large frame deltas and bounds steps per frame', () => {
    let steps = 0;
    const loop = new FixedStepLoop(() => steps++);
    const r = loop.advance(10);
    expect(r.clamped).toBe(true);
    expect(r.steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
    expect(loop.accumulatedTime).toBeLessThan(FIXED_DELTA_TIME);
    // The next normal frame does not try to catch up on the stall.
    expect(loop.advance(1 / 60).steps).toBeLessThanOrEqual(3);
  });

  it('discards backlog instead of letting the accumulator grow without bound', () => {
    const loop = new FixedStepLoop(() => {}, { maxStepsPerFrame: 2 });
    for (let i = 0; i < 100; i++) loop.advance(0.1);
    expect(loop.accumulatedTime).toBeLessThan(FIXED_DELTA_TIME);
    expect(loop.droppedTime).toBeGreaterThan(0);
  });

  it('does not advance while paused and resumes without catch-up', () => {
    let steps = 0;
    const loop = new FixedStepLoop(() => steps++);
    loop.pause();
    for (let i = 0; i < 100; i++) loop.advance(1 / 60);
    expect(steps).toBe(0);
    loop.resume();
    loop.advance(1 / 60);
    expect(steps).toBe(2);
  });

  it('ignores zero, negative and non-finite deltas', () => {
    let steps = 0;
    const loop = new FixedStepLoop(() => steps++);
    loop.advance(0);
    loop.advance(-1);
    loop.advance(Number.NaN);
    expect(steps).toBe(0);
  });
});
