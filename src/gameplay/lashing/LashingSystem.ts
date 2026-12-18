import type { Vec3 } from '../../engine/math/vec3';
import { lengthUnits, type ContainerTypeSpec } from '../cargo/ContainerTypes';
import type { HalfIndex, Stowage } from '../cargo/Stowage';
import type { SlotRef } from '../cargo/Vessel';
import type { DeckLayout, WorkLevel } from '../crew/DeckLayout';
import type { GroundCrewConfig } from '../crew/GroundCrewConfig';

/**
 * Container securing equipment aboard the vessel (spec §9, §27 LashingSystem).
 *
 * Every deck container carries real restraints, generated from where it is
 * stowed:
 *  - Twistlocks in its four bottom corner castings, locking it to the deck
 *    sockets or to the container below. Where a lasher can reach the casting
 *    from a working platform with a twistlock pole they are semi-automatic
 *    (SATL) and must be unlocked by hand; out of reach, and at the mid-bay
 *    ends of 20 ft pairs, they are fully automatic (FATL) and release as the
 *    crane lifts the container.
 *  - Lashing rods with turnbuckles on the bay-end faces of the lower tiers:
 *    the first tier is lashed at its top castings from the coaming, the
 *    second and third tiers at their bottom castings from the lashing bridge.
 *
 * Restraints obey physical access: a lasher must be able to reach them from
 * a face, a rod cannot come off until its turnbuckle is slack, and rods
 * hooked into a first-tier container's top castings cannot be reached while
 * a second-tier container stands on those castings.
 *
 * Containers in the holds stand in cell guides and need no lashing.
 */

export type RestraintKind = 'TWISTLOCK_SATL' | 'TWISTLOCK_FATL' | 'LASHING_ROD' | 'TURNBUCKLE';
/** SECURED: locked / fitted / tight. RELEASED: unlocked / removed / slack. */
export type RestraintState = 'SECURED' | 'RELEASED';
export type ContainerEnd = 'FORE' | 'AFT';
export type CornerSide = 'PORT' | 'STBD';
export type SecuringPoint = 'DECK_SOCKET' | 'CONTAINER_BELOW' | 'BRIDGE_PLATE' | 'LASHING_EYE';

export interface Restraint {
  id: string;
  containerId: string;
  kind: RestraintKind;
  end: ContainerEnd;
  side: CornerSide;
  /** Corner castings it engages on the container. */
  casting: 'BOTTOM' | 'TOP';
  /** What holds the other end. */
  anchor: SecuringPoint;
  /** Corner casting (twistlock, rod head) or the turnbuckle body, world m. */
  position: Vec3;
  /** Lower end of a rod / turnbuckle at its securing point, world m. */
  anchorPosition: Vec3 | null;
  /** Bay-end face the crew works it from; null when no one can reach it (automatic locks). */
  face: number | null;
  level: WorkLevel | null;
  state: RestraintState;
  /** Bay-plan cell half of the corner (for access checks). */
  half: HalfIndex;
}

export type LashingCondition = 'LASHED' | 'PARTIALLY_RELEASED' | 'RELEASED';

/** Restraints a lasher works by hand (the automatic twistlocks need nobody). */
export const needsCrew = (r: Restraint): boolean => r.kind !== 'TWISTLOCK_FATL';

/** Order a lasher works one corner in: slacken, unhook, unlock (reverse to secure). */
const RELEASE_ORDER: Record<RestraintKind, number> = { TURNBUCKLE: 0, LASHING_ROD: 1, TWISTLOCK_SATL: 2, TWISTLOCK_FATL: 3 };

export class LashingSystem {
  private readonly byContainer = new Map<string, Restraint[]>();
  private readonly byId = new Map<string, Restraint>();
  /** Bumped whenever equipment is added, removed or changes state (for visuals). */
  version = 0;

  constructor(
    readonly layout: DeckLayout,
    readonly stowage: Stowage,
    readonly reach: GroundCrewConfig['reach'],
  ) {}

  // ---------------------------------------------------------------------------
  // Equipment
  // ---------------------------------------------------------------------------

  private bestLevel(face: number, y: number, up: number): WorkLevel | null {
    let best: WorkLevel | null = null;
    for (const l of this.layout.levels(face)) {
      if (y < l.y - this.reach.below || y > l.y + up) continue;
      if (!best || Math.abs(y - l.y - 1) < Math.abs(y - best.y - 1)) best = l;
    }
    return best;
  }

  /**
   * Fit the securing equipment for a container stowed in `slot`.
   * `state`: SECURED for cargo arriving lashed; RELEASED for a container just
   * landed, waiting for the crew (its automatic twistlocks lock on landing).
   */
  fit(containerId: string, slot: SlotRef, type: ContainerTypeSpec, state: RestraintState): Restraint[] {
    this.remove(containerId);
    const out: Restraint[] = [];
    if (slot.zone === 'DECK') {
      const c = this.stowage.centreOf(slot, type);
      const { length: L, width: W, height: H } = type.dimensions;
      const bottom = c.y - H / 2;
      const twenty = lengthUnits(type.size) === 1;
      for (const end of ['FORE', 'AFT'] as ContainerEnd[]) {
        const endZ = c.z + (end === 'FORE' ? -L / 2 : L / 2);
        const midBay = twenty && ((slot.half === 'FORE' && end === 'AFT') || (slot.half === 'AFT' && end === 'FORE'));
        const face = midBay ? null : end === 'FORE' ? slot.bayIndex : slot.bayIndex + 1;
        const half: HalfIndex = slot.half === 'FORE' ? 0 : slot.half === 'AFT' ? 1 : end === 'FORE' ? 0 : 1;
        for (const side of ['PORT', 'STBD'] as CornerSide[]) {
          const x = c.x + (side === 'PORT' ? -W / 2 : W / 2) * 0.93;
          const tag = `${containerId}:${end[0]}${side[0]}`;
          // Bottom twistlock.
          const satlLevel = face === null ? null : this.bestLevel(face, bottom, this.reach.pole);
          out.push({
            id: `${tag}:TL`,
            containerId,
            kind: satlLevel ? 'TWISTLOCK_SATL' : 'TWISTLOCK_FATL',
            end,
            side,
            casting: 'BOTTOM',
            anchor: slot.tierIndex === 0 ? 'DECK_SOCKET' : 'CONTAINER_BELOW',
            position: { x, y: bottom, z: endZ },
            anchorPosition: null,
            face: satlLevel ? face : null,
            level: satlLevel,
            state: satlLevel ? state : 'SECURED',
            half,
          });
          // Lashing rod and turnbuckle on the lower tiers of a bay-end face.
          if (face === null || slot.tierIndex > 2) continue;
          const casting = slot.tierIndex === 0 ? 'TOP' : 'BOTTOM';
          const headY = casting === 'TOP' ? bottom + H : bottom;
          const rodLevel = slot.tierIndex === 0 ? this.layout.levels(face)[0] : this.bestLevel(face, headY, this.reach.rod);
          if (!rodLevel || headY > rodLevel.y + this.reach.rod) continue;
          const fz = this.layout.faceZ(face);
          const anchorZ = fz + Math.sign(endZ - fz) * 0.2;
          // Rods run from the bridge plate (or coaming eye) diagonally inboard to the casting.
          const anchorPos = { x: x + (side === 'PORT' ? 0.7 : -0.7), y: rodLevel.y + 0.15, z: anchorZ };
          const anchor: SecuringPoint = slot.tierIndex === 0 ? 'LASHING_EYE' : rodLevel.kind === 'BRIDGE' ? 'BRIDGE_PLATE' : 'LASHING_EYE';
          out.push({ id: `${tag}:ROD`, containerId, kind: 'LASHING_ROD', end, side, casting, anchor, position: { x, y: headY, z: endZ }, anchorPosition: anchorPos, face, level: rodLevel, state, half });
          out.push({
            id: `${tag}:TB`,
            containerId,
            kind: 'TURNBUCKLE',
            end,
            side,
            casting,
            anchor,
            position: { x: anchorPos.x + (x - anchorPos.x) * 0.18, y: anchorPos.y + (headY - anchorPos.y) * 0.18, z: anchorPos.z + (endZ - anchorPos.z) * 0.18 },
            anchorPosition: anchorPos,
            face,
            level: rodLevel,
            state,
            half,
          });
        }
      }
    }
    this.byContainer.set(containerId, out);
    for (const r of out) this.byId.set(r.id, r);
    this.version++;
    return out;
  }

  /** All equipment comes away with the container (automatic locks release as it lifts). */
  remove(containerId: string): void {
    const rs = this.byContainer.get(containerId);
    if (!rs) return;
    for (const r of rs) this.byId.delete(r.id);
    this.byContainer.delete(containerId);
    this.version++;
  }

  get(id: string): Restraint | undefined {
    return this.byId.get(id);
  }

  restraintsOf(containerId: string): readonly Restraint[] {
    return this.byContainer.get(containerId) ?? [];
  }

  crewRestraints(containerId: string): Restraint[] {
    return this.restraintsOf(containerId).filter(needsCrew);
  }

  all(): IterableIterator<Restraint> {
    return this.byId.values();
  }

  get count(): number {
    return this.byId.size;
  }

  // ---------------------------------------------------------------------------
  // Access and procedure
  // ---------------------------------------------------------------------------

  /** Container whose presence makes a restraint unreachable, or null. */
  blockedBy(r: Restraint): string | null {
    if (r.kind !== 'LASHING_ROD' && r.kind !== 'TURNBUCKLE') return null;
    if (r.casting !== 'TOP') return null;
    const u = this.stowage.get(r.containerId);
    if (!u) return null;
    const above = this.stowage.unitAt(u.slot.bayIndex, u.slot.rowIndex, u.slot.zone, u.slot.tierIndex + 1, r.half);
    return above ? above.containerId : null;
  }

  accessible(r: Restraint): boolean {
    return r.face !== null && r.level !== null && this.blockedBy(r) === null;
  }

  /** Why a lasher cannot release this restraint now, or null. */
  releaseRefusal(r: Restraint): string | null {
    if (!needsCrew(r)) return 'Automatic twistlock: releases on lift';
    if (r.state === 'RELEASED') return 'Already released';
    if (!this.accessible(r)) return this.blockedBy(r) ? `Blocked by ${this.blockedBy(r)}` : 'Out of reach';
    if (r.kind === 'LASHING_ROD') {
      const tb = this.byId.get(r.id.replace(/:ROD$/, ':TB'));
      if (tb && tb.state === 'SECURED') return 'Turnbuckle still tight';
    }
    return null;
  }

  /** Why a lasher cannot secure this restraint now, or null. */
  secureRefusal(r: Restraint): string | null {
    if (!needsCrew(r)) return 'Automatic twistlock';
    if (r.state === 'SECURED') return 'Already secured';
    if (!this.accessible(r)) return this.blockedBy(r) ? `Blocked by ${this.blockedBy(r)}` : 'Out of reach';
    if (r.kind === 'TURNBUCKLE') {
      const rod = this.byId.get(r.id.replace(/:TB$/, ':ROD'));
      if (rod && rod.state === 'RELEASED') return 'Rod not fitted';
    }
    return null;
  }

  release(id: string): boolean {
    const r = this.byId.get(id);
    if (!r || this.releaseRefusal(r)) return false;
    r.state = 'RELEASED';
    this.version++;
    return true;
  }

  secure(id: string): boolean {
    const r = this.byId.get(id);
    if (!r || this.secureRefusal(r)) return false;
    r.state = 'SECURED';
    this.version++;
    return true;
  }

  /** Lashing condition of a container, counting only what the crew handles. */
  condition(containerId: string): LashingCondition {
    const rs = this.crewRestraints(containerId);
    const released = rs.filter((r) => r.state === 'RELEASED').length;
    return released === rs.length ? 'RELEASED' : released === 0 ? 'LASHED' : 'PARTIALLY_RELEASED';
  }

  /** Every crew restraint released: nothing but automatic locks holds the container. */
  isReleased(containerId: string): boolean {
    return this.crewRestraints(containerId).every((r) => r.state === 'RELEASED');
  }

  isSecured(containerId: string): boolean {
    return this.crewRestraints(containerId).every((r) => r.state === 'SECURED');
  }

  /**
   * Crew restraints still to fit on a container that a container stowed on
   * top of it would make unreachable (its top-casting lashings).
   */
  unfittedUnder(containerId: string, half: HalfIndex | null = null): Restraint[] {
    return this.crewRestraints(containerId).filter((r) => r.state === 'RELEASED' && r.casting === 'TOP' && (half === null || r.half === half));
  }

  /**
   * Work at one bay-end face of a container, in the order a lasher does it:
   * corner by corner across the face, turnbuckle → rod → twistlock to
   * release, the reverse to secure.
   */
  faceWork(containerId: string, mode: 'RELEASE' | 'SECURE'): Map<number, Restraint[]> {
    const out = new Map<number, Restraint[]>();
    for (const r of this.crewRestraints(containerId)) {
      if (r.face === null) continue;
      if (!out.has(r.face)) out.set(r.face, []);
      out.get(r.face)!.push(r);
    }
    for (const list of out.values()) {
      list.sort((a, b) => {
        const corner = (a.side === b.side ? 0 : a.side === 'PORT' ? -1 : 1) * 10;
        const k = mode === 'RELEASE' ? RELEASE_ORDER[a.kind] - RELEASE_ORDER[b.kind] : RELEASE_ORDER[b.kind] - RELEASE_ORDER[a.kind];
        return corner || k;
      });
    }
    return out;
  }
}
