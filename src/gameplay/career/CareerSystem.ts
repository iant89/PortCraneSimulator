import type { CraneConfig } from '../crane/CraneConfig';
import type { OperationsRecord } from '../cargo/ShipOperations';
import {
  buildCraneConfig,
  CRANE_MODELS,
  UPGRADES,
  getCategory,
  getModel,
  STARTING_BALANCE,
  STARTING_CRANE,
  tierBlocked,
  tierPrice,
  tierRedundant,
  UPGRADE_CATEGORIES,
  type FittedUpgrades,
  type UpgradeCategoryId,
} from './CraneCatalogue';
import { ECONOMY, type LedgerEntry } from './ShiftLedger';

/**
 * The operator's career (spec §23.1, §25): money, the cranes they own and
 * what is fitted to each, and lifetime statistics. Pure state and rules;
 * persistence is the SaveSystem's job and the shift's pay comes from the
 * ShiftLedger.
 */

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
  turnarounds: number;
  /** Gross pay, cr. */
  totalEarnings: number;
  /** Damage, dropped-container and collision charges, cr. */
  damageCosts: number;
  /** Safety fines and overload charges, cr. */
  fines: number;
  /** Equipment bought, cr. */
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

export interface CareerState {
  version: 1;
  createdAt: string;
  updatedAt: string;
  balance: number;
  activeCraneId: string;
  cranes: OwnedCrane[];
  stats: CareerStats;
  /** Set once any developer cheat has been used on this career. */
  cheated?: boolean;
}

export const emptyStats = (): CareerStats => ({
  containersMoved: 0,
  discharged: 0,
  loaded: 0,
  shipsUnloaded: 0,
  shipsLoaded: 0,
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

export const newCareer = (now = new Date()): CareerState => ({
  version: 1,
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  balance: STARTING_BALANCE,
  activeCraneId: STARTING_CRANE,
  cranes: [{ craneId: STARTING_CRANE, upgrades: {}, acquiredAt: now.toISOString() }],
  stats: emptyStats(),
});

export type PurchaseResult = { ok: true; price: number } | { ok: false; reason: string };

/** Handling accuracy: share of measured moves set down within the good tolerance, 0..1 (null before any). */
export const handlingAccuracy = (s: CareerStats): number | null => (s.measuredMoves > 0 ? s.accurateMoves / s.measuredMoves : null);

export class CareerSystem {
  /** Bumped on every change (UI refresh, autosave). */
  version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(public state: CareerState = newCareer()) {}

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
  // Purchases
  // ---------------------------------------------------------------------------

  checkCranePurchase(craneId: string): PurchaseResult {
    const model = getModel(craneId);
    if (this.owned(craneId)) return { ok: false, reason: 'Already owned' };
    if (this.state.balance < model.price) return { ok: false, reason: `Need ${(model.price - this.state.balance).toLocaleString('en-GB')} cr more` };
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

  /** Can the next tier of a category be fitted to an owned crane? Tiers are bought in order. */
  checkUpgrade(craneId: string, category: UpgradeCategoryId): PurchaseResult & { tier?: number } {
    const owned = this.owned(craneId);
    if (!owned) return { ok: false, reason: 'Crane not owned' };
    const cat = getCategory(category);
    let tier = (owned.upgrades[category] ?? 0) + 1;
    // Skip tiers the factory fit already covers (nothing to buy there).
    while (tier <= cat.tiers.length && !tierBlocked(craneId, category, tier) && tierRedundant(craneId, category, tier)) tier++;
    if (tier > cat.tiers.length) return { ok: false, reason: 'Fully upgraded' };
    const blocked = tierBlocked(craneId, category, tier);
    if (blocked) return { ok: false, reason: blocked, tier };
    const price = tierPrice(getModel(craneId), category, tier);
    if (this.state.balance < price) return { ok: false, reason: `Need ${(price - this.state.balance).toLocaleString('en-GB')} cr more`, tier };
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
  // Developer cheats (debug menu). They never touch the earnings or spending
  // stats, and the career is flagged so a saved game shows it was cheated.
  // ---------------------------------------------------------------------------

  /** Add (or take away, if negative) credits. */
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

  /** Own every crane model (the active crane is unchanged). */
  cheatUnlockCranes(): void {
    for (const m of CRANE_MODELS) {
      if (!this.owned(m.craneId)) this.state.cranes.push({ craneId: m.craneId, upgrades: {}, acquiredAt: new Date().toISOString() });
    }
    this.state.cheated = true;
    this.changed();
  }

  /** Fit the top tier of every upgrade category (bypasses prices and ordering, not the model's limits). */
  cheatMaxUpgrades(craneId = this.state.activeCraneId): void {
    const owned = this.owned(craneId);
    if (!owned) return;
    for (const c of UPGRADES) owned.upgrades[c.id] = c.tiers.length;
    this.state.cheated = true;
    this.changed();
  }

  /** Remove every fitted upgrade from a crane. */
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
        if (r.report.ok) s.turnarounds++;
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
