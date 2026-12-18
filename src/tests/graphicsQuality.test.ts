import { describe, expect, it } from 'vitest';
import { DEFAULT_GRAPHICS, PRESET_VALUES, SHADOW_MAP_SIZE, effectiveGraphics, sanitizeGraphics } from '../engine/rendering/graphicsQuality';

describe('graphics quality (spec §32.5)', () => {
  it('auto resolves to a concrete preset', () => {
    expect(['low', 'medium', 'high']).toContain(effectiveGraphics(DEFAULT_GRAPHICS).resolved);
  });
  it('named presets map to their values', () => {
    const e = effectiveGraphics({ ...DEFAULT_GRAPHICS, preset: 'low', ...PRESET_VALUES.low });
    expect(e.shadows).toBe(false);
    expect(e.bloom).toBe(false);
    expect(e.pixelRatioCap).toBe(1);
  });
  it('a named preset ignores stale individual values', () => {
    const e = effectiveGraphics({ ...DEFAULT_GRAPHICS, preset: 'ultra', bloom: false, shadowQuality: 'low' });
    expect(e.bloom).toBe(true);
    expect(e.shadowMapSize).toBe(SHADOW_MAP_SIZE.high);
  });
  it('custom keeps individual toggles', () => {
    const e = effectiveGraphics({ ...DEFAULT_GRAPHICS, preset: 'custom', renderScale: 0.6, shadows: false, antialias: true, bloom: false });
    expect(e.renderScale).toBe(0.6);
    expect(e.shadows).toBe(false);
    expect(e.bloom).toBe(false);
  });
  it('older saved settings are completed and out-of-range values clamped', () => {
    const s = sanitizeGraphics({ preset: 'custom', renderScale: 3, shadows: false, antialias: true, frameCap: 45 });
    expect(s.renderScale).toBe(1);
    expect(s.shadows).toBe(false);
    expect(s.frameCap).toBe(DEFAULT_GRAPHICS.frameCap);
    expect(s.adaptiveResolution).toBe(true);
    expect(typeof s.bloom).toBe('boolean');
    expect(sanitizeGraphics('nonsense').preset).toBe('auto');
  });
});
