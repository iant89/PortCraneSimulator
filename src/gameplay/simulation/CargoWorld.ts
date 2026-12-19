import type { Vec3 } from '../../engine/math/vec3';
import type { BoxDimensions } from '../../engine/physics/aerodynamics';
import type { ContainerInstance } from '../cargo/ContainerTypes';
import type { ContainerLifecycle, PhysicalLocation } from '../cargo/ContainerLifecycle';

/**
 * The physical cargo world the crane works in (spec §7, §27 PhysicsSystem):
 * fixed structure (quay, hull, hatch covers, superstructure) as axis-aligned
 * boxes, plus every container resting in it with its own pose and
 * lifecycle. The crane simulation queries it for what the hoisted body rests
 * on and what it collides with; gameplay rules (placement validation,
 * seating cones, manifest updates) plug in through `CargoWorldRules`.
 */

export type StaticKind = 'QUAY' | 'HULL' | 'HATCH' | 'SUPERSTRUCTURE' | 'BULKHEAD' | 'FLOOR' | 'TRUCK';

export interface StaticBox {
  id: string;
  kind: StaticKind;
  min: Vec3;
  max: Vec3;
  /** Disabled boxes (an opened hatch cover) take no part in contact. */
  enabled: boolean;
}

export interface WorldContainer {
  instance: ContainerInstance;
  lifecycle: ContainerLifecycle;
  /** Centre of the container box, m. */
  position: Vec3;
  /** Rotation about vertical, rad. */
  yaw: number;
  /** Locked to the spreader and moving with the hoisted body. */
  attached: boolean;
}

export interface Pose {
  position: Vec3;
  yaw: number;
}

/** Whether a landed container may be released where it stands (spec §12.4). */
export interface PlacementVerdict {
  ok: boolean;
  /** Operator-facing reason when not ok. */
  reason: string | null;
  /** Where the container will be once released. */
  location: PhysicalLocation;
  /** Human-readable position, e.g. "BAY 14 ROW 02 TIER 84". */
  label: string | null;
  /** Live alignment readout for the operator's sensor (reusable for trailers, chassis, slots). */
  guide?: PlacementGuide;
}

/**
 * Container-versus-target readout. Margins are the gap, in metres, between each
 * container side and the target boundary: positive = inside, negative = overhanging.
 */
export interface PlacementGuide {
  /** Target the container is being set into, e.g. "TRANSFER LANES". */
  target: string;
  /** Container width across the target (m). */
  width: number;
  /** Target width across x (m). */
  targetWidth: number;
  /** Container centre offset from the target centre across x (m, +x toward the ship). */
  offsetX: number;
  /** Margin on the −x side (toward the yard) and +x side (toward the ship). */
  marginMinus: number;
  marginPlus: number;
  /** Yaw error and its allowed limit, degrees (+ = counter-clockwise from above). */
  yawErrorDeg: number;
  yawLimitDeg: number;
  /** Along-target offset (z, gantry direction) and its tolerance, m, for targets with ends (a chassis). */
  offsetZ?: number;
  zLimit?: number;
}

export const ANYWHERE: PlacementVerdict = { ok: true, reason: null, location: 'GROUND', label: null };

/** Seating target that stacking cones / cell guides pull a landed container onto. */
export interface SeatingTarget {
  x: number;
  z: number;
  yaw: number;
}

export interface CargoWorldRules {
  /** Validate a landed, still-locked container. Default: anywhere is fine. */
  validatePlacement?(container: WorldContainer, pose: Pose): PlacementVerdict;
  /** Cone / cell-guide seating for a container landed near a valid position. */
  seatingTarget?(container: WorldContainer, pose: Pose): SeatingTarget | null;
  /** Container lifted off its support (it no longer occupies its old position). */
  onLifted?(container: WorldContainer): void;
  /** Container released by the spreader at its final pose. */
  onReleased?(container: WorldContainer, verdict: PlacementVerdict): void;
  /** Where a hoisted container ought to be set down (alignment sensor); read-only, any height. */
  approachTarget?(container: WorldContainer, pose: Pose): ApproachTarget | null;
}

/** A set-down target for the alignment sensor: centre, yaw and footprint, with its tolerances. */
export interface ApproachTarget {
  /** Operator-facing name, e.g. "TRUCK AB-123 · LANE 2" or "BAY 14 / ROW 02 / TIER 84". */
  label: string;
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  /** Largest centre miss the cones / chassis accept, m. */
  tolerance: number;
  /** Largest twist accepted, rad. */
  yawTolerance: number;
  /** Miss the cell guides / chassis cones still pull in, m. */
  capture: number;
}

/** A horizontal oriented rectangle: centre, yaw and half extents (x across, z along). */
export interface Footprint {
  x: number;
  z: number;
  yaw: number;
  hx: number;
  hz: number;
}

export const footprintOf = (position: { x: number; z: number }, yaw: number, dims: { length: number; width: number }): Footprint => ({
  x: position.x,
  z: position.z,
  yaw,
  hx: dims.width / 2,
  hz: dims.length / 2,
});

const boxFootprint = (b: StaticBox): Footprint => ({
  x: (b.min.x + b.max.x) / 2,
  z: (b.min.z + b.max.z) / 2,
  yaw: 0,
  hx: (b.max.x - b.min.x) / 2,
  hz: (b.max.z - b.min.z) / 2,
});

/** Local axes of a footprint in world xz (local x = across, local z = along). */
const axes = (f: Footprint): Array<[number, number]> => {
  const c = Math.cos(f.yaw);
  const s = Math.sin(f.yaw);
  // Rotation about +y: local x → (c, -s), local z → (s, c) in (x, z).
  return [
    [c, -s],
    [s, c],
  ];
};

const projectRadius = (f: Footprint, ax: number, az: number): number => {
  const [[ux, uz], [vx, vz]] = axes(f);
  return f.hx * Math.abs(ux * ax + uz * az) + f.hz * Math.abs(vx * ax + vz * az);
};

/** Horizontal distance from a point to a footprint (0 inside it), m. */
export const pointFootprintDistance = (p: { x: number; z: number }, f: Footprint): number => {
  const [[ux, uz], [vx, vz]] = axes(f);
  const dx = p.x - f.x;
  const dz = p.z - f.z;
  const lx = Math.abs(dx * ux + dz * uz) - f.hx;
  const lz = Math.abs(dx * vx + dz * vz) - f.hz;
  return Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
};

export interface Overlap {
  /** Penetration depth along the separating axis, m (> 0 when overlapping). */
  depth: number;
  /** Unit axis (x, z) pointing from b toward a. */
  nx: number;
  nz: number;
}

/** Separating-axis test for two oriented rectangles. Returns the minimum-penetration overlap, or null. */
export const footprintOverlap = (a: Footprint, b: Footprint): Overlap | null => {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  // Broad phase: bounding circles.
  const r = Math.hypot(a.hx, a.hz) + Math.hypot(b.hx, b.hz);
  if (dx * dx + dz * dz >= r * r) return null;
  let best: Overlap | null = null;
  for (const [ax, az] of [...axes(a), ...axes(b)]) {
    const dist = dx * ax + dz * az;
    const depth = projectRadius(a, ax, az) + projectRadius(b, ax, az) - Math.abs(dist);
    if (depth <= 0) return null;
    if (!best || depth < best.depth) {
      const sign = dist >= 0 ? 1 : -1;
      best = { depth, nx: ax * sign, nz: az * sign };
    }
  }
  return best;
};

export interface SupportResult {
  height: number;
  containerId: string | null;
  staticId: string | null;
}

export interface ContactResult {
  /** Horizontal correction to apply to the body, m. */
  pushX: number;
  pushZ: number;
  /** Unit normal of the deepest contact (x, z), pointing away from the obstacle. */
  nx: number;
  nz: number;
  hitContainerId: string | null;
  hitStaticId: string | null;
}

/** Minimum horizontal overlap for a box to carry the body, m. */
const SUPPORT_OVERLAP = 0.03;
/** How far below a top surface the body's underside may already be and still land on it, m. */
const LANDING_TOLERANCE = 0.06;
/** Vertical clearance below which side contact is ignored (the body is resting on that surface), m. */
const RESTING_TOLERANCE = 0.03;

export class CargoWorld {
  readonly statics: StaticBox[] = [];
  readonly containers = new Map<string, WorldContainer>();
  rules: CargoWorldRules = {};
  /** Bumped whenever a resting container or static box changes, for render sync. */
  version = 0;

  constructor(
    /** Lowest support anywhere (open ground or seabed), m. */
    public floorHeight = 0,
  ) {}

  addStatic(box: Omit<StaticBox, 'enabled'> & { enabled?: boolean }): StaticBox {
    const b: StaticBox = { enabled: true, ...box };
    this.statics.push(b);
    this.version++;
    return b;
  }

  setStaticEnabled(id: string, enabled: boolean): void {
    const b = this.statics.find((s) => s.id === id);
    if (b && b.enabled !== enabled) {
      b.enabled = enabled;
      this.version++;
    }
  }

  /** Remove a static box (a truck that has left the berth). */
  removeStatic(id: string): void {
    const i = this.statics.findIndex((s) => s.id === id);
    if (i >= 0) {
      this.statics.splice(i, 1);
      this.version++;
    }
  }

  addContainer(c: WorldContainer): void {
    this.containers.set(c.instance.containerId, c);
    this.version++;
  }

  removeContainer(id: string): void {
    if (this.containers.delete(id)) this.version++;
  }

  get(id: string): WorldContainer | undefined {
    return this.containers.get(id);
  }

  touch(): void {
    this.version++;
  }

  /** Highest surface under a footprint that a body with this underside can land on. */
  supportBelow(foot: Footprint, previousBottom: number, excludeId: string | null): SupportResult {
    let best: SupportResult = { height: this.floorHeight, containerId: null, staticId: null };
    const reach = previousBottom + LANDING_TOLERANCE;
    for (const b of this.statics) {
      if (!b.enabled || b.max.y > reach || b.max.y <= best.height) continue;
      const o = footprintOverlap(foot, boxFootprint(b));
      if (o && o.depth > SUPPORT_OVERLAP) best = { height: b.max.y, containerId: null, staticId: b.id };
    }
    for (const c of this.containers.values()) {
      if (c.attached || c.instance.containerId === excludeId) continue;
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      if (top > reach || top <= best.height) continue;
      const o = footprintOverlap(foot, footprintOf(c.position, c.yaw, c.instance.type.dimensions));
      if (o && o.depth > SUPPORT_OVERLAP) best = { height: top, containerId: c.instance.containerId, staticId: null };
    }
    return best;
  }

  /**
   * Side contact: the body (footprint between `bottom` and `top`) overlapping
   * any box it is not resting on. Returns the push that separates it, or null.
   */
  sideContact(foot: Footprint, bottom: number, top: number, excludeId: string | null): ContactResult | null {
    let result: ContactResult | null = null;
    let deepest = 0;
    const consider = (o: Overlap | null, containerId: string | null, staticId: string | null) => {
      if (!o || o.depth <= 0.002 || o.depth <= deepest) return;
      deepest = o.depth;
      result = { pushX: o.nx * o.depth, pushZ: o.nz * o.depth, nx: o.nx, nz: o.nz, hitContainerId: containerId, hitStaticId: staticId };
    };
    for (const b of this.statics) {
      if (!b.enabled || b.max.y <= bottom + RESTING_TOLERANCE || b.min.y >= top - RESTING_TOLERANCE) continue;
      consider(footprintOverlap(foot, boxFootprint(b)), null, b.id);
    }
    for (const c of this.containers.values()) {
      if (c.attached || c.instance.containerId === excludeId) continue;
      const h = c.instance.type.dimensions.height / 2;
      if (c.position.y + h <= bottom + RESTING_TOLERANCE || c.position.y - h >= top - RESTING_TOLERANCE) continue;
      consider(footprintOverlap(foot, footprintOf(c.position, c.yaw, c.instance.type.dimensions)), c.instance.containerId, null);
    }
    return result;
  }

  /**
   * The resting container a spreader footprint is sitting on or hovering
   * over: the highest container roof under it, at or below `bottom`.
   */
  containerBelow(foot: Footprint, bottom: number, excludeId: string | null): WorldContainer | null {
    let best: WorldContainer | null = null;
    let bestTop = -Infinity;
    let bestDist = Infinity;
    for (const c of this.containers.values()) {
      if (c.attached || c.instance.containerId === excludeId) continue;
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      if (top > bottom + LANDING_TOLERANCE || top < bestTop - 0.05) continue;
      const o = footprintOverlap(foot, footprintOf(c.position, c.yaw, c.instance.type.dimensions));
      if (!o || o.depth < 0.3) continue;
      // Highest roof wins; between roofs at the same height, the nearest centre.
      const dist = Math.hypot(c.position.x - foot.x, c.position.z - foot.z);
      if (top > bestTop + 0.05 || dist < bestDist) {
        best = c;
        bestTop = Math.max(top, bestTop);
        bestDist = dist;
      }
    }
    return best;
  }

  /** The highest resting container whose roof is directly under a point (the spreader's centre), at or below `bottom`. */
  containerUnderPoint(p: { x: number; z: number }, bottom: number, excludeId: string | null): WorldContainer | null {
    let best: WorldContainer | null = null;
    let bestTop = -Infinity;
    for (const c of this.containers.values()) {
      if (c.attached || c.instance.containerId === excludeId) continue;
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      if (top > bottom + LANDING_TOLERANCE || top <= bestTop) continue;
      if (pointFootprintDistance(p, footprintOf(c.position, c.yaw, c.instance.type.dimensions)) > 0) continue;
      best = c;
      bestTop = top;
    }
    return best;
  }

  /** Something resting on top of this container (its roof is not free). */
  hasLoadOnTop(c: WorldContainer): boolean {
    const top = c.position.y + c.instance.type.dimensions.height / 2;
    const foot = footprintOf(c.position, c.yaw, c.instance.type.dimensions);
    for (const o of this.containers.values()) {
      if (o === c || o.attached) continue;
      const bottom = o.position.y - o.instance.type.dimensions.height / 2;
      if (Math.abs(bottom - top) > 0.05) continue;
      const ov = footprintOverlap(foot, footprintOf(o.position, o.yaw, o.instance.type.dimensions));
      if (ov && ov.depth > SUPPORT_OVERLAP) return true;
    }
    return false;
  }
}

export const dimsOf = (c: WorldContainer): BoxDimensions => c.instance.type.dimensions;
