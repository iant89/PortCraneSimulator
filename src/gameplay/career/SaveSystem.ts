import { canonicalCraneId, CRANE_MODELS, getCategory, STARTING_CRANE, UPGRADE_CATEGORIES, type FittedUpgrades } from './CraneCatalogue';
import { emptyStats, newCareer, type CareerState, type CareerStats, type OwnedCrane } from './CareerSystem';

/**
 * Persistent local saves (spec §2, §25, §27 SaveSystem): the career, the
 * cranes and their configuration, money and statistics, plus the shift the
 * operator was last working. Stored as versioned JSON in localStorage.
 *
 * Loading never trusts the stored data: every field is checked and clamped,
 * unknown cranes and upgrade tiers are dropped, and a save that cannot be
 * read is kept aside (never silently overwritten) and reported as missing.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** In-memory storage (tests, and browsers with storage blocked). */
export class MemoryStorage implements StorageLike {
  private readonly data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

/** The shift being worked when the game was last saved (spec §27: current operation state). */
export interface ShiftRecord {
  scenarioId: string;
  seed: number;
  craneId: string;
  startHour: number;
  weather: string;
  /** Moves finished and net pay banked so far on this shift. */
  moves: number;
  net: number;
  vessel: string;
  complete: boolean;
  savedAt: string;
}

export interface SaveFile {
  format: 'pcs-career';
  version: 1;
  career: CareerState;
  shift: ShiftRecord | null;
}

export const SAVE_KEY = 'pcs.career.v1';

const num = (v: unknown, fallback = 0, min = -Infinity, max = Infinity): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v.length < 200 ? v : fallback);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const sanitizeUpgrades = (raw: unknown): FittedUpgrades => {
  const out: FittedUpgrades = {};
  if (!isObj(raw)) return out;
  for (const id of UPGRADE_CATEGORIES) {
    const n = Math.floor(num(raw[id], 0, 0, getCategory(id).tiers.length));
    if (n > 0) out[id] = n;
  }
  return out;
};

const sanitizeStats = (raw: unknown): CareerStats => {
  const s = emptyStats();
  if (!isObj(raw)) return s;
  for (const k of Object.keys(s) as Array<keyof CareerStats>) s[k] = num(raw[k], 0, 0);
  s.accurateMoves = Math.min(s.accurateMoves, s.measuredMoves);
  return s;
};

/** Turn whatever was stored into a valid career, or null when it is not a career at all. */
export const sanitizeCareer = (raw: unknown): CareerState | null => {
  if (!isObj(raw) || !Array.isArray(raw.cranes)) return null;
  const fresh = newCareer();
  const known = new Set(CRANE_MODELS.map((m) => m.craneId));
  const cranes: OwnedCrane[] = [];
  for (const c of raw.cranes) {
    if (!isObj(c) || typeof c.craneId !== 'string') continue;
    const craneId = canonicalCraneId(c.craneId);
    if (!known.has(craneId) || cranes.some((x) => x.craneId === craneId)) continue;
    cranes.push({ craneId, upgrades: sanitizeUpgrades(c.upgrades), acquiredAt: str(c.acquiredAt, fresh.createdAt) });
  }
  // The starting crane can never be lost.
  if (!cranes.some((c) => c.craneId === STARTING_CRANE)) cranes.unshift({ craneId: STARTING_CRANE, upgrades: {}, acquiredAt: fresh.createdAt });
  const activeId = typeof raw.activeCraneId === 'string' ? canonicalCraneId(raw.activeCraneId) : '';
  const active = cranes.some((c) => c.craneId === activeId) ? activeId : cranes[0].craneId;
  return {
    version: 1,
    createdAt: str(raw.createdAt, fresh.createdAt),
    updatedAt: str(raw.updatedAt, fresh.updatedAt),
    balance: Math.round(num(raw.balance, fresh.balance, -1e9, 1e12)),
    activeCraneId: active,
    cranes,
    stats: sanitizeStats(raw.stats),
  };
};

const sanitizeShift = (raw: unknown): ShiftRecord | null => {
  if (!isObj(raw) || typeof raw.scenarioId !== 'string') return null;
  return {
    scenarioId: str(raw.scenarioId, 'short'),
    seed: Math.floor(num(raw.seed, 1, 0, 1e9)),
    craneId: canonicalCraneId(str(raw.craneId, STARTING_CRANE)),
    startHour: num(raw.startHour, 8, 0, 24),
    weather: str(raw.weather, 'dynamic'),
    moves: Math.floor(num(raw.moves, 0, 0)),
    net: Math.round(num(raw.net, 0)),
    vessel: str(raw.vessel, ''),
    complete: raw.complete === true,
    savedAt: str(raw.savedAt, new Date().toISOString()),
  };
};

/** Read a save file of any supported version. Older formats are migrated here. */
export const parseSave = (text: string): SaveFile | null => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(raw)) return null;
  // Version 0 (pre-release): the career object stored on its own.
  const careerRaw = raw.format === 'pcs-career' ? raw.career : raw.cranes ? raw : null;
  const career = sanitizeCareer(careerRaw);
  if (!career) return null;
  return { format: 'pcs-career', version: 1, career, shift: raw.format === 'pcs-career' ? sanitizeShift(raw.shift) : null };
};

const browserStorage = (): StorageLike => {
  try {
    const s = globalThis.localStorage;
    const probe = '__pcs_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return new MemoryStorage();
  }
};

export class SaveSystem {
  /** Last problem reading the save (shown in the menu), or null. */
  lastError: string | null = null;

  constructor(
    readonly storage: StorageLike = browserStorage(),
    readonly key = SAVE_KEY,
  ) {}

  exists(): boolean {
    return this.load() !== null;
  }

  load(): SaveFile | null {
    let text: string | null;
    try {
      text = this.storage.getItem(this.key);
    } catch {
      this.lastError = 'Local storage is not available';
      return null;
    }
    if (text === null) return null;
    const file = parseSave(text);
    if (!file) {
      // Keep the unreadable save aside rather than overwriting it.
      this.lastError = 'The saved career could not be read; it was kept as a backup';
      try {
        this.storage.setItem(`${this.key}.unreadable`, text);
        this.storage.removeItem(this.key);
      } catch {
        /* nothing more we can do */
      }
      return null;
    }
    this.lastError = null;
    return file;
  }

  save(career: CareerState, shift: ShiftRecord | null = null): boolean {
    const file: SaveFile = { format: 'pcs-career', version: 1, career, shift };
    try {
      this.storage.setItem(this.key, JSON.stringify(file));
      this.lastError = null;
      return true;
    } catch {
      this.lastError = 'Could not write the save (storage full or blocked)';
      return false;
    }
  }

  clear(): void {
    try {
      this.storage.removeItem(this.key);
    } catch {
      /* ignore */
    }
  }

  /** A save as text the player can copy elsewhere. */
  exportText(): string | null {
    const f = this.load();
    return f ? JSON.stringify(f) : null;
  }

  /** Replace the save with exported text; returns false if it is not a valid save. */
  importText(text: string): boolean {
    const f = parseSave(text.trim());
    if (!f) return false;
    return this.save(f.career, f.shift);
  }
}
