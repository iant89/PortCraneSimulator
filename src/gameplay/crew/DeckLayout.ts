import type { Vec3 } from '../../engine/math/vec3';
import { BAY_PITCH, DECK_BASE_Y, LASHING_BRIDGE_HEIGHT, MAIN_DECK_Y, type VesselGeometry } from '../cargo/Vessel';

/**
 * Where the ground crew can stand and walk aboard a vessel (spec §8.1, §9.1).
 *
 *  - Two side walkways run the length of the cargo block on the wing decks,
 *    level with the deck stow base.
 *  - A "face" is a bay-end line across the ship: face f lies between bay
 *    f − 1 and bay f. Inner faces carry a lashing bridge (two working levels:
 *    the hatch-cover/coaming level and the bridge top); face 0 is the
 *    forecastle end and the last face the accommodation end of the block.
 *  - Lashers reach restraints from a face, so every restraint is worked from
 *    a point on a face line at one of its levels.
 */

export const WALKWAY_Y = DECK_BASE_Y;
/** Forecastle deck height: the working level at the fore end of the cargo block. */
const FORECASTLE_Y = 7;
/** Poop deck height aft of the cargo block. */
const POOP_Y = MAIN_DECK_Y + 2.4;
/** How far from the face centreline a lasher stands at coaming level (on the bulkhead top). */
const COAMING_OFFSET = 0.45;

export interface WorkLevel {
  y: number;
  kind: 'COAMING' | 'BRIDGE' | 'FORECASTLE' | 'POOP';
}

export class DeckLayout {
  readonly portWalkwayX: number;
  readonly stbdWalkwayX: number;

  constructor(readonly geometry: VesselGeometry) {
    this.portWalkwayX = geometry.placement.portSideX + 0.75;
    this.stbdWalkwayX = geometry.placement.portSideX + geometry.beam - 0.75;
  }

  get faces(): number {
    return this.geometry.vessel.bays + 1;
  }

  faceZ(face: number): number {
    return this.geometry.firstBayZ + (face - 0.5) * BAY_PITCH;
  }

  /** Working levels on a face line, lowest first. */
  levels(face: number): WorkLevel[] {
    const top: WorkLevel =
      face === 0 ? { y: FORECASTLE_Y, kind: 'FORECASTLE' } : face === this.faces - 1 ? { y: POOP_Y, kind: 'POOP' } : { y: DECK_BASE_Y + LASHING_BRIDGE_HEIGHT, kind: 'BRIDGE' };
    return [{ y: DECK_BASE_Y, kind: 'COAMING' }, top];
  }

  /**
   * Standing point on a face line. `towardZ` is the side of the face the work
   * is on (the container end being worked), used at coaming level where the
   * lasher stands on the bulkhead edge beside the bridge.
   */
  standingPoint(face: number, x: number, level: WorkLevel, towardZ: number): Vec3 {
    const z = this.faceZ(face);
    const side = Math.sign(towardZ - z) || (face === 0 ? 1 : -1);
    if (level.kind === 'COAMING') return { x, y: level.y, z: z + side * COAMING_OFFSET };
    if (level.kind === 'FORECASTLE') return { x, y: level.y, z: z - 1 };
    if (level.kind === 'POOP') return { x, y: level.y, z: z + 0.6 };
    return { x, y: level.y, z };
  }

  /** Nearest face to a z position. */
  nearestFace(z: number): number {
    return Math.max(0, Math.min(this.faces - 1, Math.round((z - this.geometry.firstBayZ) / BAY_PITCH + 0.5)));
  }

  /** A walkway point (port or starboard side) at a given z. */
  walkwayPoint(side: 'PORT' | 'STBD', z: number): Vec3 {
    return { x: side === 'PORT' ? this.portWalkwayX : this.stbdWalkwayX, y: WALKWAY_Y, z };
  }

  /** Is a point on a side walkway? */
  onWalkway(p: Vec3): boolean {
    return Math.abs(p.y - WALKWAY_Y) < 0.05 && (Math.abs(p.x - this.portWalkwayX) < 0.05 || Math.abs(p.x - this.stbdWalkwayX) < 0.05);
  }

  /** Hatch control stand for a bay: on the port walkway abreast of the hatch. */
  hatchControlStand(bayIndex: number): Vec3 {
    return this.walkwayPoint('PORT', this.geometry.bayCentreZ(bayIndex));
  }

  /**
   * Walking route between two points: along the face line of the start to a
   * side walkway, along the walkway, along the destination face line. Points
   * on the same face line connect directly. Level changes are ladders.
   */
  route(from: Vec3, to: Vec3): Vec3[] {
    const path: Vec3[] = [];
    const push = (p: Vec3) => {
      const last = path[path.length - 1] ?? from;
      if (Math.abs(last.x - p.x) + Math.abs(last.y - p.y) + Math.abs(last.z - p.z) > 1e-6) path.push(p);
    };
    const sameLine = Math.abs(from.z - to.z) < 2.2 && !this.onWalkway(from) && !this.onWalkway(to);
    if (sameLine) {
      // Climb or step across first, then walk along the line.
      push({ x: from.x, y: to.y, z: to.z });
      push(to);
      return path;
    }
    const cost = (wx: number) => Math.abs(from.x - wx) + Math.abs(to.x - wx);
    const wx = cost(this.portWalkwayX) <= cost(this.stbdWalkwayX) ? this.portWalkwayX : this.stbdWalkwayX;
    // Down to walkway level where we are, out to the walkway, along it, in along the destination face, up.
    push({ x: from.x, y: WALKWAY_Y, z: from.z });
    push({ x: wx, y: WALKWAY_Y, z: from.z });
    push({ x: wx, y: WALKWAY_Y, z: to.z });
    push({ x: to.x, y: WALKWAY_Y, z: to.z });
    push(to);
    return path;
  }
}
