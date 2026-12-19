import type { ShipOperations } from '../cargo/ShipOperations';
import type { CareerSystem, FineDecision } from './CareerSystem';
import type { SaveSystem, ShiftRecord } from './SaveSystem';
import { ShiftLedger, type LedgerEntry } from './ShiftLedger';

export interface ShiftSetup {
  scenarioId: string;
  seed: number;
  craneId: string;
  startHour: number;
  weather: string;
  /** Heaviest gross mass the call's cargo was generated for. */
  maxGrossMass?: number;
}

/**
 * One career shift at the berth. Pay is banked immediately, while safety
 * fines remain pending tickets until the operator chooses pay or ignore.
 */
export class CareerSession {
  readonly ledger: ShiftLedger;
  private lastOpsTime: number;
  private readonly unsub: Array<() => void> = [];
  /** Newest entries first, for the HUD's pay ticker. */
  readonly recent: LedgerEntry[] = [];

  constructor(
    readonly career: CareerSystem,
    readonly ops: ShipOperations,
    readonly setup: ShiftSetup,
    readonly saves: SaveSystem | null,
    /** Time of day now (h), so a resumed career picks up at the hour it was left. */
    private readonly timeOfDay: (() => number) | null = null,
    /** The saved shift this one carries on (an unfinished call): its pay slip continues. */
    resumed: ShiftRecord | null = null,
  ) {
    const generation = career.craneConfig(setup.craneId).generation;
    this.ledger = new ShiftLedger(generation, () => ops.time, undefined, {
      fineTickets: true,
      payMultiplier: () => career.payMultiplier,
    }).bind(ops);
    this.lastOpsTime = ops.time;
    if (resumed && ops.resumed) {
      // Same shift, picked up again: no new shift on the record, the pay slip carries on.
      if (resumed.ledger) {
        this.ledger.restore(resumed.ledger.totals, resumed.ledger.entries);
        this.recent.push(...resumed.ledger.entries.slice(-12).reverse());
      }
    } else career.startShift();
    this.unsub.push(
      this.ledger.subscribe((entries, record) => {
        this.tickTime();
        career.observe(record);
        if (record.type === 'VIOLATION' && !record.violation.warning && record.violation.penalty > 0) {
          career.issueFine({
            violationId: record.violation.id,
            kind: record.violation.kind,
            reason: record.violation.text,
            amount: record.violation.penalty,
            containerId: record.violation.containerId,
          });
        }
        career.bank(entries);
        for (const e of entries) this.recent.unshift(e);
        this.recent.length = Math.min(this.recent.length, 12);
        this.bookEscalatedFines();
        this.save();
      }),
    );
    this.bookEscalatedFines();
    this.save();
  }

  /** Count time at the controls since the last call. */
  tickTime(): void {
    const dt = this.ops.time - this.lastOpsTime;
    this.lastOpsTime = this.ops.time;
    this.career.addOperatingTime(dt);
  }

  private bookEscalatedFines(): FineDecision[] {
    const decisions = this.career.updateFines();
    for (const decision of decisions) {
      const entry = this.ledger.bookFine(decision.fine);
      this.recent.unshift(entry);
    }
    this.recent.length = Math.min(this.recent.length, 12);
    if (decisions.length) this.save();
    return decisions;
  }

  /** Age ignored tickets even when no new CMS event arrives. */
  updateFines(): FineDecision[] {
    return this.bookEscalatedFines();
  }

  /** Settle a pending ticket from the on-screen fine card. */
  payFine(id: string): FineDecision | null {
    const decision = this.career.payFine(id);
    if (!decision) return null;
    const entry = this.ledger.bookFine(decision.fine);
    this.recent.unshift(entry);
    this.recent.length = Math.min(this.recent.length, 12);
    this.save();
    return decision;
  }

  /** Ignore a pending ticket and start its three-day escalation timer. */
  ignoreFine(id: string): FineDecision | null {
    const decision = this.career.ignoreFine(id);
    if (decision) this.save();
    return decision;
  }

  shiftRecord(): ShiftRecord {
    return {
      ...this.setup,
      startHour: this.timeOfDay ? this.timeOfDay() : this.setup.startHour,
      moves: this.ledger.totals.moves,
      net: this.ledger.totals.net,
      vessel: this.ops.plan.identity.name,
      complete: this.ops.phase === 'COMPLETE',
      savedAt: new Date().toISOString(),
      progress: this.ops.phase === 'COMPLETE' ? null : this.ops.progress(),
      ledger: { totals: { ...this.ledger.totals }, entries: this.ledger.entries.slice(-400) },
    };
  }

  save(): void {
    this.saves?.save(this.career.state, this.shiftRecord());
  }

  /** End of shift (leaving the berth or the next vessel): bank the time and save. */
  dispose(): void {
    this.tickTime();
    this.bookEscalatedFines();
    this.save();
    for (const u of this.unsub) u();
    this.ledger.dispose();
  }
}
