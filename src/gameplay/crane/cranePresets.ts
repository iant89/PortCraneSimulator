import data from '../data/crane-generations.json';
import { cloneCraneConfig, validateCraneConfig, type CraneConfig } from './CraneConfig';

/** Crane generations 1-5 (spec §32.4), loaded from balancing data. */
export const CRANE_PRESETS: readonly CraneConfig[] = (data.generations as CraneConfig[]).map((c) => {
  const errors = validateCraneConfig(c);
  if (errors.length) throw new Error(`Invalid crane preset:\n${errors.join('\n')}`);
  return Object.freeze(c);
});

export const getCranePreset = (id: string): CraneConfig => {
  const preset = CRANE_PRESETS.find((c) => c.id === id);
  if (!preset) throw new Error(`Unknown crane preset: ${id}`);
  return cloneCraneConfig(preset);
};

export const getCraneGeneration = (generation: number): CraneConfig => {
  const preset = CRANE_PRESETS.find((c) => c.generation === generation);
  if (!preset) throw new Error(`Unknown crane generation: ${generation}`);
  return cloneCraneConfig(preset);
};
