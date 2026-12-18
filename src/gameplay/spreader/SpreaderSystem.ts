import type { SpreaderCapabilityConfig } from '../crane/CraneConfig';
import type { ContainerSize } from '../cargo/ContainerTypes';

/**
 * Spreader twistlock mechanism (spec §6, §27 SpreaderSystem).
 *
 * The four twistlocks only turn when the landing pins report that the
 * spreader is sitting on a container, the corner castings are within the
 * spreader's alignment tolerance, the spreader can telescope to the
 * container's length and the container has been cleared by the lashing crew.
 * Unlocking is only possible once the load is landed: twistlocks are never
 * released under load. While the locks are turning the hoist cannot raise.
 */

export type TwistlockState = 'UNLOCKED' | 'LOCKING' | 'LOCKED' | 'UNLOCKING';

export type SpreaderRefusal =
  | 'NOT_LANDED'
  | 'MISALIGNED'
  | 'NOT_CLEARED'
  | 'SIZE_INCOMPATIBLE'
  | 'NO_CONTAINER'
  | 'UNDER_LOAD'
  | 'EMERGENCY_STOP'
  | 'BUSY'
  | 'ALREADY_LOCKED'
  | 'ALREADY_UNLOCKED'
  | 'TELESCOPING'
  | 'LOAD_ON_TOP'
  | 'INVALID_PLACEMENT';

export type SpreaderEvent =
  | { type: 'LANDED'; onContainer: boolean; impactSpeed: number }
  | { type: 'LOCK_STARTED' }
  | { type: 'LOCKED'; containerId: string }
  | { type: 'LOCK_ABORTED' }
  | { type: 'UNLOCK_STARTED' }
  | { type: 'UNLOCKED'; containerId: string }
  | { type: 'LOCK_REFUSED'; reason: SpreaderRefusal }
  | { type: 'UNLOCK_REFUSED'; reason: SpreaderRefusal }
  | { type: 'LIFTED'; containerId: string }
  | { type: 'PLACED'; containerId: string; impactSpeed: number }
  | { type: 'COLLISION'; containerId: string | null; impactSpeed: number; hitContainerId: string | null; hitStatic: string | null }
  | { type: 'PLACEMENT_REJECTED'; containerId: string; reason: string };

export const REFUSAL_TEXT: Record<SpreaderRefusal, string> = {
  NOT_LANDED: 'Spreader not landed',
  MISALIGNED: 'Corner castings misaligned',
  NOT_CLEARED: 'Container not cleared: lashings still fitted',
  SIZE_INCOMPATIBLE: 'Spreader cannot telescope to this container',
  NO_CONTAINER: 'No container under spreader',
  UNDER_LOAD: 'Load not landed: cannot release under load',
  EMERGENCY_STOP: 'Emergency stop active',
  BUSY: 'Twistlocks already moving',
  ALREADY_LOCKED: 'Twistlocks already locked',
  ALREADY_UNLOCKED: 'Twistlocks already unlocked',
  TELESCOPING: 'Spreader still telescoping to container length',
  LOAD_ON_TOP: 'Container has cargo stacked on top',
  INVALID_PLACEMENT: 'Invalid placement: release inhibited',
};

/** Horizontal alignment of the spreader over a container's corner castings. */
export interface SpreaderAlignment {
  /** Spreader centre offset from the container centre in the container's frame (x across, z along), m. */
  offsetX: number;
  offsetZ: number;
  /** Twist of the spreader relative to the container, rad (mod π). */
  yawError: number;
  /** Largest horizontal miss of any twistlock from its corner casting, m. */
  cornerError: number;
  /** Spreader footprint is over the container roof. */
  overContainer: boolean;
  /** Within the twistlock cones' tolerance. */
  withinTolerance: boolean;
  /** Within reach of the landing guides (flippers), which seat the spreader. */
  inCapture: boolean;
}

/** Wrap a yaw difference to (−π/2, π/2]: a container is symmetric end-for-end. */
export const wrapHalfTurn = (a: number): number => {
  let v = a % Math.PI;
  if (v > Math.PI / 2) v -= Math.PI;
  if (v <= -Math.PI / 2) v += Math.PI;
  return v;
};

/** Capture range of the landing guides: cones alone, or hydraulic flippers when fitted, m. */
export const guideCaptureRange = (spreader: SpreaderCapabilityConfig): number =>
  spreader.alignmentAssist ? Math.max(spreader.alignmentTolerance * 2.5, 0.3) : spreader.alignmentTolerance;

export const computeAlignment = (
  spreader: SpreaderCapabilityConfig,
  spreaderPos: { x: number; z: number },
  spreaderYaw: number,
  containerPos: { x: number; z: number },
  containerYaw: number,
  container: { length: number; width: number },
): SpreaderAlignment => {
  // Express the spreader centre in the container's frame (rotation about +y).
  const dx = spreaderPos.x - containerPos.x;
  const dz = spreaderPos.z - containerPos.z;
  const c = Math.cos(containerYaw);
  const s = Math.sin(containerYaw);
  const offsetX = c * dx - s * dz;
  const offsetZ = s * dx + c * dz;
  const yawError = wrapHalfTurn(spreaderYaw - containerYaw);
  // Corner error: centre offset plus the swing of each corner through the yaw error.
  const hx = container.width / 2;
  const hz = container.length / 2;
  const cy = Math.cos(yawError);
  const sy = Math.sin(yawError);
  let cornerError = 0;
  for (const [px, pz] of [
    [hx, hz],
    [hx, -hz],
    [-hx, hz],
    [-hx, -hz],
  ]) {
    const rx = cy * px + sy * pz + offsetX;
    const rz = -sy * px + cy * pz + offsetZ;
    cornerError = Math.max(cornerError, Math.hypot(rx - px, rz - pz));
  }
  const margin = 0.4;
  const overContainer = Math.abs(offsetX) <= hx + margin && Math.abs(offsetZ) <= hz + margin;
  return {
    offsetX,
    offsetZ,
    yawError,
    cornerError,
    overContainer,
    withinTolerance: overContainer && cornerError <= spreader.alignmentTolerance + 1e-6,
    inCapture: overContainer && cornerError <= guideCaptureRange(spreader),
  };
};

export interface SpreaderStepInputs {
  dt: number;
  lockRequested: boolean;
  unlockRequested: boolean;
  emergencyStop: boolean;
  /** Landing pins made: spreader resting on a container (or, when locked, the container is landed). */
  landed: boolean;
  /** Alignment against the container under the spreader, if any. */
  alignment: SpreaderAlignment | null;
  containerId: string | null;
  containerSize: ContainerSize | null;
  /** The container lifecycle allows hooking (cleared, released, on a trailer…). */
  containerHookable: boolean;
  /** Spreader telescope has reached the container's length. */
  telescopeReady?: boolean;
  /** Something is stacked on the container's roof. */
  loadOnTop?: boolean;
  /** A landed, locked container may not be released here (spec §12.4). */
  placementInvalid?: boolean;
}

export interface SpreaderMechanismState {
  twistlockState: TwistlockState;
  /** 0 = fully unlocked, 1 = fully locked. Drives the animation. */
  twistlockProgress: number;
  lastRefusal: SpreaderRefusal | null;
}

/** Result of one step: whether a container connection was made or released. */
export interface SpreaderStepResult {
  connected: boolean;
  released: boolean;
  aborted: boolean;
}

export class SpreaderSystem {
  state: SpreaderMechanismState;
  private readonly events: SpreaderEvent[] = [];
  private refusalAge = 0;

  constructor(
    public config: SpreaderCapabilityConfig,
    initiallyLocked = false,
  ) {
    this.state = {
      twistlockState: initiallyLocked ? 'LOCKED' : 'UNLOCKED',
      twistlockProgress: initiallyLocked ? 1 : 0,
      lastRefusal: null,
    };
  }

  reset(locked: boolean): void {
    this.state = { twistlockState: locked ? 'LOCKED' : 'UNLOCKED', twistlockProgress: locked ? 1 : 0, lastRefusal: null };
  }

  get transitioning(): boolean {
    return this.state.twistlockState === 'LOCKING' || this.state.twistlockState === 'UNLOCKING';
  }

  /** Observer for gameplay systems (the operator's drain is unaffected). */
  listener: ((event: SpreaderEvent) => void) | null = null;

  emit(event: SpreaderEvent): void {
    this.events.push(event);
    this.listener?.(event);
  }

  /** Events since the last drain, oldest first. */
  drainEvents(): SpreaderEvent[] {
    return this.events.splice(0, this.events.length);
  }

  /** Why a lock request would be refused right now, or null if it may start. */
  lockRefusal(i: SpreaderStepInputs): SpreaderRefusal | null {
    const t = this.state.twistlockState;
    if (t === 'LOCKED') return 'ALREADY_LOCKED';
    if (t !== 'UNLOCKED') return 'BUSY';
    if (i.emergencyStop) return 'EMERGENCY_STOP';
    if (!i.containerId || !i.alignment?.overContainer) return i.landed ? 'NO_CONTAINER' : 'NOT_LANDED';
    if (!i.landed) return 'NOT_LANDED';
    if (i.containerSize && !this.config.compatibleSizes.includes(i.containerSize)) return 'SIZE_INCOMPATIBLE';
    if (i.telescopeReady === false) return 'TELESCOPING';
    if (!i.alignment.withinTolerance) return 'MISALIGNED';
    if (i.loadOnTop) return 'LOAD_ON_TOP';
    if (!i.containerHookable) return 'NOT_CLEARED';
    return null;
  }

  unlockRefusal(i: SpreaderStepInputs): SpreaderRefusal | null {
    const t = this.state.twistlockState;
    if (t === 'UNLOCKED') return 'ALREADY_UNLOCKED';
    if (t !== 'LOCKED') return 'BUSY';
    if (i.emergencyStop) return 'EMERGENCY_STOP';
    if (!i.landed) return 'UNDER_LOAD';
    if (i.placementInvalid) return 'INVALID_PLACEMENT';
    return null;
  }

  step(i: SpreaderStepInputs): SpreaderStepResult {
    const s = this.state;
    const result: SpreaderStepResult = { connected: false, released: false, aborted: false };
    // A refusal stays on the operator's display for a few seconds.
    if (s.lastRefusal && (this.refusalAge += i.dt) > 4) s.lastRefusal = null;

    if (i.lockRequested) {
      const refusal = this.lockRefusal(i);
      if (refusal) {
        s.lastRefusal = refusal;
        this.refusalAge = 0;
        this.emit({ type: 'LOCK_REFUSED', reason: refusal });
      } else {
        s.lastRefusal = null;
        s.twistlockState = 'LOCKING';
        this.emit({ type: 'LOCK_STARTED' });
      }
    }
    if (i.unlockRequested) {
      const refusal = this.unlockRefusal(i);
      if (refusal) {
        s.lastRefusal = refusal;
        this.refusalAge = 0;
        this.emit({ type: 'UNLOCK_REFUSED', reason: refusal });
      } else {
        s.lastRefusal = null;
        s.twistlockState = 'UNLOCKING';
        this.emit({ type: 'UNLOCK_STARTED' });
      }
    }

    // The locks only turn while seated; hydraulics hold position during an e-stop.
    const rate = i.emergencyStop ? 0 : i.dt / this.config.twistlockTime;
    if (s.twistlockState === 'LOCKING') {
      if (!i.landed) {
        s.twistlockState = 'UNLOCKED';
        s.twistlockProgress = 0;
        result.aborted = true;
        this.emit({ type: 'LOCK_ABORTED' });
      } else {
        s.twistlockProgress = Math.min(1, s.twistlockProgress + rate);
        if (s.twistlockProgress >= 1) {
          s.twistlockState = 'LOCKED';
          result.connected = true;
          this.emit({ type: 'LOCKED', containerId: i.containerId ?? '' });
        }
      }
    } else if (s.twistlockState === 'UNLOCKING') {
      if (!i.landed) {
        // Load came off its support mid-release: the locks re-engage.
        s.twistlockState = 'LOCKED';
        s.twistlockProgress = 1;
      } else {
        s.twistlockProgress = Math.max(0, s.twistlockProgress - rate);
        if (s.twistlockProgress <= 0) {
          s.twistlockState = 'UNLOCKED';
          result.released = true;
          this.emit({ type: 'UNLOCKED', containerId: i.containerId ?? '' });
        }
      }
    }
    return result;
  }
}
