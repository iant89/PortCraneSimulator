import { sanitizeGraphics, setActiveGraphics, deviceDefaultGraphics, type GraphicsSettings } from '../../engine/rendering/graphicsQuality';
import { DEFAULT_AUDIO, liveAudio, sanitizeAudio, type AudioSettings } from '../../engine/audio/audioSettings';
import { applyAccessibilityToDocument, defaultAccessibility, liveAccessibility, sanitizeAccessibility, type AccessibilitySettings } from '../../engine/accessibility/accessibility';
import { DEFAULT_CONTROLS, liveControls, sanitizeControls, type ControlSettings } from '../../gameplay/input/controlSettings';
import { DEFAULT_KEY_BINDINGS, type KeyAction, type KeyBindings } from '../../gameplay/input/InputSystem';

export type { AudioSettings };

export interface UserSettings {
  graphics: GraphicsSettings;
  audio: AudioSettings;
  bindings: KeyBindings;
  controls: ControlSettings;
  accessibility: AccessibilitySettings;
}

const KEY = 'pcs.settings.v1';
const FACTORY_BINDINGS: KeyBindings = JSON.parse(JSON.stringify(DEFAULT_KEY_BINDINGS));

export const factoryBindings = (): KeyBindings => JSON.parse(JSON.stringify(FACTORY_BINDINGS));

export const defaultSettings = (): UserSettings => ({
  graphics: deviceDefaultGraphics(),
  audio: { ...DEFAULT_AUDIO },
  bindings: factoryBindings(),
  controls: { ...DEFAULT_CONTROLS },
  accessibility: defaultAccessibility(),
});

/** Controls read DEFAULT_KEY_BINDINGS by reference, so changes are applied in place. */
const applyBindings = (b: KeyBindings): void => {
  for (const a of Object.keys(b) as KeyAction[]) DEFAULT_KEY_BINDINGS[a] = [...b[a]];
};

/** Push settings to the running systems (renderer, sound, input, document); they follow live. */
export const applySettings = (s: UserSettings): void => {
  setActiveGraphics(s.graphics);
  liveAudio.set(s.audio);
  liveControls.set(s.controls);
  liveAccessibility.set(s.accessibility);
  applyAccessibilityToDocument(s.accessibility);
  applyBindings(s.bindings);
};

/** Parse stored settings, filling gaps from defaults and migrating older versions. */
export const parseSettings = (raw: string | null): UserSettings => {
  if (!raw) return defaultSettings();
  try {
    const p = JSON.parse(raw) as Partial<UserSettings> & { touchHints?: boolean };
    const bindings = factoryBindings();
    for (const a of Object.keys(bindings) as KeyAction[]) {
      const v = p.bindings?.[a];
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) bindings[a] = v.slice(0, 2);
    }
    return {
      graphics: sanitizeGraphics(p.graphics),
      audio: sanitizeAudio(p.audio),
      bindings,
      // v1 kept touchHints at the top level.
      controls: sanitizeControls({ touchHints: p.touchHints, ...p.controls }),
      accessibility: sanitizeAccessibility(p.accessibility),
    };
  } catch {
    return defaultSettings();
  }
};

export const loadSettings = (): UserSettings => {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return defaultSettings();
  }
};

export const saveSettings = (s: UserSettings): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode or full storage: settings still apply for this session */
  }
};
