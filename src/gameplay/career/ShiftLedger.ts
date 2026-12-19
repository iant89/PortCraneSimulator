import economyData from '../data/economy.json';
import type { ContainerSize } from '../cargo/ContainerTypes';
import type { OperationsRecord, ShipOperations } from '../cargo/ShipOperations';
import { usd } from './money';

/**
 * Pay and penalties for one shift (spec §23). The ledger turns the CMS's
 * records of the operator's work in USD: every finished move is paid
 * by size and weight, with bonuses for setting it down accurately and
 * gently; damage, collisions, overloads and safety fines are charged; a
 * completed port call pays a completion bonus and a productivity bonus.
 *
 * There is no time pressure anywhere: nothing is lost for working slowly,
 * a quick call only earns a little more at the end.
 */

export interface EconomyConfig {
  move: { base: Record<ContainerSize, number>; perTonne: number; hold: number };
  accuracy: { excellentWithin: number; goodWithin: number; excellentBonus: number; goodBonus: number };
  safe: { gentleLandingBelow: number; bonus: number };
  completion: { base: number; perMove: number; cleanBonus: number; failedChecksFactor: number };
  productivity: { targetMovesPerHour: number[]; minShare: number; perMoveAtTarget: number; maxShare: number };
  penalties: {
    damagedContainer: number;
    damagePerMps: number;
    droppedAbove: number;
    droppedContainer: number;
    collisionMin: number;
    collisionPerMps: number;
    collisionThreshold: number;
    overload: number;
  };
}

export const ECONOMY: EconomyConfig = economyData as unknown as EconomyConfig;

export type LedgerKind = 'MOVE' | 'COMPLETION' | 'PRODUCTIVITY' | 'DAMAGE' | 'COLLISION' | 'OVERLOAD' | 'FINE';

export interface LedgerEntry {
  id: number;
  /** Shift time, s. */
  time: number;
  kind: LedgerKind;
  /** Short operator-facing line, e.g. "MSCU 123456-7 · 40 ft · 24.1 t". */
  label: string;
  /** How the amount was made up. */
  detail: string[];
  /** US dollars, + earned / − charged. */
  amount: number;
  containerId: string | null;
}

export type Accuracy = 'EXCELLENT' | 'GOOD' | 'FAIR' | 'UNMEASURED';

export const accuracyOf = (error: number | null, e: EconomyConfig = ECONOMY): Accuracy =>
  error === null ? 'UNMEASURED' : error <= e.accuracy.excellentWithin ? 'EXCELLENT' : error <= e.accuracy.goodWithin ? 'GOOD' : 'FAIR';

export interface ShiftLedgerOptions {
  /** Career shifts use tickets instead of immediately charging safety fines. */
  fineTickets?: boolean;
  /** Positive pay is adjusted by difficulty and the career's permanent record. */
  payMultiplier?: () => number;
}

export interface LedgerTotals {
  earned: number;
  charged: number;
  net: number;
  moves: number;
  discharged: number;
  loaded: number;
  /** Moves whose landing error was measured, and how many were good or excellent. */
  measured: number;
  accurate: number;
  landingErrorSum: number;
  damaged: number;
  collisions: number;
  violations: number;
  overloads: number;
  damageCost: number;
  fines: number;
}

const emptyTotals = (): LedgerTotals => ({
  earned: 0,
  charged: 0,
  net: 0,
  moves: 0,
  discharged: 0,
  loaded: 0,
  measured: 0,
  accurate: 0,
  landingErrorSum: 0,
  damaged: 0,
  collisions: 0,
  violations: 0,
  overloads: 0,
  damageCost: 0,
  fines: 0,
});

export class ShiftLedger {
  readonly entries: LedgerEntry[] = [];
  readonly totals = emptyTotals();
  private nextId = 1;
  private readonly listeners = new Set<(entries: LedgerEntry[], record: OperationsRecord) => void>();
  private unbind: (() => void) | null = null;
  version = 0;

  /**
   * @param craneGeneration sets the productivity target (an old crane is not expected to be fast).
   * @param clock shift time for entries, s.
   */
  constructor(
    readonly craneGeneration: number,
    private readonly clock: () => number = () => 0,
    readonly economy: EconomyConfig = ECONOMY,
    private readonly options: ShiftLedgerOptions = {},
  ) {}

  /** Carry on a resumed shift's pay slip (from a save): the totals and the entries so far. */
  restore(totals: Partial<LedgerTotals>, entries: readonly LedgerEntry[]): void {
    for (const k of Object.keys(this.totals) as Array<keyof LedgerTotals>) {
      const v = totals[k];
      if (typeof v === 'number' && Number.isFinite(v)) this.totals[k] = v;
    }
    for (const e of entries) {
      this.entries.push({ ...e, id: this.nextId++ });
    }
    this.version++;
  }

  /** Listen to the CMS's records for a port call. */
  bind(ops: ShipOperations): this {
    this.unbind?.();
    this.unbind = ops.onRecord((r) => this.record(r));
    return this;
  }

  dispose(): void {
    this.unbind?.();
    this.unbind = null;
    this.listeners.clear();
  }

  /** Called for every record, with the entries it produced (none when it was not a money matter). */
  subscribe(listener: (entries: LedgerEntry[], record: OperationsRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Price a record, book it and tell the listeners. */
  record(r: OperationsRecord): LedgerEntry[] {
    const priced = this.price(r);
    const entries = (Array.isArray(priced) ? priced : [priced]).filter((x): x is LedgerEntry => x !== null);
    for (const entry of entries) {
      this.entries.push(entry);
      if (entry.amount >= 0) this.totals.earned += entry.amount;
      else this.totals.charged -= entry.amount;
    }
    this.totals.net = this.totals.earned - this.totals.charged;
    this.version++;
    for (const l of this.listeners) l(entries, r);
    return entries;
  }

  private entry(kind: LedgerKind, label: string, detail: string[], amount: number, containerId: string | null = null): LedgerEntry {
    const multiplier = amount > 0 ? this.options.payMultiplier?.() ?? 1 : 1;
    const adjusted = Math.round(amount * multiplier);
    const adjustedDetail = multiplier !== 1 && amount > 0 ? [...detail, `Career record and difficulty: ${Math.round(multiplier * 100)}% pay`] : detail;
    return { id: this.nextId++, time: this.clock(), kind, label, detail: adjustedDetail, amount: adjusted, containerId };
  }

  /**
   * Book a fine after the player pays it or its ignored ticket expires. The
   * career has already charged its balance; this only updates the shift slip.
   */
  bookFine(fine: { reason: string; amount: number; containerId?: string | null }): LedgerEntry {
    const entry = this.entry('FINE', `Safety fine: ${fine.reason}`, ['Fine ticket settled'], -fine.amount, fine.containerId ?? null);
    this.entries.push(entry);
    this.totals.charged += fine.amount;
    this.totals.fines += fine.amount;
    this.totals.net = this.totals.earned - this.totals.charged;
    this.version++;
    return entry;
  }

  private price(r: OperationsRecord): LedgerEntry | null | LedgerEntry[] {
    const e = this.economy;
    const t = this.totals;
    switch (r.type) {
      case 'MOVE': {
        t.moves++;
        if (r.direction === 'IMPORT') t.discharged++;
        else t.loaded++;
        const tonnes = r.grossMass / 1000;
        const base = e.move.base[r.size] + e.move.perTonne * tonnes + (r.to === 'HOLD' ? e.move.hold : 0);
        const detail = [`${r.size.replace('ft', ' ft')} · ${tonnes.toFixed(1)} t${r.to === 'HOLD' ? ' · hold cell' : ''}: ${usd(base)}`];
        let amount = base;
        const acc = accuracyOf(r.landingError, e);
        if (r.landingError !== null) {
          t.measured++;
          t.landingErrorSum += r.landingError;
          if (acc !== 'FAIR') t.accurate++;
        }
        const cm = r.landingError === null ? '' : ` (${Math.round(r.landingError * 100)} cm)`;
        if (acc === 'EXCELLENT') {
          amount += base * e.accuracy.excellentBonus;
          detail.push(`Excellent alignment${cm}: +${usd(base * e.accuracy.excellentBonus)}`);
        } else if (acc === 'GOOD') {
          amount += base * e.accuracy.goodBonus;
          detail.push(`Good alignment${cm}: +${usd(base * e.accuracy.goodBonus)}`);
        } else if (acc === 'FAIR') detail.push(`Alignment${cm}: no bonus`);
        if (r.collisions === 0 && r.landingSpeed < e.safe.gentleLandingBelow) {
          amount += base * e.safe.bonus;
          detail.push(`Safe, gentle handling: +${usd(base * e.safe.bonus)}`);
        } else if (r.collisions > 0) detail.push(`${r.collisions} contact${r.collisions > 1 ? 's' : ''} on the way: no safe-handling bonus`);
        else detail.push(`Landed at ${r.landingSpeed.toFixed(2)} m/s: no safe-handling bonus`);
        return this.entry('MOVE', `${r.containerId} ${r.direction === 'IMPORT' ? 'discharged' : 'loaded'}`, detail, amount, r.containerId);
      }
      case 'DAMAGE': {
        t.damaged++;
        const p = e.penalties;
        const dropped = r.impactSpeed > p.droppedAbove;
        const amount = dropped ? p.droppedContainer : p.damagedContainer + p.damagePerMps * Math.max(0, r.impactSpeed - 0.8);
        t.damageCost += amount;
        const what = dropped ? 'Container dropped' : r.cause === 'LANDING' ? 'Hard landing damage' : 'Collision damage';
        return this.entry('DAMAGE', `${what}: ${r.containerId}`, [`Impact ${r.impactSpeed.toFixed(2)} m/s`, dropped ? 'Cargo claim and inspection' : 'Repair and survey'], -amount, r.containerId);
      }
      case 'COLLISION': {
        t.collisions++;
        const p = e.penalties;
        if (r.impactSpeed < p.collisionThreshold) return null;
        const amount = p.collisionMin + p.collisionPerMps * r.impactSpeed;
        t.damageCost += amount;
        return this.entry('COLLISION', `Collision${r.hit ? ` with ${r.hit}` : ''}`, [`Side impact ${r.impactSpeed.toFixed(2)} m/s`], -amount, r.containerId);
      }
      case 'OVERLOAD':
        t.overloads++;
        return this.entry('OVERLOAD', 'Overload trip: improper lift', ['Hoist overload protection tripped', 'Load exceeds safe working load'], -e.penalties.overload, r.containerId);
      case 'VIOLATION': {
        t.violations++;
        const v = r.violation;
        if (v.penalty <= 0) return null;
        // CareerSession turns this record into a pending ticket. Direct ledger
        // users retain the original immediate-charge behavior for compatibility.
        if (this.options.fineTickets) return null;
        t.fines += v.penalty;
        return this.entry('FINE', `Safety fine: ${v.text}`, [`${v.kind.replace(/_/g, ' ').toLowerCase()}`], -v.penalty, v.containerId);
      }
      case 'CALL_COMPLETE':
        return this.completion(r.report);
    }
  }

  /** Completion bonus plus, booked separately, the productivity bonus. */
  private completion(report: Extract<OperationsRecord, { type: 'CALL_COMPLETE' }>['report']): LedgerEntry[] {
    const e = this.economy;
    const s = report.stats;
    const moves = s.discharged + s.loaded;
    const base = e.completion.base + e.completion.perMove * moves;
    const clean = s.damaged === 0 && s.collisions === 0 && s.safetyFines === 0;
    const detail = [`${report.vessel}: ${moves} moves · ${usd(base)}`];
    let amount = base;
    if (clean) {
      amount += base * e.completion.cleanBonus;
      detail.push(`Clean call (no damage, contacts or fines): +${usd(base * e.completion.cleanBonus)}`);
    }
    if (!report.ok) {
      amount *= e.completion.failedChecksFactor;
      detail.push(`Turnaround checks failed: paid ${Math.round(e.completion.failedChecksFactor * 100)}%`);
    }
    const out = [this.entry('COMPLETION', `Port call complete: ${report.vessel}`, detail, amount)];
    // Productivity: only ever a bonus, never a deduction (no time pressure, spec §23).
    const targets = e.productivity.targetMovesPerHour;
    const target = targets[Math.min(targets.length - 1, Math.max(0, this.craneGeneration - 1))];
    const share = target > 0 ? s.movesPerHour / target : 0;
    if (share >= e.productivity.minShare && moves > 0) {
      const bonus = moves * e.productivity.perMoveAtTarget * Math.min(share, e.productivity.maxShare);
      out.push(this.entry('PRODUCTIVITY', `Productivity bonus: ${s.movesPerHour.toFixed(1)} moves/h`, [`Target for this crane ${target} moves/h`, `${moves} moves × ${usd(Math.round(e.productivity.perMoveAtTarget * Math.min(share, e.productivity.maxShare)))}`], bonus));
    }
    return out;
  }
}
