/**
 * The single authoritative container lifecycle state machine (spec §32.1).
 *
 * Every container carries one lifecycle state plus independent properties for
 * lashing, spreader connection, physical location, cargo assignment and
 * damage. Physical placement and spreader release are separate operations:
 * a container can be PLACED (landed) while the spreader is still locked on.
 *
 * Stage 2 exercises the crane-handling part of the cycle
 * (CLEARED → HOOKING → HOOKED → SUSPENDED ⇄ IN_TRANSIT → PLACED → RELEASED).
 * The ship, truck and lashing transitions are defined now so later stages
 * extend this table instead of keeping a second state list.
 */
export type ContainerLifecycleState =
  | 'SECURED'
  | 'UNLASHING'
  | 'CLEARED'
  | 'HOOKING'
  | 'HOOKED'
  | 'SUSPENDED'
  | 'IN_TRANSIT'
  | 'PLACED'
  | 'RELEASED'
  | 'AWAITING_TRUCK'
  | 'ON_TRUCK'
  | 'AWAITING_LOADING'
  | 'BEING_LOADED'
  | 'POSITIONED'
  | 'SECURING'
  | 'FULLY_SECURED';

export const CONTAINER_LIFECYCLE_STATES: readonly ContainerLifecycleState[] = [
  'SECURED',
  'UNLASHING',
  'CLEARED',
  'HOOKING',
  'HOOKED',
  'SUSPENDED',
  'IN_TRANSIT',
  'PLACED',
  'RELEASED',
  'AWAITING_TRUCK',
  'ON_TRUCK',
  'AWAITING_LOADING',
  'BEING_LOADED',
  'POSITIONED',
  'SECURING',
  'FULLY_SECURED',
];

/** Resting states a spreader may hook from, and so an aborted hook may return to. */
const HOOKABLE: readonly ContainerLifecycleState[] = ['CLEARED', 'RELEASED', 'AWAITING_TRUCK', 'BEING_LOADED'];

/** Valid transitions. Anything not listed is rejected. */
export const CONTAINER_TRANSITIONS: Readonly<Record<ContainerLifecycleState, readonly ContainerLifecycleState[]>> = {
  // Unloading: crew removes lashings, then the crane may hook.
  SECURED: ['UNLASHING'],
  UNLASHING: ['CLEARED', 'SECURED'],
  CLEARED: ['HOOKING'],
  // Crane handling.
  HOOKING: ['HOOKED', ...HOOKABLE],
  HOOKED: ['SUSPENDED', ...HOOKABLE],
  SUSPENDED: ['IN_TRANSIT', 'PLACED'],
  IN_TRANSIT: ['SUSPENDED', 'PLACED'],
  PLACED: ['SUSPENDED', 'IN_TRANSIT', 'RELEASED'],
  RELEASED: ['HOOKING', 'AWAITING_TRUCK', 'ON_TRUCK', 'POSITIONED'],
  // Quay side.
  AWAITING_TRUCK: ['HOOKING', 'ON_TRUCK'],
  ON_TRUCK: [],
  // Loading: an incoming container waits on a trailer, is called forward, then handled as above.
  AWAITING_LOADING: ['BEING_LOADED'],
  BEING_LOADED: ['HOOKING'],
  // Ship side: released into a valid slot, then lashed by the crew.
  POSITIONED: ['SECURING', 'HOOKING'],
  SECURING: ['FULLY_SECURED', 'POSITIONED'],
  FULLY_SECURED: ['UNLASHING'],
};

/**
 * Lashing status, independent of the lifecycle (spec §8.2, §32.1). The
 * lifecycle sets a default on each transition; the lashing system refines it
 * (e.g. PARTIALLY_RELEASED while the crew is part way through).
 */
export type LashingStatus = 'LASHED' | 'UNLASHING' | 'PARTIALLY_RELEASED' | 'UNLASHED' | 'SECURING' | 'PARTIALLY_SECURED';
export type SpreaderConnection = 'DISCONNECTED' | 'LOCKING' | 'CONNECTED' | 'UNLOCKING';
export type PhysicalLocation = 'GROUND' | 'SPREADER' | 'SHIP' | 'TRUCK';
export interface DamageCondition {
  /** Hardest landing so far, m/s. */
  worstImpactSpeed: number;
  /** Number of landings above the damage threshold. */
  hardLandings: number;
  damaged: boolean;
}

export interface ContainerRecord {
  state: ContainerLifecycleState;
  /** State the container was resting in before the current hook attempt. */
  restingState: ContainerLifecycleState;
  lashing: LashingStatus;
  spreader: SpreaderConnection;
  location: PhysicalLocation;
  /** Manifest assignment (Stage 3+); null in the sandbox. */
  cargoAssignment: string | null;
  damage: DamageCondition;
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: ContainerLifecycleState,
    readonly to: ContainerLifecycleState,
  ) {
    super(`Invalid container transition ${from} → ${to}`);
  }
}

export const canTransition = (from: ContainerLifecycleState, to: ContainerLifecycleState): boolean =>
  CONTAINER_TRANSITIONS[from].includes(to);

export const isHookable = (state: ContainerLifecycleState): boolean => HOOKABLE.includes(state);

/** Landing speed above which a container counts as damaged, m/s. */
export const HARD_LANDING_SPEED = 0.8;

const lashingFor = (state: ContainerLifecycleState): LashingStatus =>
  state === 'SECURED' || state === 'FULLY_SECURED' ? 'LASHED' : state === 'UNLASHING' ? 'UNLASHING' : state === 'SECURING' ? 'SECURING' : 'UNLASHED';

/** Owns one container's lifecycle and validates every transition. */
export class ContainerLifecycle {
  record: ContainerRecord;

  constructor(initial: ContainerLifecycleState = 'CLEARED', location: PhysicalLocation = 'GROUND') {
    this.record = {
      state: initial,
      restingState: initial,
      lashing: lashingFor(initial),
      spreader: initial === 'HOOKED' || initial === 'SUSPENDED' || initial === 'IN_TRANSIT' || initial === 'PLACED' ? 'CONNECTED' : 'DISCONNECTED',
      location,
      cargoAssignment: null,
      damage: { worstImpactSpeed: 0, hardLandings: 0, damaged: false },
    };
  }

  get state(): ContainerLifecycleState {
    return this.record.state;
  }

  /** Apply a transition, throwing if the state machine does not allow it. */
  transition(to: ContainerLifecycleState): void {
    const from = this.record.state;
    if (from === to) return;
    if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
    if (to === 'HOOKING') this.record.restingState = from;
    this.record.state = to;
    this.record.lashing = lashingFor(to);
  }

  /** Try a transition; returns false instead of throwing. */
  tryTransition(to: ContainerLifecycleState): boolean {
    if (this.record.state !== to && !canTransition(this.record.state, to)) return false;
    this.transition(to);
    return true;
  }

  setSpreaderConnection(connection: SpreaderConnection): void {
    this.record.spreader = connection;
  }

  setLashing(status: LashingStatus): void {
    this.record.lashing = status;
  }

  setLocation(location: PhysicalLocation): void {
    this.record.location = location;
  }

  recordLanding(impactSpeed: number): void {
    const d = this.record.damage;
    d.worstImpactSpeed = Math.max(d.worstImpactSpeed, impactSpeed);
    if (impactSpeed > HARD_LANDING_SPEED) {
      d.hardLandings++;
      d.damaged = true;
    }
  }

  snapshot(): ContainerRecord {
    return { ...this.record, damage: { ...this.record.damage } };
  }
}
