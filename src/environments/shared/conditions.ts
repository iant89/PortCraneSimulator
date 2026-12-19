import { WEATHER_CONDITIONS, type WeatherCondition } from '../../gameplay/environment/EnvironmentConfig';
import type { WeatherMode } from '../../gameplay/environment/EnvironmentSystem';
import type { CareerSystem } from '../../gameplay/career/CareerSystem';
import { DEFAULT_DIFFICULTY, difficultyFromUrl, isDifficultyId, type DifficultyId } from '../../gameplay/difficulty/Difficulty';

/** Shift start times offered on the setup screen. */
export const START_TIMES: ReadonlyArray<{ id: string; label: string; hour: number }> = [
  { id: 'dawn', label: 'Dawn 04:30', hour: 4.5 },
  { id: 'morning', label: 'Morning 08:00', hour: 8 },
  { id: 'afternoon', label: 'Afternoon 14:00', hour: 14 },
  { id: 'dusk', label: 'Dusk 18:15', hour: 18.25 },
  { id: 'night', label: 'Night 22:00', hour: 22 },
];

export const WEATHER_MODES: ReadonlyArray<{ id: WeatherMode; label: string }> = [
  { id: 'dynamic', label: 'Changing' },
  { id: 'CLEAR', label: 'Clear' },
  { id: 'OVERCAST', label: 'Overcast' },
  { id: 'RAIN', label: 'Rain' },
  { id: 'FOG', label: 'Fog' },
  { id: 'STORM', label: 'Storm' },
];

export interface ShiftConditions {
  startHour: number;
  weather: WeatherMode;
  /** Difficulty level (absent: the default level). */
  difficulty?: DifficultyId;
}

export const DEFAULT_CONDITIONS: ShiftConditions = { startHour: 8, weather: 'dynamic' };

const DIFFICULTY_KEY = 'pcs.difficulty';

/** The difficulty the player picked last time (the setup screen starts on it). */
export const lastDifficulty = (): DifficultyId => {
  try {
    const v = globalThis.localStorage?.getItem(DIFFICULTY_KEY);
    return isDifficultyId(v) ? v : DEFAULT_DIFFICULTY;
  } catch {
    return DEFAULT_DIFFICULTY;
  }
};

/** The difficulty in force: the loaded career's, or the practice default. */
export const currentDifficulty = (career: CareerSystem | null | undefined): DifficultyId => career?.state.difficulty ?? lastDifficulty();

/** Change the difficulty in force (the career's, saved with it at the next save, and the practice default). */
export const setCurrentDifficulty = (career: CareerSystem | null | undefined, d: DifficultyId): void => {
  if (career) career.state.difficulty = d;
  rememberDifficulty(d);
  for (const l of difficultyListeners) l(d);
};

const difficultyListeners = new Set<(d: DifficultyId) => void>();

/** A running shift follows a change made in Settings straight away. */
export const onDifficultyChange = (listener: (d: DifficultyId) => void): (() => void) => {
  difficultyListeners.add(listener);
  return () => difficultyListeners.delete(listener);
};

export const rememberDifficulty = (d: DifficultyId): void => {
  try {
    globalThis.localStorage?.setItem(DIFFICULTY_KEY, d);
  } catch {
    /* storage unavailable: nothing to remember */
  }
};

/** `?time=dusk|night|<hour>&weather=rain|fog|storm|overcast|clear|dynamic&difficulty=easy|…` for quick starts and screenshots. */
export const conditionsFromUrl = (search = window.location.search): Partial<ShiftConditions> => {
  const p = new URLSearchParams(search);
  const out: Partial<ShiftConditions> = {};
  const t = p.get('time');
  if (t) {
    const preset = START_TIMES.find((s) => s.id === t);
    const hour = preset ? preset.hour : Number(t);
    if (Number.isFinite(hour)) out.startHour = ((hour % 24) + 24) % 24;
  }
  const w = p.get('weather')?.toUpperCase();
  if (w === 'DYNAMIC') out.weather = 'dynamic';
  else if (w && (WEATHER_CONDITIONS as readonly string[]).includes(w)) out.weather = w as WeatherCondition;
  const d = difficultyFromUrl(search);
  if (d) out.difficulty = d;
  return out;
};
