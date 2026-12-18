import data from '../data/ground-crew.json';

/**
 * Ground crew, lashing and safety balancing (src/gameplay/data/ground-crew.json).
 * Every rate and reach the crew simulation uses comes from here, so balancing
 * never needs a code change (spec §32.2).
 */
export interface GroundCrewConfig {
  crew: {
    lashers: number;
    signalmen: number;
    /** Walking speed along walkways and lashing bridges, m/s. */
    walkSpeed: number;
    /** Ladder climbing speed, m/s. */
    climbSpeed: number;
    inspectTime: number;
    confirmTime: number;
    signalTime: number;
    /** How far outside a container's footprint a safe position must be, m. */
    safeStandOff: number;
  };
  work: {
    turnbuckleSlacken: number;
    rodRemove: number;
    twistlockUnlock: number;
    rodFit: number;
    turnbuckleTighten: number;
    twistlockLock: number;
    cleatRelease: number;
    cleatFit: number;
  };
  reach: { hand: number; rod: number; pole: number; below: number };
  hatch: { openAngle: number; maxRate: number; acceleration: number; cleatsPerCover: number };
  safety: {
    /** Horizontal margin round a suspended load inside which crew are "under the load", m. */
    dangerMargin: number;
    /** Crew this close to a container's footprint mean the area is not clear to lift, m. */
    clearanceRadius: number;
    /** Time the operator has to bring the crane to rest after a STOP signal, s. */
    stopGrace: number;
    /** Drive speed below which the crane counts as stopped, m/s. */
    stopSpeed: number;
    /** Violations of one kind that only draw a warning before fines start. */
    warningsBeforeFine: number;
    penalties: Record<SafetyViolationKind, number>;
  };
}

export type SafetyViolationKind = 'UNAUTHORIZED_LIFT' | 'LIFT_BEFORE_CLEARANCE' | 'LOAD_OVER_CREW' | 'IGNORED_STOP' | 'UNSUPPORTED_RELEASE';

const strip = <T extends object>(o: T): T => {
  const out = { ...o } as Record<string, unknown>;
  delete out.$comment;
  return out as T;
};

export const DEFAULT_GROUND_CREW: GroundCrewConfig = {
  crew: strip(data.crew),
  work: strip(data.work),
  reach: strip(data.reach),
  hatch: strip(data.hatch),
  safety: { ...strip(data.safety), penalties: { ...data.safety.penalties } },
};

export type GroundCrewOverrides = { [K in keyof GroundCrewConfig]?: Partial<GroundCrewConfig[K]> };

/** Defaults with some values replaced (tests use a fast crew). */
export const groundCrewConfig = (overrides: GroundCrewOverrides = {}): GroundCrewConfig => ({
  crew: { ...DEFAULT_GROUND_CREW.crew, ...overrides.crew },
  work: { ...DEFAULT_GROUND_CREW.work, ...overrides.work },
  reach: { ...DEFAULT_GROUND_CREW.reach, ...overrides.reach },
  hatch: { ...DEFAULT_GROUND_CREW.hatch, ...overrides.hatch },
  safety: { ...DEFAULT_GROUND_CREW.safety, ...overrides.safety, penalties: { ...DEFAULT_GROUND_CREW.safety.penalties, ...overrides.safety?.penalties } },
});
