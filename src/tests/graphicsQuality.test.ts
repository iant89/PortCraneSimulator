import { describe, expect, it } from 'vitest';
import { DEFAULT_GRAPHICS, PRESET_VALUES, effectiveGraphics } from '../engine/rendering/graphicsQuality';

describe('graphics quality (spec §32.5)', () => {
  it('auto resolves to a concrete preset', () => {
    expect(['low', 'medium', 'high']).toContain(effectiveGraphics(DEFAULT_GRAPHICS).resolved);
  });
  it('named presets map to their values', () => {
    const e = effectiveGraphics({ preset: 'low', ...PRESET_VALUES.low });
    expect(e.shadows).toBe(false);
    expect(e.pixelRatioCap).toBe(1);
  });
  it('custom keeps individual toggles', () => {
    const e = effectiveGraphics({ preset: 'custom', renderScale: 0.6, shadows: false, antialias: true });
    expect(e.renderScale).toBe(0.6);
    expect(e.shadows).toBe(false);
  });
});
