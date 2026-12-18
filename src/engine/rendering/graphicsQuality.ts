import { LiveSetting } from '../settings/LiveSetting';

/**
 * Graphics quality model (spec §32.5). WebGPU is the high-fidelity renderer
 * and WebGL2 the compatibility renderer; both run identical simulation. Only
 * the knobs below may differ. The menu layer writes the active settings here;
 * the renderer reads them and follows changes live. No UI code lives in this
 * module.
 */
export type QualityPreset = 'auto' | 'low' | 'medium' | 'high' | 'ultra' | 'custom';
export type ResolvedPreset = Exclude<QualityPreset, 'auto' | 'custom'>;
export type ShadowQuality = 'low' | 'medium' | 'high';
/** 0 = follow the display refresh rate. */
export type FrameCap = 0 | 30 | 60;

/** The knobs a quality preset sets. */
export interface PresetValues {
  /** Multiplier on the device pixel ratio, 0.5 to 1. */
  renderScale: number;
  shadows: boolean;
  /** Sun shadow map resolution. */
  shadowQuality: ShadowQuality;
  antialias: boolean;
  /** Image-based sky reflections on metal, paint, glass and wet ground. */
  reflections: boolean;
  /** Glow round floodlights, lamps and the sun (post-processing). */
  bloom: boolean;
}

export interface GraphicsSettings extends PresetValues {
  preset: QualityPreset;
  /** Lower the render resolution automatically when the frame rate drops. */
  adaptiveResolution: boolean;
  /** Present at most this many frames per second (battery saver on phones). */
  frameCap: FrameCap;
  /** Frame-rate counter in the corner of the screen. */
  showFps: boolean;
}

/** Upper bound on device pixel ratio per preset. */
const PIXEL_RATIO_CAP: Record<ResolvedPreset, number> = { low: 1, medium: 1.5, high: 2, ultra: 2.5 };

export const SHADOW_MAP_SIZE: Record<ShadowQuality, number> = { low: 1024, medium: 2048, high: 4096 };

export const PRESET_VALUES: Record<ResolvedPreset, PresetValues> = {
  low: { renderScale: 0.7, shadows: false, shadowQuality: 'low', antialias: false, reflections: false, bloom: false },
  medium: { renderScale: 0.85, shadows: true, shadowQuality: 'low', antialias: false, reflections: true, bloom: false },
  high: { renderScale: 1, shadows: true, shadowQuality: 'medium', antialias: true, reflections: true, bloom: true },
  ultra: { renderScale: 1, shadows: true, shadowQuality: 'high', antialias: true, reflections: true, bloom: true },
};

export const isMobileDevice = (): boolean =>
  typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)));

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  preset: 'auto',
  ...PRESET_VALUES.high,
  adaptiveResolution: true,
  frameCap: 0,
  showFps: false,
};

/** First-run defaults for this device: phones cap at 60 fps to save battery. */
export const deviceDefaultGraphics = (): GraphicsSettings => ({ ...DEFAULT_GRAPHICS, frameCap: isMobileDevice() ? 60 : 0 });

/** Automatic quality selection: WebGPU desktops get High, phones/tablets and WebGL fallback get Medium. */
export const detectAutoPreset = (): ResolvedPreset => {
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (isMobileDevice()) return hasWebGPU ? 'medium' : 'low';
  return hasWebGPU ? 'high' : 'medium';
};

export const resolvePreset = (s: GraphicsSettings): ResolvedPreset => (s.preset === 'auto' || s.preset === 'custom' ? detectAutoPreset() : s.preset);

export type EffectiveGraphics = PresetValues &
  Pick<GraphicsSettings, 'adaptiveResolution' | 'frameCap' | 'showFps'> & { resolved: ResolvedPreset; pixelRatioCap: number; shadowMapSize: number };

/** Effective values after applying the preset (custom keeps the individual toggles). */
export const effectiveGraphics = (s: GraphicsSettings): EffectiveGraphics => {
  const resolved = resolvePreset(s);
  const base: PresetValues = s.preset === 'custom' ? { ...PRESET_VALUES[resolved], ...pickPreset(s) } : PRESET_VALUES[resolved];
  return {
    ...base,
    adaptiveResolution: s.adaptiveResolution ?? true,
    frameCap: s.frameCap ?? 0,
    showFps: !!s.showFps,
    resolved,
    pixelRatioCap: PIXEL_RATIO_CAP[resolved],
    shadowMapSize: SHADOW_MAP_SIZE[base.shadowQuality],
  };
};

const pickPreset = (s: Partial<PresetValues>): Partial<PresetValues> => {
  const out: Partial<PresetValues> = {};
  if (typeof s.renderScale === 'number') out.renderScale = Math.min(Math.max(s.renderScale, 0.5), 1);
  if (typeof s.shadows === 'boolean') out.shadows = s.shadows;
  if (s.shadowQuality === 'low' || s.shadowQuality === 'medium' || s.shadowQuality === 'high') out.shadowQuality = s.shadowQuality;
  if (typeof s.antialias === 'boolean') out.antialias = s.antialias;
  if (typeof s.reflections === 'boolean') out.reflections = s.reflections;
  if (typeof s.bloom === 'boolean') out.bloom = s.bloom;
  return out;
};

/** Settings as saved by an older version (or hand-edited) made whole and in range. */
export const sanitizeGraphics = (raw: unknown): GraphicsSettings => {
  const d = deviceDefaultGraphics();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<GraphicsSettings>;
  const presets: QualityPreset[] = ['auto', 'low', 'medium', 'high', 'ultra', 'custom'];
  const preset = presets.includes(r.preset as QualityPreset) ? (r.preset as QualityPreset) : d.preset;
  return {
    ...d,
    ...pickPreset(r),
    preset,
    adaptiveResolution: typeof r.adaptiveResolution === 'boolean' ? r.adaptiveResolution : d.adaptiveResolution,
    frameCap: r.frameCap === 0 || r.frameCap === 30 || r.frameCap === 60 ? r.frameCap : d.frameCap,
    showFps: typeof r.showFps === 'boolean' ? r.showFps : d.showFps,
  };
};

export const liveGraphics = new LiveSetting<GraphicsSettings>(DEFAULT_GRAPHICS);
export const setActiveGraphics = (s: GraphicsSettings): void => liveGraphics.set(s);
export const getActiveGraphics = (): GraphicsSettings => liveGraphics.value;
