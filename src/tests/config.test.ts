import { describe, expect, it } from 'vitest';
import { CRANE_PRESETS, getCraneGeneration } from '../gameplay/crane/cranePresets';
import { validateCraneConfig } from '../gameplay/crane/CraneConfig';
import { ANTI_SWAY_LEVELS } from '../gameplay/antisway/AntiSwaySystem';

describe('crane configuration (spec §19.3, §32.2, §32.4)', () => {
  it('defines five valid generations', () => {
    expect(CRANE_PRESETS.map((c) => c.generation)).toEqual([1, 2, 3, 4, 5]);
    for (const c of CRANE_PRESETS) expect(validateCraneConfig(c)).toEqual([]);
  });

  it('uses the §19.3 balancing targets for the old, intermediate and modern cranes', () => {
    const old = getCraneGeneration(1);
    expect([old.trolley.maxSpeed, old.trolley.maxAcceleration, old.trolley.maxBraking, old.hoist.maxRaiseSpeedEmpty]).toEqual([1.5, 0.2, 0.3, 0.35]);
    const mid = getCraneGeneration(2);
    expect([mid.trolley.maxSpeed, mid.trolley.maxAcceleration, mid.trolley.maxBraking, mid.hoist.maxRaiseSpeedEmpty]).toEqual([2.5, 0.45, 0.65, 0.65]);
    const modern = getCraneGeneration(3);
    expect([modern.trolley.maxSpeed, modern.trolley.maxAcceleration, modern.trolley.maxBraking, modern.hoist.maxRaiseSpeedEmpty]).toEqual([4, 0.8, 1, 1]);
  });

  it('maps generations to anti-sway levels 0-4', () => {
    expect(CRANE_PRESETS.map((c) => c.antiSwayLevel)).toEqual([0, 1, 2, 3, 4]);
    expect(ANTI_SWAY_LEVELS.map((l) => l.level)).toEqual([0, 1, 2, 3, 4]);
  });

  it('reports invalid parameters', () => {
    const bad = getCraneGeneration(1);
    bad.trolley.maxSpeed = -1;
    bad.hoist.maxCableLength = 100;
    const errors = validateCraneConfig(bad);
    expect(errors.some((e) => e.includes('trolley.maxSpeed'))).toBe(true);
    expect(errors.some((e) => e.includes('maxCableLength'))).toBe(true);
  });

  it('hands out independent copies so live edits never mutate presets', () => {
    const a = getCraneGeneration(1);
    a.trolley.maxSpeed = 99;
    expect(getCraneGeneration(1).trolley.maxSpeed).toBe(1.5);
  });
});
