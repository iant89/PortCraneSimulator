import data from '../data/arcade.json';

/** Arcade Rush tuning (src/gameplay/data/arcade.json). */
export type ArcadeConfig = Omit<typeof data, '$comment'>;

export const ARCADE_CONFIG: ArcadeConfig = data;

/** A deep copy with overrides (tests speed things up or pin randomness). */
export const arcadeConfig = (overrides: { [K in keyof ArcadeConfig]?: Partial<ArcadeConfig[K]> } = {}): ArcadeConfig => {
  const base = structuredClone(ARCADE_CONFIG) as ArcadeConfig;
  for (const key of Object.keys(overrides) as Array<keyof ArcadeConfig>) Object.assign(base[key], overrides[key]);
  return base;
};
