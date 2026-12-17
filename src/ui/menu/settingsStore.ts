import { DEFAULT_GRAPHICS, setActiveGraphics, type GraphicsSettings } from '../../engine/rendering/graphicsQuality';
import { DEFAULT_KEY_BINDINGS, type KeyAction, type KeyBindings } from '../../gameplay/input/InputSystem';

export interface AudioSettings {
  master: number;
  music: number;
  effects: number;
}

export interface UserSettings {
  graphics: GraphicsSettings;
  audio: AudioSettings;
  bindings: KeyBindings;
  /** Touch joystick size multiplier (applies where the HUD supports it). */
  touchHints: boolean;
}

const KEY = 'pcs.settings.v1';
const DEFAULT_AUDIO: AudioSettings = { master: 0.8, music: 0.6, effects: 0.8 };
const FACTORY_BINDINGS: KeyBindings = JSON.parse(JSON.stringify(DEFAULT_KEY_BINDINGS));

export const factoryBindings = (): KeyBindings => JSON.parse(JSON.stringify(FACTORY_BINDINGS));

export const defaultSettings = (): UserSettings => ({
  graphics: { ...DEFAULT_GRAPHICS },
  audio: { ...DEFAULT_AUDIO },
  bindings: factoryBindings(),
  touchHints: true,
});

/** Controls read DEFAULT_KEY_BINDINGS by reference, so changes are applied in place. */
const applyBindings = (b: KeyBindings): void => {
  for (const a of Object.keys(b) as KeyAction[]) DEFAULT_KEY_BINDINGS[a] = [...b[a]];
};

export const applySettings = (s: UserSettings): void => {
  setActiveGraphics(s.graphics);
  applyBindings(s.bindings);
};

export const loadSettings = (): UserSettings => {
  const d = defaultSettings();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return d;
    const p = JSON.parse(raw) as Partial<UserSettings>;
    const bindings = factoryBindings();
    for (const a of Object.keys(bindings) as KeyAction[]) {
      const v = p.bindings?.[a];
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) bindings[a] = v;
    }
    return { graphics: { ...d.graphics, ...p.graphics }, audio: { ...d.audio, ...p.audio }, bindings, touchHints: p.touchHints ?? d.touchHints };
  } catch {
    return d;
  }
};

export const saveSettings = (s: UserSettings): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode or full storage: settings still apply for this session */
  }
};
