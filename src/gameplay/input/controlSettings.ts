import { LiveSetting } from '../../engine/settings/LiveSetting';

/** Control preferences beyond key bindings (Stage 9 settings, mobile and accessibility). */
export interface ControlSettings {
  /** On-screen joystick size multiplier, 0.8..1.4. */
  stickSize: number;
  /** Left-handed layout: trolley stick on the left, hoist on the right. */
  swapSticks: boolean;
  /** Touch stick dead zone, 0.02..0.25 (larger helps unsteady hands). */
  touchDeadZone: number;
  /** Cab look-around drag sensitivity, 0.4..2. */
  lookSensitivity: number;
  invertLook: boolean;
  /** Short vibrations on lock, landing and impacts (phones that support it). */
  haptics: boolean;
  /** Direction labels on the on-screen joysticks. */
  touchHints: boolean;
  /** Short camera cuts to events such as a truck pulling out (input is blocked while one plays). */
  cutscenes: boolean;
}

export const DEFAULT_CONTROLS: ControlSettings = {
  stickSize: 1,
  swapSticks: false,
  touchDeadZone: 0.06,
  lookSensitivity: 1,
  invertLook: false,
  haptics: true,
  touchHints: true,
  cutscenes: true,
};

const range = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : d);

export const sanitizeControls = (raw: unknown): ControlSettings => {
  const d = DEFAULT_CONTROLS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Partial<ControlSettings>;
  return {
    stickSize: range(r.stickSize, 0.8, 1.4, d.stickSize),
    swapSticks: typeof r.swapSticks === 'boolean' ? r.swapSticks : d.swapSticks,
    touchDeadZone: range(r.touchDeadZone, 0.02, 0.25, d.touchDeadZone),
    lookSensitivity: range(r.lookSensitivity, 0.4, 2, d.lookSensitivity),
    invertLook: typeof r.invertLook === 'boolean' ? r.invertLook : d.invertLook,
    haptics: typeof r.haptics === 'boolean' ? r.haptics : d.haptics,
    touchHints: typeof r.touchHints === 'boolean' ? r.touchHints : d.touchHints,
    cutscenes: typeof r.cutscenes === 'boolean' ? r.cutscenes : d.cutscenes,
  };
};

export const liveControls = new LiveSetting<ControlSettings>({ ...DEFAULT_CONTROLS });

/** A short vibration where the device and the setting allow it. */
export const haptic = (pattern: number | number[]): void => {
  if (!liveControls.value.haptics || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(pattern);
  } catch {
    /* some browsers throw without a user gesture */
  }
};
