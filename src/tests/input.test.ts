import { describe, expect, it } from 'vitest';
import { InputSystem, VirtualJoystickSource } from '../gameplay/input/InputSystem';

describe('input system (spec §5, §20)', () => {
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
