import { clamp } from '../../engine/math/scalar';
import { NEUTRAL_INPUT, type CraneInput } from './CraneInput';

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
  | 'wipers';

/** Actions that fire once per key press rather than acting as held axes. */
export const MOMENTARY_ACTIONS: readonly KeyAction[] = ['emergencyStop', 'spreaderLock', 'spreaderUnlock', 'horn', 'workLights', 'wipers'];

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
};

const BINDINGS_STORAGE_KEY = 'pcs.keyBindings.v1';

/** Load saved bindings, falling back to defaults for anything missing or malformed. */
export const loadKeyBindings = (storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): KeyBindings => {
  const out: KeyBindings = structuredClone(DEFAULT_KEY_BINDINGS);
  try {
    const raw = storage?.getItem(BINDINGS_STORAGE_KEY);
    if (!raw) return out;
    const saved = JSON.parse(raw) as Partial<Record<KeyAction, unknown>>;
    for (const action of Object.keys(out) as KeyAction[]) {
      const codes = saved[action];
      if (Array.isArray(codes) && codes.every((c) => typeof c === 'string')) out[action] = codes as string[];
    }
  } catch {
    /* corrupt storage: keep defaults */
  }
  return out;
};

export const saveKeyBindings = (bindings: KeyBindings, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void => {
  try {
    storage?.setItem(BINDINGS_STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    /* storage unavailable (private mode): bindings last for this session */
  }
};

/** Bind `code` as the primary key for `action`, removing it from any other action. */
export const rebindKey = (bindings: KeyBindings, action: KeyAction, code: string): KeyBindings => {
  const next = structuredClone(bindings);
  for (const a of Object.keys(next) as KeyAction[]) next[a] = next[a].filter((c) => c !== code);
  next[action] = [code, ...next[action].filter((c) => c !== code)].slice(0, 2);
  return next;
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
  /** While set, the next key press is captured for rebinding instead of driving the crane. */
  capture?: (code: string) => void;

  constructor(
    target: Window,
    public bindings: KeyBindings = DEFAULT_KEY_BINDINGS,
  ) {
    const onDown = (e: KeyboardEvent) => {
      if (this.capture) {
        e.preventDefault();
        const cb = this.capture;
        this.capture = undefined;
        cb(e.code);
        return;
      }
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
    target.addEventListener('keydown', onDown);
    target.addEventListener('keyup', onUp);
    target.addEventListener('blur', onBlur);
    this.listeners.push(
      () => target.removeEventListener('keydown', onDown),
      () => target.removeEventListener('keyup', onUp),
      () => target.removeEventListener('blur', onBlur),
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

  read(): AxisValues {
    const s = this.sensitivity;
    return {
      hoist: clamp(shapeAxis(this.hoist, 0.06) * s, -1, 1),
      trolleyVertical: clamp(shapeAxis(this.trolleyY, 0.06) * s, -1, 1),
      trolleyHorizontal: clamp(shapeAxis(this.trolleyX, 0.06) * s, -1, 1),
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
    const input: CraneInput = {
      ...NEUTRAL_INPUT,
      trolleyHorizontal: pick('trolleyHorizontal'),
      trolleyVertical: pick('trolleyVertical'),
      hoist: pick('hoist'),
      emergencyStop: this.emergencyStopLatched,
      spreaderLock: this.lockRequested,
      spreaderUnlock: this.unlockRequested,
    };
    this.lockRequested = false;
    this.unlockRequested = false;
    return input;
  }
}
