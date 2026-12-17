/**
 * Graphics quality model (spec §32.5). WebGPU is the high-fidelity renderer
 * and WebGL2 the compatibility renderer; both run identical simulation. Only
 * the knobs below may differ. The menu layer writes the active settings here;
 * the renderer factory reads them. No UI code lives in this module.
 */
export type QualityPreset = 'auto' | 'low' | 'medium' | 'high' | 'ultra' | 'custom';
export type ResolvedPreset = Exclude<QualityPreset, 'auto' | 'custom'>;

export interface GraphicsSettings {
  preset: QualityPreset;
  /** Multiplier on the device pixel ratio, 0.5 to 1. */
  renderScale: number;
  shadows: boolean;
  antialias: boolean;
}

/** Upper bound on device pixel ratio per preset. */
const PIXEL_RATIO_CAP: Record<ResolvedPreset, number> = { low: 1, medium: 1.5, high: 2, ultra: 2.5 };

export const PRESET_VALUES: Record<ResolvedPreset, Omit<GraphicsSettings, 'preset'>> = {
  low: { renderScale: 0.7, shadows: false, antialias: false },
  medium: { renderScale: 0.85, shadows: true, antialias: false },
  high: { renderScale: 1, shadows: true, antialias: true },
  ultra: { renderScale: 1, shadows: true, antialias: true },
};

export const DEFAULT_GRAPHICS: GraphicsSettings = { preset: 'auto', renderScale: 1, shadows: true, antialias: true };

export const isMobileDevice = (): boolean =>
  typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)));

/** Automatic quality selection: WebGPU desktops get High, phones/tablets and WebGL fallback get Medium. */
export const detectAutoPreset = (): ResolvedPreset => {
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (isMobileDevice()) return hasWebGPU ? 'medium' : 'low';
  return hasWebGPU ? 'high' : 'medium';
};

export const resolvePreset = (s: GraphicsSettings): ResolvedPreset => (s.preset === 'auto' || s.preset === 'custom' ? detectAutoPreset() : s.preset);

/** Effective values after applying the preset (custom keeps the individual toggles). */
export const effectiveGraphics = (s: GraphicsSettings): Omit<GraphicsSettings, 'preset'> & { resolved: ResolvedPreset; pixelRatioCap: number } => {
  const resolved = resolvePreset(s);
  const base = s.preset === 'custom' ? s : { ...PRESET_VALUES[resolved] };
  return { renderScale: base.renderScale, shadows: base.shadows, antialias: base.antialias, resolved, pixelRatioCap: PIXEL_RATIO_CAP[resolved] };
};

let active: GraphicsSettings = DEFAULT_GRAPHICS;
export const setActiveGraphics = (s: GraphicsSettings): void => {
  active = s;
};
export const getActiveGraphics = (): GraphicsSettings => active;
