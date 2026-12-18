import type { ShipOperations } from '../cargo/ShipOperations';
import type { CareerSystem } from './CareerSystem';
import type { SaveSystem, ShiftRecord } from './SaveSystem';
import { ShiftLedger, type LedgerEntry } from './ShiftLedger';
import { DEFAULT_DIFFICULTY, getDifficulty, type DifficultyId } from '../difficulty/Difficulty';

export interface ShiftSetup {
  scenarioId: string;
  seed: number;
  craneId: string;
  startHour: number;
  weather: string;
  /** Difficulty level the shift is worked at (scales pay). Absent: the default level. */
  difficulty?: DifficultyId;
  /** Heaviest gross mass the call's cargo was generated for. */
  maxGrossMass?: number;
}

/**
 * One career shift at the berth: the ledger listens to the CMS, every entry
 * is banked into the career straight away and the career is saved after
 * each change, so quitting mid-shift never loses money already earned (or
 * escapes a fine already charged).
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
    const level = getDifficulty(setup.difficulty ?? DEFAULT_DIFFICULTY);
    this.ledger = new ShiftLedger(generation, () => ops.time, undefined, { scale: level.payScale, label: level.label }).bind(ops);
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
        career.bank(entries);
        for (const e of entries) this.recent.unshift(e);
        this.recent.length = Math.min(this.recent.length, 12);
        this.save();
      }),
    );
    this.save();
  }

  /** Count time at the controls since the last call. */
  tickTime(): void {
    const dt = this.ops.time - this.lastOpsTime;
    this.lastOpsTime = this.ops.time;
    this.career.addOperatingTime(dt);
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
    this.save();
    for (const u of this.unsub) u();
    this.ledger.dispose();
  }
}
