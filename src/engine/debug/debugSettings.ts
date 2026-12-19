import { LiveSetting } from '../settings/LiveSetting';
import type { EnvironmentOptions } from '../../gameplay/environment/EnvironmentSystem';
import type { WindSettings } from '../../gameplay/environment/WindSystem';

/**
 * Developer options (in-game debug menu). Persisted on this device only and
 * never part of a career save. They change how the game is shown or how fast
 * time runs; none of them alter the simulation's physics rules.
 */
export interface DebugSettings {
  /** Performance overlay: frame rate, CPU time, draw calls, triangles. */
  showStats: boolean;
  /** Simulation speed multiplier (the fixed physics step is unchanged; more or fewer steps run per frame). */
  timeScale: number;
  /** Expose the running scene as `window.__pcs` for console inspection. */
  exposeRuntime: boolean;
}

export const DEFAULT_DEBUG: DebugSettings = { showStats: false, timeScale: 1, exposeRuntime: false };
export const TIME_SCALES = [0.25, 0.5, 1, 2, 4] as const;

const KEY = 'pcs.debug.v1';

export const sanitizeDebug = (raw: unknown): DebugSettings => {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<DebugSettings>;
  const scale = typeof r.timeScale === 'number' && Number.isFinite(r.timeScale) ? r.timeScale : 1;
  return {
    showStats: r.showStats === true,
    timeScale: Math.min(4, Math.max(0.25, scale)),
    exposeRuntime: r.exposeRuntime === true,
  };
};

const load = (): DebugSettings => {
  try {
    const t = globalThis.localStorage?.getItem(KEY);
    return sanitizeDebug(t ? JSON.parse(t) : null);
  } catch {
    return { ...DEFAULT_DEBUG };
  }
};

export const liveDebug = new LiveSetting<DebugSettings>(load());

export const setDebug = (patch: Partial<DebugSettings>): void => {
  const next = sanitizeDebug({ ...liveDebug.value, ...patch });
  liveDebug.set(next);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: the setting still applies for this session */
  }
};

/** What the debug menu needs from the running scene, kept structural so the engine never imports a scene. */
export interface DebugTarget {
  readonly stats: { renderFps: number; cpuMs: number; drawCalls: number; triangles: number; physicsHz: number; pixelRatio: number; dynamicScale: number; backend: string };
  setEnvironment(options: Partial<EnvironmentOptions>): void;
  setWind(settings: Partial<WindSettings>): void;
  readonly sim: { environment: { state: { timeOfDay: number } } };
}

/** The scene currently running (set by the runtime on creation), or null on the menus. */
export const debugBridge: { active: DebugTarget | null } = { active: null };
