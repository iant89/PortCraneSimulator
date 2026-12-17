import { describe, expect, it } from 'vitest';
import { DEFAULT_KEY_BINDINGS, InputSystem, loadKeyBindings, rebindKey, saveKeyBindings, VirtualJoystickSource } from '../gameplay/input/InputSystem';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('input system (spec §5, §20)', () => {
  it('rebinds a key and removes it from any other action', () => {
    const b = rebindKey(DEFAULT_KEY_BINDINGS, 'spreaderLock', 'KeyW');
    expect(b.spreaderLock[0]).toBe('KeyW');
    expect(b.trolleyForward).not.toContain('KeyW');
    expect(DEFAULT_KEY_BINDINGS.trolleyForward).toContain('KeyW');
  });

  it('persists bindings and falls back to defaults for bad data', () => {
    const store = memoryStorage();
    saveKeyBindings(rebindKey(DEFAULT_KEY_BINDINGS, 'horn', 'KeyB'), store);
    expect(loadKeyBindings(store).horn[0]).toBe('KeyB');
    store.setItem('pcs.keyBindings.v1', '{not json');
    expect(loadKeyBindings(store)).toEqual(DEFAULT_KEY_BINDINGS);
  });

  it('delivers spreader lock and unlock requests once', () => {
    const input = new InputSystem();
    input.requestSpreaderLock();
    expect(input.sample().spreaderLock).toBe(true);
    expect(input.sample().spreaderLock).toBe(false);
  });

  it('scales touch joysticks by the sensitivity setting', () => {
    const j = new VirtualJoystickSource();
    j.trolleyY = 0.5;
    const normal = j.read().trolleyVertical;
    j.sensitivity = 0.5;
    expect(j.read().trolleyVertical).toBeCloseTo(normal * 0.5, 6);
  });
});
