/** Arcade Rush personal bests (kept apart from the career save). */
export interface ArcadeRecord {
  bestScore: number;
  bestDeliveries: number;
  bestMultiplier: number;
  rounds: number;
}

const KEY = 'pcs.arcade.v1';
const EMPTY: ArcadeRecord = { bestScore: 0, bestDeliveries: 0, bestMultiplier: 1, rounds: 0 };

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

export const loadArcadeRecord = (storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): ArcadeRecord => {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? 'null') as Partial<ArcadeRecord> | null;
    if (!raw || typeof raw !== 'object') return { ...EMPTY };
    return { bestScore: num(raw.bestScore, 0), bestDeliveries: num(raw.bestDeliveries, 0), bestMultiplier: num(raw.bestMultiplier, 1), rounds: num(raw.rounds, 0) };
  } catch {
    return { ...EMPTY };
  }
};

/** Fold one round into the record and store it. */
export const saveArcadeRecord = (
  round: { score: number; deliveries: number; multiplier: number },
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
): ArcadeRecord => {
  const r = loadArcadeRecord(storage);
  const next: ArcadeRecord = {
    bestScore: Math.max(r.bestScore, round.score),
    bestDeliveries: Math.max(r.bestDeliveries, round.deliveries),
    bestMultiplier: Math.max(r.bestMultiplier, round.multiplier),
    rounds: r.rounds + 1,
  };
  try {
    storage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or full storage: the record just doesn't persist.
  }
  return next;
};
