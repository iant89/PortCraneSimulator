import type { CargoWorld, Footprint, StaticBox, WorldContainer } from '../simulation/CargoWorld';
import { footprintOf } from '../simulation/CargoWorld';
import { laneCentreX, type TruckConfig } from './TruckConfig';

/**
 * Quay trucks (spec §13, §27 TruckSystem): tractor-trailer units that drive
 * in from the terminal road, steer into a lane under the crane, brake to a
 * stop with the chassis under the spreader, wait for the crane, and drive
 * away once the transfer is complete.
 *
 * Each truck is a kinematic bicycle model (drive axle reference, front-wheel
 * steering with a rate limit and lock) towing an articulated trailer on the
 * fifth wheel. A pure-pursuit driver follows the route, limits speed for
 * curves and for the truck ahead, and brakes to its stop point. The tractor,
 * cab and chassis are solid boxes in the cargo world, so a hoisted load can
 * land on the chassis cones or strike the truck.
 */

export type TruckMission = 'DISCHARGE' | 'EXPORT';
export type TruckState = 'INBOUND' | 'PARKED' | 'UNLOCKING' | 'READY' | 'SECURING' | 'DEPARTING' | 'GONE';

interface PathPoint {
  x: number;
  z: number;
  /** Arc length from the start, m. */
  s: number;
  /** Speed limit at this point (segment limit and curvature), m/s. */
  vmax: number;
}

/** Where a box sits on the chassis, in the trailer frame. */
export interface CargoOffset {
  across: number;
  along: number;
  yaw: number;
}

export interface Truck {
  id: string;
  plate: string;
  mission: TruckMission;
  lane: number;
  /** Berth z the chassis centre stops at. */
  stopZ: number;
  state: TruckState;
  cargoId: string | null;
  cargoOffset: CargoOffset;
  /** Drive axle position and heading (0 = +z, toward +x positive). */
  x: number;
  z: number;
  heading: number;
  trailerHeading: number;
  speed: number;
  /** Front wheel steering angle, rad. */
  steer: number;
  /** Wheel roll angles, rad. */
  wheelAngle: number;
  trailerWheelAngle: number;
  braking: boolean;
  /** Progress along the route, m. */
  s: number;
  stopS: number;
  laneEndS: number;
  timer: number;
  /** Why the driver is holding, if he is. */
  holding: string | null;
  /** Horn blasts still to sound before the truck pulls out. */
  honksLeft: number;
  /** Blasts sounded so far (the renderer plays one per increment). */
  honkCount: number;
  honkTimer: number;
  path: PathPoint[];
  statics: { deck: StaticBox; chassis: StaticBox; cab: StaticBox };
}

export type TruckEventType = 'ARRIVED' | 'READY' | 'SECURED' | 'DEPARTED' | 'GONE';
export interface TruckEvent {
  type: TruckEventType;
  truck: Truck;
}

export interface TruckContext {
  /** The spreader and any load are clear of this truck (the driver may work and drive). */
  overheadClear(t: Truck): boolean;
  /** Reason the driver must stop where he is (e.g. a load coming down ahead), or null. */
  hold(t: Truck): string | null;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (t: number) => t * t * (3 - 2 * t);
/** Seconds between horn blasts before a truck pulls out. */
const HONK_INTERVAL = 0.75;
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

export class TruckSystem {
  readonly trucks: Truck[] = [];
  context: TruckContext = { overheadClear: () => true, hold: () => null };
  listener: ((e: TruckEvent) => void) | null = null;
  time = 0;
  private serial = 0;
  private lastSpawn = -Infinity;

  constructor(
    readonly world: CargoWorld,
    readonly cfg: TruckConfig,
  ) {}

  // ---------------------------------------------------------------------------
  // Geometry
  // ---------------------------------------------------------------------------

  /** Drive axle position at the stop, ahead of the chassis centre. */
  private get axleAheadOfCentre(): number {
    const tr = this.cfg.trailer;
    return tr.length / 2 - tr.kingpinFromFront - this.cfg.tractor.fifthWheelAhead;
  }

  kingpin(t: Truck): { x: number; z: number } {
    const a = this.cfg.tractor.fifthWheelAhead;
    return { x: t.x + Math.sin(t.heading) * a, z: t.z + Math.cos(t.heading) * a };
  }

  /** Chassis centre and heading. */
  trailerPose(t: Truck): { x: number; z: number; yaw: number } {
    const k = this.kingpin(t);
    const back = this.cfg.trailer.length / 2 - this.cfg.trailer.kingpinFromFront;
    return { x: k.x - Math.sin(t.trailerHeading) * back, z: k.z - Math.cos(t.trailerHeading) * back, yaw: t.trailerHeading };
  }

  trailerFootprint(t: Truck): Footprint {
    const p = this.trailerPose(t);
    return footprintOf(p, p.yaw, { width: this.cfg.trailer.width, length: this.cfg.trailer.length });
  }

  tractorFootprint(t: Truck): Footprint {
    const tc = this.cfg.tractor;
    const mid = (tc.wheelbase + tc.frontOverhang - tc.rearOverhang) / 2;
    const c = { x: t.x + Math.sin(t.heading) * mid, z: t.z + Math.cos(t.heading) * mid };
    return footprintOf(c, t.heading, { width: tc.width, length: tc.wheelbase + tc.frontOverhang + tc.rearOverhang });
  }

  /** Front bumper of the tractor. */
  front(t: Truck): { x: number; z: number } {
    const d = this.cfg.tractor.wheelbase + this.cfg.tractor.frontOverhang;
    return { x: t.x + Math.sin(t.heading) * d, z: t.z + Math.cos(t.heading) * d };
  }

  /** Points along a truck's body, for following distance. */
  private bodyPoints(t: Truck): Array<{ x: number; z: number }> {
    const p = this.trailerPose(t);
    const hl = this.cfg.trailer.length / 2;
    const tz = { x: Math.sin(p.yaw), z: Math.cos(p.yaw) };
    return [
      this.front(t),
      { x: t.x, z: t.z },
      { x: p.x + tz.x * hl * 0.5, z: p.z + tz.z * hl * 0.5 },
      { x: p.x, z: p.z },
      { x: p.x - tz.x * hl * 0.5, z: p.z - tz.z * hl * 0.5 },
      { x: p.x - tz.x * hl, z: p.z - tz.z * hl },
    ];
  }

  /** World pose of a box on the chassis. */
  cargoPose(t: Truck, c: WorldContainer): { x: number; y: number; z: number; yaw: number } {
    const p = this.trailerPose(t);
    const o = t.cargoOffset;
    const cs = Math.cos(p.yaw);
    const sn = Math.sin(p.yaw);
    return {
      x: p.x + o.across * cs + o.along * sn,
      y: this.cfg.trailer.deckHeight + c.instance.type.dimensions.height / 2,
      z: p.z - o.across * sn + o.along * cs,
      yaw: p.yaw + o.yaw,
    };
  }

  /** A box's offset in the trailer frame, from its world pose. */
  offsetOf(t: Truck, pos: { x: number; z: number }, yaw: number): CargoOffset {
    const p = this.trailerPose(t);
    const dx = pos.x - p.x;
    const dz = pos.z - p.z;
    const cs = Math.cos(p.yaw);
    const sn = Math.sin(p.yaw);
    return { across: dx * cs - dz * sn, along: dx * sn + dz * cs, yaw: wrap(yaw - p.yaw) };
  }

  // ---------------------------------------------------------------------------
  // Routes
  // ---------------------------------------------------------------------------

  private buildPath(laneX: number, stopZ: number): { path: PathPoint[]; stopS: number; laneEndS: number } {
    const r = this.cfg.route;
    const d = this.cfg.drive;
    const stopAxleZ = stopZ + this.axleAheadOfCentre;
    const raw: Array<{ x: number; z: number; v: number }> = [];
    const line = (x0: number, z0: number, x1: number, z1: number, v: number, curve: boolean) => {
      const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, z1 - z0)));
      for (let i = raw.length ? 1 : 0; i <= n; i++) {
        const f = i / n;
        raw.push({ x: x0 + (x1 - x0) * (curve ? smooth(f) : f), z: z0 + (z1 - z0) * f, v });
      }
    };
    line(r.roadX, stopZ - r.spawnBack, r.roadX, stopZ - r.laneInStart, d.roadSpeed, false);
    line(r.roadX, stopZ - r.laneInStart, laneX, stopZ - r.laneInEnd, d.laneSpeed, true);
    line(laneX, stopZ - r.laneInEnd, laneX, stopZ + r.laneOutStart, d.laneSpeed, false);
    line(laneX, stopZ + r.laneOutStart, r.roadX, stopZ + r.laneOutEnd, d.laneSpeed, true);
    line(r.roadX, stopZ + r.laneOutEnd, r.roadX, stopZ + r.despawnAhead, d.roadSpeed, false);
    const path: PathPoint[] = [];
    let s = 0;
    for (let i = 0; i < raw.length; i++) {
      if (i > 0) s += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z);
      path.push({ x: raw[i].x, z: raw[i].z, s, vmax: raw[i].v });
    }
    // Curvature speed limit from the turning angle between neighbouring segments.
    for (let i = 1; i < path.length - 1; i++) {
      const a = path[i - 1];
      const b = path[i];
      const c = path[i + 1];
      const h1 = Math.atan2(b.x - a.x, b.z - a.z);
      const h2 = Math.atan2(c.x - b.x, c.z - b.z);
      const k = Math.abs(wrap(h2 - h1)) / Math.max(1e-6, (c.s - a.s) / 2);
      if (k > 1e-4) b.vmax = Math.min(b.vmax, Math.sqrt(d.lateralAccel / k));
    }
    const stopS = this.sAtZ(path, laneX, stopAxleZ);
    const laneEndS = this.sAtZ(path, laneX, stopZ + r.laneOutStart);
    return { path, stopS, laneEndS };
  }

  /** Arc length of the in-lane straight point at a given z. */
  private sAtZ(path: PathPoint[], laneX: number, z: number): number {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      if (Math.abs(a.x - laneX) < 1e-6 && Math.abs(b.x - laneX) < 1e-6 && a.z <= z && b.z >= z) return a.s + (z - a.z);
    }
    throw new Error('Stop point not on the lane straight');
  }

  private pointAt(path: PathPoint[], s: number): { x: number; z: number } {
    if (s <= 0) return path[0];
    const last = path[path.length - 1];
    if (s >= last.s) {
      const prev = path[path.length - 2];
      const h = Math.atan2(last.x - prev.x, last.z - prev.z);
      return { x: last.x + Math.sin(h) * (s - last.s), z: last.z + Math.cos(h) * (s - last.s) };
    }
    let lo = 0;
    let hi = path.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (path[mid].s <= s) lo = mid;
      else hi = mid;
    }
    const a = path[lo];
    const b = path[hi];
    const f = (s - a.s) / Math.max(1e-9, b.s - a.s);
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f };
  }

  /** Project the drive axle onto the route near the last known progress. */
  private project(t: Truck): number {
    const path = t.path;
    let best = t.s;
    let bestD = Infinity;
    let i0 = 0;
    while (i0 < path.length - 1 && path[i0 + 1].s < t.s - 3) i0++;
    for (let i = i0; i < path.length - 1 && path[i].s < t.s + 12; i++) {
      const a = path[i];
      const b = path[i + 1];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const len2 = ex * ex + ez * ez;
      const f = Math.max(0, Math.min(1, ((t.x - a.x) * ex + (t.z - a.z) * ez) / len2));
      const px = a.x + ex * f;
      const pz = a.z + ez * f;
      const dd = (t.x - px) ** 2 + (t.z - pz) ** 2;
      if (dd < bestD) {
        bestD = dd;
        best = a.s + f * Math.sqrt(len2);
      }
    }
    return Math.max(t.s, best);
  }

  // ---------------------------------------------------------------------------
  // Fleet
  // ---------------------------------------------------------------------------

  active(): Truck[] {
    return this.trucks.filter((t) => t.state !== 'GONE');
  }

  get(id: string): Truck | undefined {
    return this.trucks.find((t) => t.id === id);
  }

  truckCarrying(containerId: string): Truck | undefined {
    return this.trucks.find((t) => t.cargoId === containerId && t.state !== 'GONE');
  }

  /** A truck is still on its lane (inbound, at the crane, or not yet turned out). */
  laneOccupied(lane: number): boolean {
    return this.trucks.some((t) => t.lane === lane && t.state !== 'GONE' && t.s < t.laneEndS + this.cfg.trailer.length);
  }

  /** Free service lane, in preference order, or null. */
  freeLane(): number | null {
    return this.cfg.quay.serviceLanes.find((l) => !this.laneOccupied(l)) ?? null;
  }

  /** A new truck may join the road now (headway and spacing at the gate). */
  canDispatch(): boolean {
    return this.time - this.lastSpawn >= this.cfg.quay.spawnHeadway && this.freeLane() !== null;
  }

  /** Send a truck to a lane, stopping with its chassis centre at `stopZ`. Carries `cargo` if given. */
  dispatch(mission: TruckMission, stopZ: number, cargo: WorldContainer | null = null, lane = this.freeLane()): Truck {
    if (lane === null) throw new Error('No free quay lane');
    const laneX = laneCentreX(this.cfg, lane);
    const { path, stopS, laneEndS } = this.buildPath(laneX, stopZ);
    const n = this.serial++;
    const plate = `${PLATE_LETTERS[(n * 7) % PLATE_LETTERS.length]}${PLATE_LETTERS[(n * 11 + 5) % PLATE_LETTERS.length]} ${String(100 + ((n * 487 + 211) % 900))}`;
    const id = `truck-${n}`;
    const box = (kind: string): StaticBox => this.world.addStatic({ id: `${id}-${kind}`, kind: 'TRUCK', min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } });
    const start = path[0];
    const t: Truck = {
      id,
      plate,
      mission,
      lane,
      stopZ,
      state: 'INBOUND',
      cargoId: cargo?.instance.containerId ?? null,
      cargoOffset: { across: 0, along: 0, yaw: 0 },
      x: start.x,
      z: start.z + this.axleAheadOfCentre + 1,
      heading: 0,
      trailerHeading: 0,
      speed: this.cfg.drive.roadSpeed * 0.6,
      steer: 0,
      wheelAngle: 0,
      trailerWheelAngle: 0,
      braking: false,
      s: 0,
      stopS,
      laneEndS,
      timer: 0,
      holding: null,
      honksLeft: 0,
      honkCount: 0,
      honkTimer: 0,
      path,
      statics: { deck: box('deck'), chassis: box('chassis'), cab: box('cab') },
    };
    t.s = this.project(t);
    this.trucks.push(t);
    this.lastSpawn = this.time;
    this.placeStatics(t);
    if (cargo) this.carry(t, cargo);
    return t;
  }

  /** The crane landed and released a box on this truck. */
  cargoPlaced(t: Truck, c: WorldContainer): void {
    t.cargoId = c.instance.containerId;
    t.cargoOffset = this.offsetOf(t, c.position, c.yaw);
    t.state = 'SECURING';
    t.timer = this.cfg.driver.secureTime;
  }

  /** The crane lifted the box off this truck. */
  cargoLifted(containerId: string): Truck | undefined {
    const t = this.truckCarrying(containerId);
    if (t) t.cargoId = null;
    return t;
  }

  /** Send an idle truck away empty (no more cargo for it). */
  sendAway(t: Truck): void {
    if (t.state === 'PARKED' && !t.cargoId) this.depart(t);
  }

  /** Empty and parked under the crane, waiting for a discharged box. */
  accepting(t: Truck): boolean {
    return t.mission === 'DISCHARGE' && t.state === 'PARKED' && t.cargoId === null;
  }

  status(t: Truck): string {
    switch (t.state) {
      case 'INBOUND':
        return t.holding ? `Holding: ${t.holding}` : t.s > t.stopS - 30 ? 'Positioning under the crane' : 'Inbound';
      case 'PARKED':
        return t.mission === 'DISCHARGE' ? 'Waiting for a box' : 'Parked';
      case 'UNLOCKING':
        return 'Driver unlocking chassis twistlocks';
      case 'READY':
        return t.cargoId ? 'Ready: box unlocked for the crane' : 'Waiting for the spreader to clear';
      case 'SECURING':
        return this.context.overheadClear(t) ? 'Driver locking chassis twistlocks' : 'Waiting for the spreader to clear';
      case 'DEPARTING':
        return t.holding ? `Holding: ${t.holding}` : 'Departing';
      default:
        return 'Gone';
    }
  }

  // ---------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------

  step(dt: number): void {
    this.time += dt;
    for (const t of this.trucks) {
      if (t.state === 'GONE') continue;
      this.stepWork(t, dt);
      if (t.state === 'DEPARTING' && t.honksLeft > 0) {
        // Three blasts of the horn, then the truck pulls out.
        t.speed = 0;
        t.braking = true;
        t.honkTimer -= dt;
        if (t.honkTimer <= 0) {
          t.honksLeft--;
          t.honkCount++;
          t.honkTimer = HONK_INTERVAL;
        }
      } else if (t.state === 'INBOUND' || t.state === 'DEPARTING') this.drive(t, dt);
      else {
        t.speed = 0;
        t.braking = true;
      }
    }
  }

  private emit(type: TruckEventType, t: Truck): void {
    this.listener?.({ type, truck: t });
  }

  /** Driver work at the crane. */
  private stepWork(t: Truck, dt: number): void {
    const clear = () => this.context.overheadClear(t);
    switch (t.state) {
      case 'PARKED':
        if (t.mission === 'EXPORT' && t.cargoId) {
          t.state = 'UNLOCKING';
          t.timer = this.cfg.driver.unlockTime;
        } else if (t.mission === 'EXPORT' && !t.cargoId && clear()) this.depart(t);
        break;
      case 'UNLOCKING':
        t.timer -= dt;
        if (t.timer <= 0) {
          t.state = 'READY';
          this.emit('READY', t);
        }
        break;
      case 'READY':
        if (!t.cargoId && clear()) this.depart(t);
        break;
      case 'SECURING':
        // The driver will not go to the chassis under a hanging spreader.
        if (clear()) t.timer -= dt;
        if (t.timer <= 0 && clear()) {
          this.emit('SECURED', t);
          this.depart(t);
        }
        break;
    }
  }

  private depart(t: Truck): void {
    t.state = 'DEPARTING';
    t.honksLeft = 3;
    t.honkTimer = 0;
    this.emit('DEPARTED', t);
  }

  private drive(t: Truck, dt: number): void {
    const tc = this.cfg.tractor;
    const d = this.cfg.drive;
    const path = t.path;
    const last = path[path.length - 1];

    // Speed the driver wants: route limits ahead within braking distance.
    let vt = Infinity;
    const horizon = (t.speed * t.speed) / (2 * d.braking) + 8;
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      if (p.s < t.s - 1) continue;
      if (p.s > t.s + horizon) break;
      vt = Math.min(vt, Math.sqrt(p.vmax * p.vmax + 2 * d.braking * Math.max(0, p.s - t.s)));
    }
    if (t.state === 'INBOUND') {
      const rem = t.stopS - t.s;
      vt = Math.min(vt, Math.sqrt(2 * d.braking * Math.max(0, rem)), d.approachSpeed + 0.5 * Math.max(0, rem));
      if (rem > d.stopTolerance) vt = Math.max(vt, 0.12);
    }
    // Keep a gap behind any truck ahead.
    const gap = this.gapAhead(t);
    if (gap < Infinity) vt = Math.min(vt, Math.sqrt(2 * d.braking * Math.max(0, gap - d.followGap)));
    t.holding = this.context.hold(t);
    if (t.holding) vt = 0;
    if (!Number.isFinite(vt)) vt = d.roadSpeed;

    let a = Math.max(-d.maxBraking, Math.min(d.acceleration, 2 * (vt - t.speed)));
    if (t.state === 'INBOUND' && !t.holding) {
      // Brake for the stop mark: the deceleration that brings the truck to rest exactly on it.
      const rem = t.stopS - t.s;
      const need = rem > d.stopTolerance ? (t.speed * t.speed) / (2 * rem) : d.maxBraking;
      if (need > 0.8 * d.braking) a = Math.min(a, -Math.min(d.maxBraking, need));
    }
    // Stopping for a hold or the truck ahead: firm, steady braking down to rest.
    if (vt <= 1e-6) a = Math.min(a, -Math.min(d.maxBraking, 1.5 * d.braking));
    t.braking = a < -0.05;
    t.speed = Math.max(0, t.speed + a * dt);

    // Pure pursuit steering.
    const ld = d.lookahead + d.lookaheadGain * t.speed;
    const target = this.pointAt(path, t.s + ld);
    const alpha = wrap(Math.atan2(target.x - t.x, target.z - t.z) - t.heading);
    const want = Math.max(-tc.maxSteer, Math.min(tc.maxSteer, Math.atan2(2 * tc.wheelbase * Math.sin(alpha), ld)));
    const maxStep = tc.steerRate * dt;
    t.steer += Math.max(-maxStep, Math.min(maxStep, want - t.steer));

    // Kinematic bicycle for the tractor, hitch kinematics for the trailer.
    const v = t.speed;
    t.x += Math.sin(t.heading) * v * dt;
    t.z += Math.cos(t.heading) * v * dt;
    t.heading = wrap(t.heading + (v / tc.wheelbase) * Math.tan(t.steer) * dt);
    t.trailerHeading = wrap(t.trailerHeading + (v / this.cfg.trailer.kingpinToAxle) * Math.sin(t.heading - t.trailerHeading) * dt);
    t.wheelAngle += (v * dt) / tc.wheelRadius;
    t.trailerWheelAngle += (v * dt) / this.cfg.trailer.wheelRadius;
    t.s = this.project(t);

    if (t.state === 'INBOUND' && t.stopS - t.s <= d.stopTolerance && t.speed === 0) {
      t.braking = true;
      t.state = 'PARKED';
      this.emit('ARRIVED', t);
    }
    if (t.state === 'DEPARTING' && t.s >= last.s - 1) {
      t.state = 'GONE';
      for (const b of Object.values(t.statics)) this.world.removeStatic(b.id);
      if (t.cargoId) this.world.removeContainer(t.cargoId);
      this.emit('GONE', t);
      return;
    }
    this.placeStatics(t);
    if (t.cargoId) {
      const c = this.world.get(t.cargoId);
      if (c && !c.attached) this.carry(t, c);
    }
  }

  /** Distance from this truck's front bumper to the nearest part of a truck ahead in its path. */
  private gapAhead(t: Truck): number {
    const f = this.front(t);
    const hx = Math.sin(t.heading);
    const hz = Math.cos(t.heading);
    let gap = Infinity;
    for (const o of this.trucks) {
      if (o === t || o.state === 'GONE') continue;
      for (const p of this.bodyPoints(o)) {
        const dx = p.x - f.x;
        const dz = p.z - f.z;
        const along = dx * hx + dz * hz;
        const lateral = Math.abs(dx * hz - dz * hx);
        if (along > -0.5 && along < 45 && lateral < this.cfg.tractor.width) gap = Math.min(gap, along);
      }
    }
    return gap;
  }

  private carry(t: Truck, c: WorldContainer): void {
    const p = this.cargoPose(t, c);
    c.position = { x: p.x, y: p.y, z: p.z };
    c.yaw = p.yaw;
  }

  /** Move the truck's solid boxes to its current pose (axis-aligned bounds of each part). */
  private placeStatics(t: Truck): void {
    const tc = this.cfg.tractor;
    const tr = this.cfg.trailer;
    const set = (b: StaticBox, cx: number, cz: number, yaw: number, hx: number, hz: number, y0: number, y1: number) => {
      const c = Math.abs(Math.cos(yaw));
      const s = Math.abs(Math.sin(yaw));
      const ex = c * hx + s * hz;
      const ez = s * hx + c * hz;
      b.min = { x: cx - ex, y: y0, z: cz - ez };
      b.max = { x: cx + ex, y: y1, z: cz + ez };
    };
    const p = this.trailerPose(t);
    set(t.statics.deck, p.x, p.z, p.yaw, tr.width / 2, tr.length / 2, tr.deckHeight - 0.4, tr.deckHeight);
    const hx = Math.sin(t.heading);
    const hz = Math.cos(t.heading);
    const chassisMid = (tc.wheelbase + tc.frontOverhang - tc.rearOverhang) / 2;
    const chassisHalf = (tc.wheelbase + tc.frontOverhang + tc.rearOverhang) / 2;
    set(t.statics.chassis, t.x + hx * chassisMid, t.z + hz * chassisMid, t.heading, tc.width / 2, chassisHalf, 0.3, tc.chassisHeight);
    const cabRear = tc.wheelbase - 1.3;
    const cabLen = tc.wheelbase + tc.frontOverhang - cabRear;
    const cabMid = cabRear + cabLen / 2;
    set(t.statics.cab, t.x + hx * cabMid, t.z + hz * cabMid, t.heading, tc.width / 2, cabLen / 2, 0.3, tc.cabHeight);
  }
}
