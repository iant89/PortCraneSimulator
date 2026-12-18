import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { DynamicResolution } from '../engine/rendering/DynamicResolution';
import { mergeStaticChildren } from '../engine/rendering/staticBatching';
import { sanitizeAudio, sliderGain, DEFAULT_AUDIO } from '../engine/audio/audioSettings';
import { LAMP_COLORS, sanitizeAccessibility, TEXT_SCALE_MAX } from '../engine/accessibility/accessibility';
import { sanitizeControls } from '../gameplay/input/controlSettings';
import { LiveSetting } from '../engine/settings/LiveSetting';
import { parseSettings } from '../ui/menu/settingsStore';
import { VirtualJoystickSource } from '../gameplay/input/InputSystem';

/**
 * TEST N: POLISH AND OPTIMIZATION (Stage 9). Adaptive resolution holds a
 * frame rate without oscillating, static batching cuts draw calls without
 * moving anything, settings survive old saves, and accessibility options
 * never reach the simulation.
 */

const run = (d: DynamicResolution, frameMs: number, seconds: number) => {
  let changes = 0;
  for (let t = 0; t < seconds * 1000; t += frameMs) if (d.frame(frameMs)) changes++;
  return changes;
};

describe('TEST N: adaptive resolution', () => {
  it('steps down when frames are slow and stops at the floor', () => {
    const d = new DynamicResolution({ targetFps: 50, minScale: 0.6 });
    run(d, 33, 30); // 30 fps against a 50 fps target
    expect(d.scale).toBeCloseTo(0.6, 5);
  });

  it('stays put inside the comfort band (no hunting)', () => {
    const d = new DynamicResolution({ targetFps: 50 });
    const changes = run(d, 20.5, 30); // ~49 fps
    expect(changes).toBe(0);
    expect(d.scale).toBe(1);
  });

  it('recovers resolution slowly once there is headroom', () => {
    const d = new DynamicResolution({ targetFps: 50, minScale: 0.6 });
    run(d, 33, 20);
    expect(d.scale).toBeLessThan(1);
    run(d, 8, 3);
    const mid = d.scale;
    expect(mid).toBeLessThan(1);
    run(d, 8, 60);
    expect(d.scale).toBe(1);
  });

  it('ignores stalls and tab switches', () => {
    const d = new DynamicResolution();
    for (let i = 0; i < 50; i++) d.frame(1500);
    expect(d.scale).toBe(1);
  });
});

describe('TEST N: static batching', () => {
  it('merges meshes sharing a material into one draw, keeping their world positions', () => {
    const root = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial();
    const paint = new THREE.MeshStandardMaterial();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (let i = 0; i < 20; i++) {
      const m = new THREE.Mesh(geo, steel);
      m.position.set(i * 3, 0, 0);
      m.castShadow = true;
      root.add(m);
    }
    const lone = new THREE.Mesh(geo, paint);
    root.add(lone);
    const moving = new THREE.Group();
    moving.add(new THREE.Mesh(geo, steel));
    root.add(moving);
    const flagged = new THREE.Mesh(geo, steel);
    flagged.userData.dynamic = true;
    root.add(flagged);

    const r = mergeStaticChildren(root);
    expect(r.before).toBe(21);
    expect(r.after).toBe(2);
    const merged = root.children.find((c) => c instanceof THREE.Mesh && c.material === steel && c !== flagged) as THREE.Mesh;
    expect(merged.castShadow).toBe(true);
    merged.geometry.computeBoundingBox();
    expect(merged.geometry.boundingBox!.min.x).toBeCloseTo(-0.5);
    expect(merged.geometry.boundingBox!.max.x).toBeCloseTo(57.5);
    // Groups (which may animate) and flagged meshes are untouched.
    expect(root.children).toContain(moving);
    expect(root.children).toContain(flagged);
    expect(root.children).toContain(lone);
  });
});

describe('TEST N: settings', () => {
  it('audio sliders taper and older saves migrate', () => {
    expect(sliderGain(0)).toBe(0);
    expect(sliderGain(1)).toBe(1);
    expect(sliderGain(0.5)).toBeCloseTo(0.125);
    const a = sanitizeAudio({ master: 0.5, music: 0.2, effects: 0.9 });
    expect(a).toEqual({ master: 0.5, machinery: 0.9, alerts: 0.9, ambience: 0.2, muteInBackground: DEFAULT_AUDIO.muteInBackground });
    expect(sanitizeAudio({ master: 7 }).master).toBe(1);
  });

  it('parses a v1 settings blob without losing bindings or touch hints', () => {
    const v1 = JSON.stringify({
      graphics: { preset: 'medium', renderScale: 0.85, shadows: true, antialias: false },
      audio: { master: 0.4, music: 0.6, effects: 0.8 },
      bindings: { hoistRaise: ['KeyQ'] },
      touchHints: false,
    });
    const s = parseSettings(v1);
    expect(s.graphics.preset).toBe('medium');
    expect(s.audio.master).toBe(0.4);
    expect(s.bindings.hoistRaise).toEqual(['KeyQ']);
    expect(s.bindings.hoistLower.length).toBeGreaterThan(0);
    expect(s.controls.touchHints).toBe(false);
    expect(s.accessibility.textScale).toBe(1);
    expect(parseSettings('{broken').controls.stickSize).toBe(1);
  });

  it('accessibility and control values are clamped', () => {
    expect(sanitizeAccessibility({ textScale: 9 }).textScale).toBe(TEXT_SCALE_MAX);
    expect(sanitizeControls({ touchDeadZone: -1, stickSize: 3 })).toMatchObject({ touchDeadZone: 0.02, stickSize: 1.4 });
  });

  it('colour-blind-safe lamps are all distinct and differ from the standard set', () => {
    const safe = Object.values(LAMP_COLORS.safe);
    expect(new Set(safe).size).toBe(safe.length);
    expect(LAMP_COLORS.safe.locked).not.toBe(LAMP_COLORS.standard.locked);
    expect(LAMP_COLORS.safe.unlocked).not.toBe(LAMP_COLORS.standard.unlocked);
  });

  it('live settings notify subscribers and stop after unsubscribe', () => {
    const live = new LiveSetting(1);
    const seen: number[] = [];
    const off = live.subscribe((v) => seen.push(v));
    live.set(2);
    off();
    live.set(3);
    expect(seen).toEqual([1, 2]);
  });

  it('a larger touch dead zone filters small stick movements', () => {
    const j = new VirtualJoystickSource();
    j.trolleyY = 0.1;
    expect(j.read().trolleyVertical).not.toBe(0);
    j.deadZone = 0.15;
    expect(j.read().trolleyVertical).toBe(0);
  });
});
