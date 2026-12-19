import { canonicalCraneId, CRANE_MODELS, getCategory, STARTING_CRANE, UPGRADE_CATEGORIES, type FittedUpgrades } from './CraneCatalogue';
import { emptyStats, newCareer, type CareerDifficulty, type CareerMode, type CareerFine, type CareerRecord, type CareerState, type CareerStats, type OwnedCrane } from './CareerSystem';
import type { CallProgress } from '../cargo/ShipOperations';
import type { LedgerEntry, LedgerKind, LedgerTotals } from './ShiftLedger';
import { DEFAULT_DIFFICULTY, isDifficultyId } from '../difficulty/Difficulty';
import { VIOLATION_LABEL, type SafetyViolationKind } from '../safety/SafetySystem';
import vesselData from '../data/vessels.json';

/**
 * Persistent local saves. The original single-slot API remains available for
 * old callers; the game uses the slot library for multiple named careers.
 * Loading never trusts stored data: every field is checked and clamped.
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

/** The shift being worked when the game was last saved. */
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
  /** Heaviest gross mass the cargo was generated for (the crane's rating then). */
  maxGrossMass?: number;
  /** Where the unfinished call had got to; absent once it is complete. */
  progress?: CallProgress | null;
  /** The shift's pay slip so far. */
  ledger?: { totals: Partial<LedgerTotals>; entries: LedgerEntry[] } | null;
}

/** A saved shift that can be picked up where it was left (an unfinished port call). */
export const isResumable = (s: ShiftRecord | null | undefined): s is ShiftRecord & { progress: CallProgress } => !!s && !s.complete && !!s.progress;

export interface SaveFile {
  format: 'pcs-career';
  version: 1;
  career: CareerState;
  shift: ShiftRecord | null;
}

export interface SaveSummary {
  id: string;
  savedAt: string;
  career: CareerState;
  shift: ShiftRecord | null;
}

interface SaveSlot {
  id: string;
  savedAt: string;
  file: SaveFile;
}

export const SAVE_KEY = 'pcs.career.v1';
export const SAVES_KEY = 'pcs.saves.v1';

const num = (v: unknown, fallback = 0, min = -Infinity, max = Infinity): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const str = (v: unknown, fallback: string): string => (typeof v === 'string' && v.length < 200 ? v : fallback);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const knownCranes = new Set(CRANE_MODELS.map((m) => m.craneId));
const knownPorts = new Set(vesselData.ports.map((p) => p.code));
const knownShips = new Set(vesselData.classes.map((v) => v.id));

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
  // Older saves had separate loaded/unloaded counters but no single completed-
  // ship counter. Their successful turnarounds are the best legacy equivalent.
  if (typeof raw.shipsCompleted !== 'number' || !Number.isFinite(raw.shipsCompleted)) s.shipsCompleted = s.turnarounds;
  s.accurateMoves = Math.min(s.accurateMoves, s.measuredMoves);
  return s;
};

const sanitizeRecord = (raw: unknown): CareerRecord => {
  const fresh = { ignoredFines: 0, escalatedFines: 0, paidFines: 0, permanentMarks: 0 };
  if (!isObj(raw)) return fresh;
  for (const k of Object.keys(fresh) as Array<keyof CareerRecord>) fresh[k] = Math.floor(num(raw[k], 0, 0));
  fresh.permanentMarks = Math.max(fresh.permanentMarks, fresh.escalatedFines);
  return fresh;
};

const sanitizeFines = (raw: unknown): CareerFine[] => {
  if (!Array.isArray(raw)) return [];
  const out: CareerFine[] = [];
  const statuses = new Set<CareerFine['status']>(['pending', 'ignored', 'paid', 'escalated']);
  for (const value of raw.slice(0, 1000)) {
    if (!isObj(value)) continue;
    const baseAmount = Math.round(num(value.baseAmount, num(value.amount, 0, 0, 1e9), 0, 1e9));
    const status = typeof value.status === 'string' && statuses.has(value.status as CareerFine['status']) ? (value.status as CareerFine['status']) : 'pending';
    const issuedAt = num(value.issuedAt, Date.now(), 0);
    const fine: CareerFine = {
      id: str(value.id, `fine-${out.length + 1}`),
      violationId: Math.floor(num(value.violationId, out.length + 1, 0)),
      kind: str(value.kind, 'SAFETY'),
      reason: str(value.reason, 'Safety violation'),
      baseAmount,
      amount: status === 'escalated' ? baseAmount * 3 : Math.round(num(value.amount, baseAmount, 0, 1e9)),
      issuedAt,
      dueAt: typeof value.dueAt === 'number' && Number.isFinite(value.dueAt) ? value.dueAt : null,
      ignoredAt: typeof value.ignoredAt === 'number' && Number.isFinite(value.ignoredAt) ? value.ignoredAt : null,
      paidAt: typeof value.paidAt === 'number' && Number.isFinite(value.paidAt) ? value.paidAt : null,
      escalatedAt: typeof value.escalatedAt === 'number' && Number.isFinite(value.escalatedAt) ? value.escalatedAt : null,
      status,
      permanent: status === 'escalated' ? true : value.permanent === true,
      containerId: typeof value.containerId === 'string' && value.containerId.length < 40 ? value.containerId : null,
    };
    out.push(fine);
  }
  return out;
};

/** Turn whatever was stored into a valid career, or null when it is not a career at all. */
export const sanitizeCareer = (raw: unknown): CareerState | null => {
  if (!isObj(raw) || !Array.isArray(raw.cranes)) return null;
  const fresh = newCareer();
  const cranes: OwnedCrane[] = [];
  for (const c of raw.cranes) {
    if (!isObj(c) || typeof c.craneId !== 'string') continue;
    const craneId = canonicalCraneId(c.craneId);
    if (!knownCranes.has(craneId) || cranes.some((x) => x.craneId === craneId)) continue;
    cranes.push({ craneId, upgrades: sanitizeUpgrades(c.upgrades), acquiredAt: str(c.acquiredAt, fresh.createdAt) });
  }
  // The starting crane can never be lost.
  if (!cranes.some((c) => c.craneId === STARTING_CRANE)) cranes.unshift({ craneId: STARTING_CRANE, upgrades: {}, acquiredAt: fresh.createdAt });
  const activeId = typeof raw.activeCraneId === 'string' ? canonicalCraneId(raw.activeCraneId) : '';
  const active = cranes.some((c) => c.craneId === activeId) ? activeId : cranes[0].craneId;
  // Careers made before the four difficulty levels saved 'normal': that is Medium now.
  const difficulty: CareerDifficulty = isDifficultyId(raw.difficulty) ? raw.difficulty : DEFAULT_DIFFICULTY;
  const mode: CareerMode = raw.mode === 'free' ? 'free' : 'campaign';
  const freeRaw = isObj(raw.freePlay) ? raw.freePlay : {};
  const freeCrane = typeof freeRaw.craneId === 'string' ? canonicalCraneId(freeRaw.craneId) : fresh.freePlay.craneId;
  const shipTypes = Array.isArray(freeRaw.shipTypes)
    ? [...new Set(freeRaw.shipTypes.filter((x): x is string => typeof x === 'string' && knownShips.has(x)))].slice(0, 8)
    : [...fresh.freePlay.shipTypes];
  const fines = sanitizeFines(raw.fines);
  const careerRecord = sanitizeRecord(raw.careerRecord);
  careerRecord.escalatedFines = Math.max(careerRecord.escalatedFines, fines.filter((fine) => fine.status === 'escalated').length);
  careerRecord.permanentMarks = Math.max(careerRecord.permanentMarks, careerRecord.escalatedFines, fines.filter((fine) => fine.permanent).length);
  return {
    version: 1,
    createdAt: str(raw.createdAt, fresh.createdAt),
    updatedAt: str(raw.updatedAt, fresh.updatedAt),
    name: str(raw.name, fresh.name),
    difficulty,
    portId: typeof raw.portId === 'string' && knownPorts.has(raw.portId) ? raw.portId : fresh.portId,
    mode,
    freePlay: {
      craneId: knownCranes.has(freeCrane) ? freeCrane : fresh.freePlay.craneId,
      swayAmount: Math.floor(num(freeRaw.swayAmount, fresh.freePlay.swayAmount, 0, 4)),
      weather: str(freeRaw.weather, fresh.freePlay.weather),
      shipTypes: shipTypes.length ? shipTypes : [...fresh.freePlay.shipTypes],
    },
    balance: Math.round(num(raw.balance, fresh.balance, -1e9, 1e12)),
    activeCraneId: active,
    cranes,
    stats: sanitizeStats(raw.stats),
    fines,
    careerRecord,
    ...(raw.cheated === true ? { cheated: true } : {}),
  };
};

const MAX_ITEMS = 2000;
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS).filter(isObj) : []);
const id = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length < 40 ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const sanitizeProgress = (raw: unknown): CallProgress | null => {
  if (!isObj(raw)) return null;
  const tl = isObj(raw.timeline) ? raw.timeline : {};
  const ct = isObj(raw.counters) ? raw.counters : {};
  const out: CallProgress = {
    time: num(raw.time, 0, 0),
    timeline: { startedAt: num(tl.startedAt, 0, 0), dischargeDoneAt: numOrNull(tl.dischargeDoneAt), loadDoneAt: numOrNull(tl.loadDoneAt) },
    counters: { crewOrders: Math.floor(num(ct.crewOrders, 0, 0)), hatchCycles: Math.floor(num(ct.hatchCycles, 0, 0)), collisions: Math.floor(num(ct.collisions, 0, 0)) },
    discharged: [],
    loaded: [],
    damage: [],
    violations: [],
  };
  const seen = new Set<string>();
  for (const d of list(raw.discharged)) {
    const k = id(d.id);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.discharged.push({ id: k, at: num(d.at, 0, 0), quay: typeof d.quay === 'string' ? str(d.quay, '') : null });
  }
  for (const d of list(raw.loaded)) {
    const k = id(d.id);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.loaded.push({ id: k, at: num(d.at, 0, 0) });
  }
  for (const d of list(raw.damage)) {
    const k = id(d.id);
    if (k) out.damage.push({ id: k, worstImpactSpeed: num(d.worstImpactSpeed, 0, 0, 100), hardLandings: Math.floor(num(d.hardLandings, 0, 0, 1e4)), damaged: d.damaged === true });
  }
  for (const v of list(raw.violations)) {
    if (typeof v.kind !== 'string' || !(v.kind in VIOLATION_LABEL)) continue;
    out.violations.push({ kind: v.kind as SafetyViolationKind, time: num(v.time, 0, 0), text: str(v.text, ''), penalty: Math.round(num(v.penalty, 0, 0, 1e9)), warning: v.warning === true, containerId: id(v.containerId) });
  }
  return out;
};

const LEDGER_KINDS: readonly LedgerKind[] = ['MOVE', 'COMPLETION', 'PRODUCTIVITY', 'DAMAGE', 'COLLISION', 'OVERLOAD', 'FINE'];
const sanitizeLedger = (raw: unknown): ShiftRecord['ledger'] => {
  if (!isObj(raw)) return null;
  const totals: Partial<LedgerTotals> = {};
  if (isObj(raw.totals)) for (const [k, v] of Object.entries(raw.totals)) if (typeof v === 'number' && Number.isFinite(v)) (totals as Record<string, number>)[k] = v;
  const entries: LedgerEntry[] = [];
  for (const e of list(raw.entries)) {
    if (!LEDGER_KINDS.includes(e.kind as LedgerKind)) continue;
    entries.push({
      id: entries.length + 1,
      time: num(e.time, 0, 0),
      kind: e.kind as LedgerKind,
      label: str(e.label, ''),
      detail: Array.isArray(e.detail) ? e.detail.filter((x): x is string => typeof x === 'string').slice(0, 8).map((x) => x.slice(0, 200)) : [],
      amount: Math.round(num(e.amount, 0, -1e9, 1e9)),
      containerId: id(e.containerId),
    });
  }
  return { totals, entries };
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
    ...(typeof raw.maxGrossMass === 'number' ? { maxGrossMass: num(raw.maxGrossMass, 30000, 1000, 100000) } : {}),
    ...('progress' in raw ? { progress: raw.complete === true ? null : sanitizeProgress(raw.progress) } : {}),
    ...('ledger' in raw ? { ledger: sanitizeLedger(raw.ledger) } : {}),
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
  /** The library slot used by save/load when one is active. */
  private activeId: string | null = null;

  constructor(
    readonly storage: StorageLike = browserStorage(),
    readonly key = SAVE_KEY,
  ) {}

  get currentSaveId(): string | null {
    return this.activeId;
  }

  private readLibrary(): SaveSlot[] {
    let text: string | null = null;
    try {
      text = this.storage.getItem(SAVES_KEY);
    } catch {
      this.lastError = 'Local storage is not available';
      return [];
    }
    if (!text) return [];
    try {
      const raw: unknown = JSON.parse(text);
      if (!isObj(raw) || !Array.isArray(raw.slots)) return [];
      const slots: SaveSlot[] = [];
      for (const value of raw.slots.slice(0, 100)) {
        if (!isObj(value) || typeof value.id !== 'string') continue;
        const file = parseSave(JSON.stringify(value.file));
        if (!file) continue;
        slots.push({ id: value.id, savedAt: str(value.savedAt, file.career.updatedAt), file });
      }
      return slots;
    } catch {
      this.lastError = 'The save library could not be read';
      return [];
    }
  }

  private writeLibrary(slots: SaveSlot[]): boolean {
    try {
      this.storage.setItem(SAVES_KEY, JSON.stringify({ format: 'pcs-save-library', version: 1, slots }));
      this.lastError = null;
      return true;
    } catch {
      this.lastError = 'Could not write the save library (storage full or blocked)';
      return false;
    }
  }

  private newestFirst(slots: SaveSlot[]): SaveSlot[] {
    const time = (value: string) => {
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    return [...slots].sort((a, b) => time(b.savedAt) - time(a.savedAt) || b.file.career.updatedAt.localeCompare(a.file.career.updatedAt));
  }

  /** Migrate the old single save into the library once, then list newest first. */
  list(): SaveSummary[] {
    const slots = this.readLibrary();
    let legacyText: string | null = null;
    try {
      legacyText = this.storage.getItem(this.key);
    } catch {
      this.lastError = 'Local storage is not available';
    }
    if (legacyText) {
      const legacy = parseSave(legacyText);
      if (legacy) {
        let legacyId = 'legacy';
        let n = 2;
        while (slots.some((s) => s.id === legacyId)) legacyId = `legacy-${n++}`;
        slots.push({ id: legacyId, savedAt: legacy.shift?.savedAt ?? legacy.career.updatedAt, file: legacy });
        // Keep the original until the library copy has been written safely.
        if (this.writeLibrary(slots)) {
          try {
            this.storage.removeItem(this.key);
          } catch {
            /* the library copy is already safe */
          }
        }
      } else {
        // Preserve the unreadable original using the original load path.
        this.load();
      }
    }
    const ordered = this.newestFirst(slots);
    if (!this.activeId && ordered.length) this.activeId = ordered[0].id;
    return ordered.map((s) => ({ id: s.id, savedAt: s.savedAt, career: s.file.career, shift: s.file.shift }));
  }

  activate(id: string): boolean {
    if (!this.readLibrary().some((s) => s.id === id)) return false;
    this.activeId = id;
    return true;
  }

  /** Create a new independent career slot and make it active. */
  create(career: CareerState, shift: ShiftRecord | null = null): string {
    this.list();
    const slots = this.readLibrary();
    const stamp = Date.now().toString(36);
    let id = `career-${stamp}`;
    let n = 2;
    while (slots.some((s) => s.id === id)) id = `career-${stamp}-${n++}`;
    const file: SaveFile = { format: 'pcs-career', version: 1, career, shift };
    const savedAt = new Date().toISOString();
    slots.push({ id, savedAt, file });
    if (!this.writeLibrary(slots)) return '';
    this.activeId = id;
    return id;
  }

  exists(id?: string): boolean {
    return this.load(id) !== null;
  }

  load(id?: string): SaveFile | null {
    const slots = this.readLibrary();
    const target = id ?? (this.activeId && slots.some((s) => s.id === this.activeId) ? this.activeId : this.newestFirst(slots)[0]?.id);
    if (target) return slots.find((s) => s.id === target)?.file ?? null;
    let text: string | null = null;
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

  save(career: CareerState, shift: ShiftRecord | null = null, id?: string): boolean {
    const slots = this.readLibrary();
    const target = id ?? (this.activeId && slots.some((s) => s.id === this.activeId) ? this.activeId : this.newestFirst(slots)[0]?.id);
    if (target) {
      const file: SaveFile = { format: 'pcs-career', version: 1, career, shift };
      // A purchase or fine decision makes this slot the most recently used one,
      // even when its shift checkpoint has an older timestamp.
      const savedAt = new Date().toISOString();
      const index = slots.findIndex((s) => s.id === target);
      if (index >= 0) slots[index] = { ...slots[index], file, savedAt };
      else slots.push({ id: target, savedAt, file });
      return this.writeLibrary(slots);
    }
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

  delete(id?: string): boolean {
    const target = id ?? this.activeId;
    if (!target) {
      try {
        this.storage.removeItem(this.key);
        return true;
      } catch {
        return false;
      }
    }
    const slots = this.readLibrary();
    const next = slots.filter((s) => s.id !== target);
    if (next.length === slots.length) return false;
    if (!this.writeLibrary(next)) return false;
    if (this.activeId === target || !this.activeId) this.activeId = this.newestFirst(next)[0]?.id ?? null;
    return true;
  }

  clear(id?: string): void {
    this.delete(id);
  }

  /** A save as text the player can copy elsewhere. */
  exportText(id?: string): string | null {
    const f = this.load(id);
    return f ? JSON.stringify(f) : null;
  }

  /** Replace the active save (or the legacy save) with exported text. */
  importText(text: string, id?: string): boolean {
    const f = parseSave(text.trim());
    if (!f) return false;
    return this.save(f.career, f.shift, id);
  }
}
