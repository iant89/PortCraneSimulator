import { LiveSetting } from '../settings/LiveSetting';

/**
 * Accessibility settings (Stage 9). The game is played by watching lamps,
 * reading gauges and listening for machinery, so each of those channels has
 * an alternative: larger text, a high-contrast HUD, a colour-blind-safe lamp
 * scheme that also uses shape and text, captions for every important sound,
 * spoken radio messages through the screen reader, and a reduced-motion mode
 * that also removes lightning flashes. None of these change the simulation.
 */
export interface AccessibilitySettings {
  /** HUD and menu text size, 0.85..1.5. */
  textScale: number;
  highContrast: boolean;
  /** Blue / orange / white lamps with shapes and labels instead of red / green. */
  colorBlindSafe: boolean;
  /** No camera sway or head motion, no flashing (lightning), no UI transitions. */
  reducedMotion: boolean;
  /** On-screen captions for sounds (twistlocks, horn, alarms, thunder). */
  captions: boolean;
  /** Read radio messages and alarms through the screen reader. */
  announceRadio: boolean;
}

const prefersReducedMotion = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const prefersContrast = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-contrast: more)').matches;

/** Defaults follow the operating system's own accessibility preferences. */
export const defaultAccessibility = (): AccessibilitySettings => ({
  textScale: 1,
  highContrast: prefersContrast(),
  colorBlindSafe: false,
  reducedMotion: prefersReducedMotion(),
  captions: false,
  announceRadio: true,
});

export const TEXT_SCALE_MIN = 0.85;
export const TEXT_SCALE_MAX = 1.5;

export const sanitizeAccessibility = (raw: unknown): AccessibilitySettings => {
  const d = defaultAccessibility();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<AccessibilitySettings>;
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  return {
    textScale: typeof r.textScale === 'number' && Number.isFinite(r.textScale) ? Math.min(Math.max(r.textScale, TEXT_SCALE_MIN), TEXT_SCALE_MAX) : d.textScale,
    highContrast: bool(r.highContrast, d.highContrast),
    colorBlindSafe: bool(r.colorBlindSafe, d.colorBlindSafe),
    reducedMotion: bool(r.reducedMotion, d.reducedMotion),
    captions: bool(r.captions, d.captions),
    announceRadio: bool(r.announceRadio, d.announceRadio),
  };
};

/**
 * Status lamp colours (spreader lights, cab console, HUD). The standard set
 * is the crane's real red / amber / green; the safe set (Okabe-Ito palette)
 * stays distinct for protanopia, deuteranopia and tritanopia.
 */
export type LampRole = 'locked' | 'landed' | 'unlocked' | 'aligned';
export const LAMP_COLORS: Record<'standard' | 'safe', Record<LampRole, number>> = {
  standard: { locked: 0x2ee86b, landed: 0xffb020, unlocked: 0xff3b2a, aligned: 0x3aa0ff },
  safe: { locked: 0x56b4e9, landed: 0xf0e442, unlocked: 0xe69f00, aligned: 0xffffff },
};
export const lampColor = (role: LampRole, safe: boolean): number => LAMP_COLORS[safe ? 'safe' : 'standard'][role];

export const liveAccessibility = new LiveSetting<AccessibilitySettings>(defaultAccessibility());

/** Reflect the settings on the document so the stylesheet can follow them. */
export const applyAccessibilityToDocument = (s: AccessibilitySettings): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--ui-scale', String(s.textScale));
  root.classList.toggle('a11y-contrast', s.highContrast);
  root.classList.toggle('a11y-cb', s.colorBlindSafe);
  root.classList.toggle('a11y-reduced-motion', s.reducedMotion);
};
