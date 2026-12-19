import type { CraneConfig } from '../crane/CraneConfig';
import type { OperationsRecord } from '../cargo/ShipOperations';
import {
  buildCraneConfig,
  CRANE_MODELS,
  UPGRADES,
  getModel,
  STARTING_BALANCE,
  STARTING_CRANE,
  tierPrice,
  purchasableTiers,
  UPGRADE_CATEGORIES,
  type FittedUpgrades,
  type UpgradeCategoryId,
} from './CraneCatalogue';
import { ECONOMY, type LedgerEntry } from './ShiftLedger';
import { usd } from './money';
import { DEFAULT_DIFFICULTY, getDifficulty, type DifficultyId } from '../difficulty/Difficulty';

/** The operator's career: money, equipment, setup and a permanent safety record. */
/** The career's difficulty level (crane assists, wind on the load and pay rate). */
export type CareerDifficulty = DifficultyId;
export type CareerMode = 'campaign' | 'free';

export interface FreePlayConfig {
  craneId: string;
  /** Installed anti-sway level, 0 (manual) through 4 (precision). */
  swayAmount: number;
  weather: string;
  shipTypes: string[];
}

export interface CareerFine {
  id: string;
  violationId: number;
  kind: string;
  reason: string;
  /** Original charge, USD. */
  baseAmount: number;
  /** Current charge, USD. It becomes 3× baseAmount after an ignored fine expires. */
  amount: number;
  /** Unix time in milliseconds; keeping real time lets an ignored fine age while the game is closed. */
  issuedAt: number;
  dueAt: number | null;
  ignoredAt: number | null;
  paidAt: number | null;
  escalatedAt: number | null;
  status: 'pending' | 'ignored' | 'paid' | 'escalated';
  /** A permanent mark reduces future pay; paid and merely ignored tickets do not create one. */
  permanent: boolean;
  containerId: string | null;
}

export interface CareerRecord {
  ignoredFines: number;
  escalatedFines: number;
  paidFines: number;
  permanentMarks: number;
}

export interface CareerSetup {
  name: string;
  difficulty: CareerDifficulty;
  portId: string;
  mode: CareerMode;
  freePlay: FreePlayConfig;
  guidedTour: boolean;
}

export interface CareerState {
  version: 1;
  createdAt: string;
  updatedAt: string;
  /** Player-facing career name. */
  name: string;
  difficulty: CareerDifficulty;
  /** Port code from vessels.json (XAPA is Port Arden). */
  portId: string;
  mode: CareerMode;
  freePlay: FreePlayConfig;
  balance: number;
  activeCraneId: string;
  cranes: OwnedCrane[];
  stats: CareerStats;
  fines: CareerFine[];
  careerRecord: CareerRecord;
  /** Set once any developer cheat has been used on this career. */
  cheated?: boolean;
}

export interface OwnedCrane {
  craneId: string;
  /** Fitted tier per upgrade category (0 = factory). */
  upgrades: FittedUpgrades;
  acquiredAt: string;
}

export interface CareerStats {
  containersMoved: number;
  discharged: number;
  loaded: number;
  shipsUnloaded: number;
  shipsLoaded: number;
  /** Completed port calls, counted once even when a ship was both loaded and unloaded. */
  shipsCompleted: number;
  turnarounds: number;
  /** Gross pay, USD. */
  totalEarnings: number;
  /** Damage, dropped-container and collision charges, USD. */
  damageCosts: number;
  /** Safety fines and overload charges, USD. */
  fines: number;
  /** Equipment bought, USD. */
  spent: number;
  safetyViolations: number;
  collisions: number;
  damagedContainers: number;
  overloads: number;
  /** Time at the controls, s. */
  operatingSeconds: number;
  shifts: number;
  /** Moves whose landing error was measured, those within the good tolerance, and the summed error, m. */
  measuredMoves: number;
  accurateMoves: number;
  landingErrorSum: number;
  bestMovesPerHour: number;
}

export const emptyStats = (): CareerStats => ({
  containersMoved: 0,
  discharged: 0,
  loaded: 0,
  shipsUnloaded: 0,
  shipsLoaded: 0,
  shipsCompleted: 0,
  turnarounds: 0,
  totalEarnings: 0,
  damageCosts: 0,
  fines: 0,
  spent: 0,
  safetyViolations: 0,
  collisions: 0,
  damagedContainers: 0,
  overloads: 0,
  operatingSeconds: 0,
  shifts: 0,
  measuredMoves: 0,
  accurateMoves: 0,
  landingErrorSum: 0,
  bestMovesPerHour: 0,
});

export const emptyCareerRecord = (): CareerRecord => ({ ignoredFines: 0, escalatedFines: 0, paidFines: 0, permanentMarks: 0 });

export const DEFAULT_FREE_PLAY: FreePlayConfig = {
  craneId: STARTING_CRANE,
  swayAmount: 0,
  weather: 'dynamic',
  shipTypes: ['coastal-feeder', 'regional-carrier'],
};

export const DEFAULT_CAREER_SETUP: CareerSetup = {
  name: 'New Career',
  difficulty: DEFAULT_DIFFICULTY,
  portId: 'XAPA',
  mode: 'campaign',
  freePlay: DEFAULT_FREE_PLAY,
  guidedTour: false,
};

export const newCareer = (now = new Date()): CareerState => ({
  version: 1,
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  name: DEFAULT_CAREER_SETUP.name,
  difficulty: DEFAULT_CAREER_SETUP.difficulty,
  portId: DEFAULT_CAREER_SETUP.portId,
  mode: DEFAULT_CAREER_SETUP.mode,
  freePlay: { ...DEFAULT_FREE_PLAY, shipTypes: [...DEFAULT_FREE_PLAY.shipTypes] },
  balance: STARTING_BALANCE,
  activeCraneId: STARTING_CRANE,
  cranes: [{ craneId: STARTING_CRANE, upgrades: {}, acquiredAt: now.toISOString() }],
  stats: emptyStats(),
  fines: [],
  careerRecord: emptyCareerRecord(),
});

/** Build a save from the New Career dialog without exposing free-play fields in campaign mode. */
export const careerFromSetup = (setup: CareerSetup, now = new Date()): CareerState => {
  const state = newCareer(now);
  const free = setup.mode === 'free';
  const craneId = free ? setup.freePlay.craneId : STARTING_CRANE;
  state.name = setup.name.trim() || 'New Career';
  state.difficulty = setup.difficulty;
  state.portId = setup.portId;
  state.mode = setup.mode;
  state.freePlay = {
    craneId,
    swayAmount: free ? Math.max(0, Math.min(4, Math.round(setup.freePlay.swayAmount))) : 0,
    weather: free ? setup.freePlay.weather : 'dynamic',
    shipTypes: free && setup.freePlay.shipTypes.length ? [...setup.freePlay.shipTypes] : [...DEFAULT_FREE_PLAY.shipTypes],
  };
  state.activeCraneId = craneId;
  state.cranes = [{ craneId, upgrades: {}, acquiredAt: now.toISOString() }];
  return state;
};

export type PurchaseResult = { ok: true; price: number } | { ok: false; reason: string };

/** Handling accuracy: share of measured moves set down within the good tolerance, 0..1 (null before any). */
export const handlingAccuracy = (s: CareerStats): number | null => (s.measuredMoves > 0 ? s.accurateMoves / s.measuredMoves : null);

export const FINE_IGNORE_GRACE_MS = 3 * 24 * 60 * 60 * 1000;
export const FINE_ESCALATION_MULTIPLIER = 3;
export const CAREER_RECORD_PAY_PENALTY_PER_MARK = 0.02;
export const CAREER_RECORD_PAY_PENALTY_CAP = 0.5;

export interface FineIssue {
  violationId: number;
  kind: string;
  reason: string;
  amount: number;
  containerId: string | null;
}
export interface FineDecision {
  fine: CareerFine;
  amount: number;
}

/**
 * The operator's career (spec §23.1, §25): money, the cranes they own and
 * what is fitted to each, lifetime statistics, and fine tickets. Pure state
 * and rules; persistence is the SaveSystem's job.
 */
export class CareerSystem {
  /** Bumped on every change (UI refresh, autosave). */
  version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(public state: CareerState = newCareer()) {
    // Older saves predate the setup and fine fields. Fill only those gaps.
    const fresh = newCareer();
    const stats = { ...emptyStats(), ...(state.stats ?? {}) };
    if (typeof state.stats?.shipsCompleted !== 'number' || !Number.isFinite(state.stats.shipsCompleted)) {
      stats.shipsCompleted = stats.turnarounds;
    }
    this.state = {
      ...fresh,
      ...state,
      freePlay: { ...fresh.freePlay, ...(state.freePlay ?? {}) },
      stats,
      fines: Array.isArray(state.fines) ? state.fines : [],
      careerRecord: { ...emptyCareerRecord(), ...(state.careerRecord ?? {}) },
    };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.state.updatedAt = new Date().toISOString();
    this.version++;
    for (const l of this.listeners) l();
  }

  get balance(): number {
    return this.state.balance;
  }

  /** Difficulty and permanent record marks both affect positive pay, never penalties. */
  get payMultiplier(): number {
    const difficulty = getDifficulty(this.state.difficulty).payScale;
    const markPenalty = Math.min(CAREER_RECORD_PAY_PENALTY_CAP, this.state.careerRecord.permanentMarks * CAREER_RECORD_PAY_PENALTY_PER_MARK);
    return difficulty * (1 - markPenalty);
  }

  get fineTickets(): CareerFine[] {
    return this.state.fines.filter((f) => f.status === 'pending').sort((a, b) => a.issuedAt - b.issuedAt);
  }

  get recordPayPenalty(): number {
    return Math.min(CAREER_RECORD_PAY_PENALTY_CAP, this.state.careerRecord.permanentMarks * CAREER_RECORD_PAY_PENALTY_PER_MARK);
  }

  owned(craneId: string): OwnedCrane | undefined {
    return this.state.cranes.find((c) => c.craneId === craneId);
  }

  get activeCrane(): OwnedCrane {
    return this.owned(this.state.activeCraneId) ?? this.state.cranes[0];
  }

  /** The crane the physics runs for the active crane, with its upgrades fitted. */
  craneConfig(craneId = this.state.activeCraneId): CraneConfig {
    const owned = this.owned(craneId);
    if (!owned) throw new Error(`Crane not owned: ${craneId}`);
    return buildCraneConfig(craneId, owned.upgrades);
  }

  // ---------------------------------------------------------------------------
  // Fine tickets
  // ---------------------------------------------------------------------------

  /** A fine is assessed but not charged until the player pays it. */
  issueFine(issue: FineIssue, now = Date.now()): CareerFine {
    const duplicate = this.state.fines.find((f) => f.violationId === issue.violationId && f.issuedAt === now);
    if (duplicate) return duplicate;
    const fine: CareerFine = {
      id: `fine-${now.toString(36)}-${this.state.fines.length + 1}`,
      violationId: issue.violationId,
      kind: issue.kind,
      reason: issue.reason,
      baseAmount: Math.max(0, Math.round(issue.amount)),
      amount: Math.max(0, Math.round(issue.amount)),
      issuedAt: now,
      dueAt: null,
      ignoredAt: null,
      paidAt: null,
      escalatedAt: null,
      status: 'pending',
      permanent: false,
      containerId: issue.containerId,
    };
    this.state.fines.push(fine);
    this.changed();
    return fine;
  }

  private chargeFine(fine: CareerFine): void {
    this.state.balance -= fine.amount;
    this.state.stats.fines += fine.amount;
  }

  /** Pay the displayed ticket now; this clears it without a permanent record mark. */
  payFine(id: string, now = Date.now()): FineDecision | null {
    const fine = this.state.fines.find((f) => f.id === id && f.status === 'pending');
    if (!fine) return null;
    fine.status = 'paid';
    fine.paidAt = now;
    this.state.careerRecord.paidFines++;
    this.chargeFine(fine);
    this.changed();
    return { fine, amount: fine.amount };
  }

  /** Ignore the ticket. After three days it automatically triples and leaves a permanent mark. */
  ignoreFine(id: string, now = Date.now()): FineDecision | null {
    const fine = this.state.fines.find((f) => f.id === id && f.status === 'pending');
    if (!fine) return null;
    fine.status = 'ignored';
    fine.ignoredAt = now;
    fine.dueAt = now + FINE_IGNORE_GRACE_MS;
    this.state.careerRecord.ignoredFines++;
    this.changed();
    return { fine, amount: fine.amount };
  }

  /** Age ignored tickets. Returns each newly escalated fine so the shift ledger can book it once. */
  updateFines(now = Date.now()): FineDecision[] {
    const due: FineDecision[] = [];
    for (const fine of this.state.fines) {
      if (fine.status !== 'ignored') continue;
      const dueAt = fine.dueAt ?? (fine.ignoredAt === null ? null : fine.ignoredAt + FINE_IGNORE_GRACE_MS);
      if (dueAt === null || now < dueAt) continue;
      fine.dueAt = dueAt;
      fine.amount = Math.round(fine.baseAmount * FINE_ESCALATION_MULTIPLIER);
      fine.status = 'escalated';
      fine.escalatedAt = now;
      fine.permanent = true;
      this.state.careerRecord.escalatedFines++;
      this.state.careerRecord.permanentMarks++;
      this.chargeFine(fine);
      due.push({ fine, amount: fine.amount });
    }
    if (due.length) this.changed();
    return due;
  }

  // ---------------------------------------------------------------------------
  // Purchases
  // ---------------------------------------------------------------------------

  checkCranePurchase(craneId: string): PurchaseResult {
    const model = getModel(craneId);
    if (this.owned(craneId)) return { ok: false, reason: 'Already owned' };
    if (this.state.balance < model.price) return { ok: false, reason: `Need ${usd(model.price - this.state.balance)} more` };
    return { ok: true, price: model.price };
  }

  buyCrane(craneId: string): PurchaseResult {
    const r = this.checkCranePurchase(craneId);
    if (!r.ok) return r;
    this.state.balance -= r.price;
    this.state.stats.spent += r.price;
    this.state.cranes.push({ craneId, upgrades: {}, acquiredAt: new Date().toISOString() });
    this.state.activeCraneId = craneId;
    this.changed();
    return r;
  }

  setActiveCrane(craneId: string): boolean {
    if (!this.owned(craneId) || this.state.activeCraneId === craneId) return false;
    this.state.activeCraneId = craneId;
    this.changed();
    return true;
  }

  fittedTier(craneId: string, category: UpgradeCategoryId): number {
    return this.owned(craneId)?.upgrades[category] ?? 0;
  }

  /** Can the next available tier of a category be fitted to an owned crane? Tiers are bought in order. */
  checkUpgrade(craneId: string, category: UpgradeCategoryId): PurchaseResult & { tier?: number } {
    const owned = this.owned(craneId);
    if (!owned) return { ok: false, reason: 'Crane not owned' };
    const fitted = owned.upgrades[category] ?? 0;
    // Factory-fit tiers and tiers above the model's drive/sensor limit are not
    // offered at all. In particular, old cranes simply have fewer anti-sway upgrades.
    const tier = purchasableTiers(craneId, category).find((candidate) => candidate > fitted);
    if (tier === undefined) return { ok: false, reason: 'Fully upgraded' };
    const price = tierPrice(getModel(craneId), category, tier);
    if (this.state.balance < price) return { ok: false, reason: `Need ${usd(price - this.state.balance)} more`, tier };
    return { ok: true, price, tier };
  }

  buyUpgrade(craneId: string, category: UpgradeCategoryId): PurchaseResult & { tier?: number } {
    const r = this.checkUpgrade(craneId, category);
    if (!r.ok) return r;
    const owned = this.owned(craneId)!;
    owned.upgrades[category] = r.tier;
    this.state.balance -= r.price;
    this.state.stats.spent += r.price;
    this.changed();
    return r;
  }

  // ---------------------------------------------------------------------------
  // Developer cheats (debug menu). They never touch earnings or spending stats.
  // ---------------------------------------------------------------------------

  cheatAddMoney(amount: number): void {
    this.state.balance = Math.round(this.state.balance + amount);
    this.state.cheated = true;
    this.changed();
  }

  setBalance(amount: number): void {
    this.state.balance = Math.round(amount);
    this.state.cheated = true;
    this.changed();
  }

  cheatUnlockCranes(): void {
    for (const m of CRANE_MODELS) {
      if (!this.owned(m.craneId)) this.state.cranes.push({ craneId: m.craneId, upgrades: {}, acquiredAt: new Date().toISOString() });
    }
    this.state.cheated = true;
    this.changed();
  }

  cheatMaxUpgrades(craneId = this.state.activeCraneId): void {
    const owned = this.owned(craneId);
    if (!owned) return;
    for (const c of UPGRADES) owned.upgrades[c.id] = c.tiers.length;
    this.state.cheated = true;
    this.changed();
  }

  cheatClearUpgrades(craneId = this.state.activeCraneId): void {
    const owned = this.owned(craneId);
    if (!owned) return;
    owned.upgrades = {};
    this.state.cheated = true;
    this.changed();
  }

  // ---------------------------------------------------------------------------
  // Shift results
  // ---------------------------------------------------------------------------

  /** Bank a ledger entry: pay in, charges out. */
  bank(entries: LedgerEntry[]): void {
    if (!entries.length) return;
    const s = this.state.stats;
    for (const e of entries) {
      this.state.balance += e.amount;
      if (e.amount > 0) s.totalEarnings += e.amount;
      else if (e.kind === 'DAMAGE' || e.kind === 'COLLISION') s.damageCosts -= e.amount;
      else s.fines -= e.amount;
    }
    this.changed();
  }

  /** Count what a CMS record says about the operator's work. */
  observe(r: OperationsRecord): void {
    const s = this.state.stats;
    switch (r.type) {
      case 'MOVE':
        s.containersMoved++;
        if (r.direction === 'IMPORT') s.discharged++;
        else s.loaded++;
        if (r.landingError !== null) {
          s.measuredMoves++;
          s.landingErrorSum += r.landingError;
          if (r.landingError <= ECONOMY.accuracy.goodWithin) s.accurateMoves++;
        }
        break;
      case 'DAMAGE':
        s.damagedContainers++;
        break;
      case 'COLLISION':
        s.collisions++;
        break;
      case 'VIOLATION':
        s.safetyViolations++;
        break;
      case 'OVERLOAD':
        s.overloads++;
        break;
      case 'CALL_COMPLETE': {
        const st = r.report.stats;
        if (st.discharged > 0) s.shipsUnloaded++;
        if (st.loaded > 0) s.shipsLoaded++;
        if (r.report.ok) {
          s.turnarounds++;
          if (st.discharged + st.loaded > 0) s.shipsCompleted++;
        }
        s.bestMovesPerHour = Math.max(s.bestMovesPerHour, st.movesPerHour);
        break;
      }
    }
    this.changed();
  }

  addOperatingTime(seconds: number): void {
    if (!(seconds > 0)) return;
    this.state.stats.operatingSeconds += seconds;
    this.version++;
  }

  startShift(): void {
    this.state.stats.shifts++;
    this.changed();
  }
}

/** Every category, for UI iteration. */
export { UPGRADE_CATEGORIES, CRANE_MODELS };
