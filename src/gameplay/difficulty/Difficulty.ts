import data from '../data/difficulty.json';

export type DifficultyId = 'easy' | 'medium' | 'hard' | 'professional';

/**
 * A difficulty level. The physics is the same at every level: a level only
 * scales how much the wind pushes the hoisted load (the wind field itself,
 * its gauges and alarms are untouched), adds swing damping and an anti-sway
 * floor, softens small control deflections, scales the twistlock cones'
 * tolerance and scales pay. `hard` is the unmodified simulation.
 */
export interface DifficultyLevel {
  id: DifficultyId;
  label: string;
  summary: string;
  /** Multiplier on the aerodynamic force the wind puts on the load (drag ∝ v², so the wind velocity seen by the load scales by √). */
  windForceScale: number;
  /** Multiplier on the gust (turbulence) part of the wind seen by the load. */
  gustScale: number;
  /** Extra damping of the load's swing relative to the trolley, 1/s. */
  swingDamping: number;
  /** Anti-sway level the controller runs at least at (0 = as fitted). */
  minAntiSway: number;
  /** Fine-control curve on the analogue axes: 0 linear … 1 cubic. */
  inputExpo: number;
  /** Multiplier on the spreader's twistlock alignment tolerance (and so the guides' capture range). */
  alignmentToleranceScale: number;
  /** Multiplier on how fast the landing guides seat the spreader / container. */
  guideSpeedScale: number;
  /** Multiplier on pay earned (penalties are never scaled). */
  payScale: number;
}

export const DIFFICULTIES: readonly DifficultyLevel[] = data.levels as DifficultyLevel[];
export const DIFFICULTY_IDS: readonly DifficultyId[] = DIFFICULTIES.map((d) => d.id);
export const DEFAULT_DIFFICULTY: DifficultyId = data.default as DifficultyId;

export const isDifficultyId = (v: unknown): v is DifficultyId => typeof v === 'string' && (DIFFICULTY_IDS as readonly string[]).includes(v);

export const getDifficulty = (id: DifficultyId | null | undefined): DifficultyLevel =>
  DIFFICULTIES.find((d) => d.id === id) ?? DIFFICULTIES.find((d) => d.id === DEFAULT_DIFFICULTY)!;

/** The unmodified simulation (what tests and the sandbox use when no level is given). */
export const REALISTIC: DifficultyLevel = getDifficulty('hard');

/** Fine-control curve: small deflections give finer speeds, full deflection is unchanged. */
export const applyExpo = (x: number, expo: number): number => (expo <= 0 ? x : (1 - expo) * x + expo * x * x * x);

/** How much more a level pays than the level below it, %, rounded (null for the easiest level). */
export const payStep = (id: DifficultyId): number | null => {
  const i = DIFFICULTIES.findIndex((d) => d.id === id);
  if (i <= 0) return null;
  return Math.round((DIFFICULTIES[i].payScale / DIFFICULTIES[i - 1].payScale - 1) * 100);
};

/** Short tag for a level's button: "+21%" (empty for the easiest level). */
export const payTag = (id: DifficultyId): string => {
  const step = payStep(id);
  return step === null ? '' : `+${step}%`;
};

/** "Base pay rate" for the easiest level, else e.g. "Pays 21% more than Hard". */
export const payNote = (id: DifficultyId): string => {
  const i = DIFFICULTIES.findIndex((d) => d.id === id);
  const step = payStep(id);
  return step === null ? 'Base pay rate' : `Pays ${step}% more than ${DIFFICULTIES[i - 1].label}`;
};

/** `?difficulty=easy|medium|hard|professional`. */
export const difficultyFromUrl = (search = typeof window === 'undefined' ? '' : window.location.search): DifficultyId | null => {
  const v = new URLSearchParams(search).get('difficulty')?.toLowerCase();
  if (v === 'pro') return 'professional';
  return isDifficultyId(v) ? v : null;
};
