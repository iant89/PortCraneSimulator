import type { GroundCrewConfig, SafetyViolationKind } from '../crew/GroundCrewConfig';

/**
 * Safety recorder (spec §8.4): logs unsafe crane operation, turns repeat
 * offences into fines and keeps the totals for the shift. Detection lives
 * where the facts are (the crane management system sees the crane, the
 * crew and the signals); this system owns the rules for warnings and
 * penalties.
 */

export type { SafetyViolationKind };

export interface SafetyViolation {
  id: number;
  kind: SafetyViolationKind;
  /** Simulation time, s. */
  time: number;
  text: string;
  /** Fine charged, in credits (0 for a warning). */
  penalty: number;
  warning: boolean;
  containerId: string | null;
}

export const VIOLATION_LABEL: Record<SafetyViolationKind, string> = {
  UNAUTHORIZED_LIFT: 'Unauthorised lift attempt',
  LIFT_BEFORE_CLEARANCE: 'Lift before crew clearance',
  LOAD_OVER_CREW: 'Load moved over crew',
  IGNORED_STOP: 'STOP signal ignored',
  UNSUPPORTED_RELEASE: 'Release of unsupported load',
};

export class SafetySystem {
  readonly violations: SafetyViolation[] = [];
  private readonly counts = new Map<SafetyViolationKind, number>();
  private readonly fresh: SafetyViolation[] = [];
  private nextId = 1;
  version = 0;

  constructor(readonly config: GroundCrewConfig['safety']) {}

  record(kind: SafetyViolationKind, time: number, text: string, containerId: string | null = null): SafetyViolation {
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    const warning = n <= this.config.warningsBeforeFine;
    const v: SafetyViolation = { id: this.nextId++, kind, time, text, penalty: warning ? 0 : this.config.penalties[kind], warning, containerId };
    this.violations.push(v);
    this.fresh.push(v);
    this.version++;
    return v;
  }

  /**
   * Put back the violations of a resumed shift (from a save). They count
   * towards warnings and fines as before but are not reported again, so a
   * fine already charged is never charged twice.
   */
  restore(list: ReadonlyArray<Omit<SafetyViolation, 'id'>>): void {
    for (const r of list) {
      if (!(r.kind in VIOLATION_LABEL)) continue;
      this.counts.set(r.kind, (this.counts.get(r.kind) ?? 0) + 1);
      this.violations.push({ ...r, id: this.nextId++ });
    }
    this.version++;
  }

  /** Violations since the last drain. */
  drainNew(): SafetyViolation[] {
    return this.fresh.splice(0, this.fresh.length);
  }

  count(kind?: SafetyViolationKind): number {
    return kind ? (this.counts.get(kind) ?? 0) : this.violations.length;
  }

  get totalPenalties(): number {
    return this.violations.reduce((s, v) => s + v.penalty, 0);
  }

  get warnings(): number {
    return this.violations.filter((v) => v.warning).length;
  }
}
