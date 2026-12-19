import { clamp } from '../../engine/math/scalar';
import { NEUTRAL_INPUT, type CraneInput } from './CraneInput';
import { AxisInterlock } from './AxisInterlock';

/** Axis values contributed by one device. */
export interface AxisValues {
  trolleyHorizontal: number;
  trolleyVertical: number;
  hoist: number;
}

export interface InputSource {
  readonly id: string;
  read(): AxisValues;
}

const ZERO_AXES: AxisValues = { trolleyHorizontal: 0, trolleyVertical: 0, hoist: 0 };

/** Shape an analogue value: dead zone, then an expo curve for fine control near centre. */
export const shapeAxis = (value: number, deadZone = 0.08, expo = 0.35): number => {
  const v = clamp(value, -1, 1);
  const mag = Math.abs(v);
  if (mag <= deadZone) return 0;
  const scaled = (mag - deadZone) / (1 - deadZone);
  return Math.sign(v) * ((1 - expo) * scaled + expo * scaled ** 3);
};

export type KeyAction =
  | 'trolleyForward'
  | 'trolleyBack'
  | 'gantryLeft'
  | 'gantryRight'
  | 'hoistRaise'
  | 'hoistLower'
  | 'emergencyStop'
  | 'spreaderLock'
  | 'spreaderUnlock'
  | 'horn'
  | 'workLights'
  | 'wipers'
  | 'lasers';

/** Actions that fire once per key press rather than acting as held axes. */
export const MOMENTARY_ACTIONS: readonly KeyAction[] = ['emergencyStop', 'spreaderLock', 'spreaderUnlock', 'horn', 'workLights', 'wipers', 'lasers'];

export const KEY_ACTION_LABELS: Record<KeyAction, string> = {
  trolleyForward: 'Trolley toward ship',
  trolleyBack: 'Trolley toward dock',
  gantryLeft: 'Gantry left',
  gantryRight: 'Gantry right',
  hoistRaise: 'Hoist raise',
  hoistLower: 'Hoist lower',
  emergencyStop: 'Emergency stop',
  spreaderLock: 'Spreader lock',
  spreaderUnlock: 'Spreader unlock',
  horn: 'Horn (hold)',
  workLights: 'Work lights',
  wipers: 'Wipers',
  lasers: 'Laser guides',
};

export type KeyBindings = Record<KeyAction, string[]>;

/** Default bindings (KeyboardEvent.code). Configurable per spec §5.3 / §24.4. */
export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  trolleyForward: ['KeyW', 'ArrowUp'],
  trolleyBack: ['KeyS', 'ArrowDown'],
  gantryLeft: ['KeyA', 'ArrowLeft'],
  gantryRight: ['KeyD', 'ArrowRight'],
  hoistRaise: ['KeyR', 'PageUp'],
  hoistLower: ['KeyF', 'PageDown'],
  emergencyStop: ['KeyX'],
  spreaderLock: ['KeyL'],
  spreaderUnlock: ['KeyU'],
  horn: ['KeyH'],
  workLights: ['KeyG'],
  wipers: ['KeyY'],
  lasers: ['KeyB'],
};

/** Human-readable key name for a KeyboardEvent.code. */
export const keyLabel = (code: string): string =>
  code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Arrow/, '↑').replace('↑Down', '↓').replace('↑Left', '←').replace('↑Right', '→').replace('↑Up', '↑');

export class KeyboardSource implements InputSource {
  readonly id = 'keyboard';
  private readonly down = new Set<string>();
  private readonly listeners: Array<() => void> = [];
  onAction?: (action: KeyAction) => void;
  onRelease?: (action: KeyAction) => void;

  constructor(
    target: Window,
    public bindings: KeyBindings = DEFAULT_KEY_BINDINGS,
  ) {
    const onDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const action = this.actionFor(e.code);
      if (!action) return;
      e.preventDefault();
      if (!e.repeat && MOMENTARY_ACTIONS.includes(action)) this.onAction?.(action);
      this.down.add(e.code);
    };
    const onUp = (e: KeyboardEvent) => {
      this.down.delete(e.code);
      const action = this.actionFor(e.code);
      if (action) this.onRelease?.(action);
    };
    const onBlur = () => {
      this.down.clear();
      this.onRelease?.('horn');
    };
    // Browsers drop keyup for other keys while Meta/Cmd is held, and when the tab is hidden.
    const onMeta = (e: KeyboardEvent) => {
      if (e.key === 'Meta' && e.type === 'keyup') this.down.clear();
      else if (e.metaKey && e.type === 'keydown' && e.key !== 'Meta') this.down.delete(e.code);
    };
    const onHidden = () => {
      if (document.hidden) onBlur();
    };
    target.addEventListener('keyup', onMeta);
    target.addEventListener('keydown', onMeta);
    document.addEventListener('visibilitychange', onHidden);
    target.addEventListener('keydown', onDown);
    target.addEventListener('keyup', onUp);
    target.addEventListener('blur', onBlur);
    this.listeners.push(
      () => target.removeEventListener('keydown', onDown),
      () => target.removeEventListener('keyup', onUp),
      () => target.removeEventListener('blur', onBlur),
      () => target.removeEventListener('keyup', onMeta),
      () => target.removeEventListener('keydown', onMeta),
      () => document.removeEventListener('visibilitychange', onHidden),
    );
  }

  private actionFor(code: string): KeyAction | undefined {
    return (Object.keys(this.bindings) as KeyAction[]).find((a) => this.bindings[a].includes(code));
  }

  private held(action: KeyAction): boolean {
    return this.bindings[action].some((c) => this.down.has(c));
  }

  read(): AxisValues {
    const axis = (pos: KeyAction, neg: KeyAction) => (this.held(pos) ? 1 : 0) - (this.held(neg) ? 1 : 0);
    return {
      trolleyVertical: axis('trolleyForward', 'trolleyBack'),
      trolleyHorizontal: axis('gantryRight', 'gantryLeft'),
      hoist: axis('hoistRaise', 'hoistLower'),
    };
  }

  dispose(): void {
    this.listeners.forEach((off) => off());
  }
}

/** Values written by the on-screen joysticks (touch or mouse). */
export class VirtualJoystickSource implements InputSource {
  readonly id = 'virtual-joysticks';
  /** Joystick one: hoist (vertical only). */
  hoist = 0;
  /** Joystick two: trolley forward/back and lateral. */
  trolleyX = 0;
  trolleyY = 0;
  sensitivity = 1;
  /** Centre dead zone (Controls setting; larger helps unsteady hands). */
  deadZone = 0.06;

  read(): AxisValues {
    const s = this.sensitivity;
    const dz = this.deadZone;
    return {
      hoist: clamp(shapeAxis(this.hoist, dz) * s, -1, 1),
      trolleyVertical: clamp(shapeAxis(this.trolleyY, dz) * s, -1, 1),
      trolleyHorizontal: clamp(shapeAxis(this.trolleyX, dz) * s, -1, 1),
    };
  }
}

export type GamepadButtonAction = 'lock' | 'unlock' | 'estop';

/**
 * Standard-mapping gamepad: left stick Y = hoist, right stick = trolley.
 * A = spreader lock, B = spreader unlock, Start = emergency stop.
 */
export class GamepadSource implements InputSource {
  readonly id = 'gamepad';
  onButton?: (action: GamepadButtonAction) => void;
  private wasPressed: boolean[] = [];
  private static readonly BUTTONS: Array<[number, GamepadButtonAction]> = [
    [0, 'lock'],
    [1, 'unlock'],
    [9, 'estop'],
  ];

  read(): AxisValues {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return ZERO_AXES;
    const pad = Array.from(navigator.getGamepads()).find((p) => p && p.connected);
    if (!pad) return ZERO_AXES;
    for (const [i, action] of GamepadSource.BUTTONS) {
      const pressed = !!pad.buttons[i]?.pressed;
      if (pressed && !this.wasPressed[i]) this.onButton?.(action);
      this.wasPressed[i] = pressed;
    }
    const ax = (i: number) => shapeAxis(pad.axes[i] ?? 0, 0.15);
    return { hoist: -ax(1), trolleyHorizontal: ax(2), trolleyVertical: -ax(3) };
  }
}

/**
 * Merges every device into the single normalised CraneInput (spec §20).
 * On each axis the device with the largest deflection wins, so two devices
 * never add up to more than full command.
 */
export class InputSystem {
  readonly sources: InputSource[] = [];
  readonly axisInterlock = new AxisInterlock();
  emergencyStopLatched = false;
  private lockRequested = false;
  private unlockRequested = false;

  addSource(source: InputSource): void {
    this.sources.push(source);
  }

  toggleEmergencyStop(): void {
    this.emergencyStopLatched = !this.emergencyStopLatched;
  }

  requestSpreaderLock(): void {
    this.lockRequested = true;
  }

  requestSpreaderUnlock(): void {
    this.unlockRequested = true;
  }

  /** Called once per physics step. */
  sample(): CraneInput {
    const pick = (key: keyof AxisValues) =>
      this.sources.reduce((best, s) => {
        const v = s.read()[key];
        return Math.abs(v) > Math.abs(best) ? v : best;
      }, 0);
    const horizontal = pick('trolleyHorizontal');
    const vertical = pick('trolleyVertical');
    const locked = this.axisInterlock.apply(vertical, horizontal);
    const input: CraneInput = {
      ...NEUTRAL_INPUT,
      trolleyHorizontal: locked.trolleyHorizontal,
      trolleyVertical: locked.trolleyVertical,
      hoist: pick('hoist'),
      motionLock: locked.axis,
      emergencyStop: this.emergencyStopLatched,
      spreaderLock: this.lockRequested,
      spreaderUnlock: this.unlockRequested,
    };
    this.lockRequested = false;
    this.unlockRequested = false;
    return input;
  }
}
