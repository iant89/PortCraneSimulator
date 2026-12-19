import { SeededRandom } from '../../engine/math/random';
import { approach, clamp } from '../../engine/math/scalar';
import type { Quat } from '../../engine/math/quat';
import type { Vec3 } from '../../engine/math/vec3';
import { generatePortCall, getVesselClass } from '../cargo/CargoGenerator';
import { BERTH_PLACEMENT, QUAY_EDGE_X, QUAY_TOP_Y, ShipOperations } from '../cargo/ShipOperations';
import { VesselGeometry } from '../cargo/Vessel';
import { cloneCraneConfig, type CraneConfig } from '../crane/CraneConfig';
import type { CraneInput } from '../input/CraneInput';
import type { CraneRenderState } from '../simulation/CraneSimulation';
import { footprintOf, type CargoWorld, type Footprint, type WorldContainer } from '../simulation/CargoWorld';
import { ARCADE_CONFIG, type ArcadeConfig } from './arcadeConfig';
import { ArcadeScoring, type DeliveryScore, type ScoringEvent } from './ArcadeScoring';

/** Standard spreader frame width, m. */
const SPREADER_WIDTH = 2.438;
const FORTY_FOOT = 12.192;
const TELESCOPE_SPEED = 10;
/** Lowest a body may hang over open water, m. */
const WATER_FLOOR = -2;

export type ArcadeTruckState = 'ARRIVING' | 'WAITING' | 'LOADED' | 'LEAVING' | 'GONE';

/** A quay truck in arcade mode: drives straight up its lane, follows the crane, takes a box and leaves. */
export interface ArcadeTruck {
  id: string;
  index: number;
  lane: number;
  /** Chassis (trailer) centre. Trucks face +z. */
  x: number;
  z: number;
  speed: number;
  state: ArcadeTruckState;
  /** Where it parks relative to the row being worked, m. */
  offset: number;
  /** Where it is parked (or heading to park) along the berth, m. */
  parkZ: number;
  cargoId: string | null;
  timer: number;
}

export type ArcadeEvent =
  | ScoringEvent
  | { type: 'GRAB'; containerId: string; hot: boolean }
  | { type: 'DROP'; containerId: string; truckId: string; score: DeliveryScore }
  | { type: 'HOT'; containerId: string }
  | { type: 'BUMP'; speed: number }
  | { type: 'TRUCK_ARRIVED'; truckId: string }
  | { type: 'ROW_CLEARED'; bay: number; bonus: number; next: number | null };

export interface ArcadeOptions {
  crane: CraneConfig;
  config?: ArcadeConfig;
  seed?: number;
  vesselClassId?: string;
}

/** Where the spreader would grab right now, for the reticle. */
export interface ArcadeAim {
  containerId: string | null;
  /** Lined up close enough that lowering onto it will grab. */
  lined: boolean;
  /** Surface straight below the spreader (reticle height), m. */
  surfaceY: number;
}

/**
 * Arcade Rush: the same berth, ship and cargo as the simulator, worked by a
 * kinematic hot-rod crane. Any free box on the ship can be taken in any
 * order; get the spreader close and it grabs, get the box close to a waiting
 * truck and it drops. No lashing, no crew clearance, no damage: just speed.
 */
export class ArcadeGame {
  readonly cfg: ArcadeConfig;
  readonly crane: CraneConfig;
  readonly ops: ShipOperations;
  readonly world: CargoWorld;
  readonly scoring: ArcadeScoring;
  readonly trucks: ArcadeTruck[] = [];
  /** Free (reachable, nothing on top) boxes on the ship. */
  readonly free = new Set<string>();
  /** Free boxes in the row being worked: the only ones the spreader will take. */
  readonly grabbable = new Set<string>();
  /** The row (bay across the ship) being emptied before the crane moves on. */
  activeBay = 0;
  rowsCleared = 0;
  /** Deck boxes per bay (those with nothing but boxes above them). */
  private readonly deckBoxes = new Map<number, string[]>();
  /** Boxes worth double, with seconds left. */
  readonly hot = new Map<string, number>();

  trolley = 0;
  gantry = 0;
  /** Underside of the spreader frame, m. */
  spreaderBottom = 0;
  trolleyVelocity = 0;
  gantryVelocity = 0;
  hoistVelocity = 0;
  spreaderLength = FORTY_FOOT;
  attachedId: string | null = null;
  lockProgress = 0;
  aim: ArcadeAim = { containerId: null, lined: false, surfaceY: 0 };
  time = 0;
  input: CraneInput = { trolleyHorizontal: 0, trolleyVertical: 0, hoist: 0, emergencyStop: false, spreaderLock: false, spreaderUnlock: false };

  private autoRaise = 0;
  private readonly events: ArcadeEvent[] = [];
  private readonly rng: SeededRandom;
  private truckSeq = 0;
  private hotTimer = 4;
  private lastBump = -1;
  private readonly gantryRange: [number, number];
  private readonly suspensionHeight: number;
  private readonly spreaderHeight: number;
  private readonly deckHeight: number;
  private readonly trailer: { length: number; width: number };
  private focusId: string;

  constructor(options: ArcadeOptions) {
    this.cfg = options.config ?? ARCADE_CONFIG;
    const seed = options.seed ?? Math.floor(Math.random() * 100000);
    this.rng = new SeededRandom(seed * 13 + 5);
    const vessel = getVesselClass(options.vesselClassId ?? 'regional-carrier');
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { seed, importShare: 0.3, exports: 0, hatchWorkBays: 0 });
    this.crane = cloneCraneConfig(options.crane);
    this.ops = new ShipOperations(plan, this.crane);
    this.world = this.ops.world;
    this.scoring = new ArcadeScoring(this.cfg);
    this.gantryRange = this.ops.gantryRange();
    this.suspensionHeight = this.crane.structure.suspensionHeight;
    this.spreaderHeight = this.crane.structure.spreaderHeight;
    this.deckHeight = this.ops.truckConfig.trailer.deckHeight;
    this.trailer = { length: this.ops.truckConfig.trailer.length, width: this.ops.truckConfig.trailer.width };

    // Arcade rules: no lashings, no simulator trucks.
    for (const c of this.world.containers.values()) this.ops.lashing.remove(c.instance.containerId);
    for (const t of this.ops.trucks.trucks) for (const b of Object.values(t.statics)) this.world.removeStatic(b.id);
    this.ops.trucks.trucks.length = 0;
    this.world.touch();
    this.indexDeck();
    this.activeBay = this.nextBay(0) ?? 0;
    this.refreshFree();

    // Start right above the free box nearest the quay in the first row: the first grab is two seconds away.
    const first = this.nearestFree(QUAY_EDGE_X, this.bayZ(this.activeBay));
    const c = first ? this.world.get(first)! : null;
    this.trolley = c ? c.position.x : 24;
    this.gantry = c ? c.position.z : 0;
    this.spreaderBottom = c ? c.position.y + c.instance.type.dimensions.height / 2 + 5 : 25;
    this.focusId = first ?? this.world.containers.keys().next().value!;
    if (c) this.spreaderLength = c.instance.type.dimensions.length;
    this.ops.craneZ = this.gantry;

    // Trucks already waiting under the crane.
    for (let i = 0; i < this.cfg.trucks.waiting; i++) this.spawnTruck(true);
    this.updateAim();
  }

  // ---------------------------------------------------------------------------

  get over(): boolean {
    return this.scoring.over;
  }

  get trolleyRange(): [number, number] {
    return [this.crane.trolley.travelMin, this.crane.trolley.travelMax];
  }

  drainEvents(): ArcadeEvent[] {
    const s = this.scoring.drainEvents();
    return [...this.events.splice(0, this.events.length), ...s];
  }

  /** Advance the game. Any dt is fine (sub-stepped to 1/120 s). */
  step(dt: number, input: CraneInput): void {
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.fixedStep(h, input);
  }

  private fixedStep(dt: number, raw: CraneInput): void {
    const input = this.over ? { ...raw, trolleyHorizontal: 0, trolleyVertical: 0, hoist: 0 } : raw;
    this.input = input;
    this.time += dt;
    if (!this.scoring.running && (Math.abs(input.trolleyHorizontal) > 0.05 || Math.abs(input.trolleyVertical) > 0.05 || Math.abs(input.hoist) > 0.05)) this.scoring.start();
    this.scoring.step(dt);
    this.stepCrane(dt, input);
    this.stepTrucks(dt);
    this.stepHot(dt);
    if (!this.over) {
      if (this.attachedId) this.tryDrop();
      else this.tryGrab();
    }
    this.lockProgress = approach(this.lockProgress, this.attachedId ? 1 : 0, dt / 0.15);
    this.updateAim();
    this.ops.craneZ = this.gantry;
  }

  // --- Crane --------------------------------------------------------------------

  private bodyDims(): { length: number; width: number; height: number } {
    const a = this.attachedId ? this.world.get(this.attachedId) : undefined;
    if (a) return a.instance.type.dimensions;
    return { length: this.spreaderLength, width: SPREADER_WIDTH, height: 0 };
  }

  /** Underside of whatever hangs from the ropes (the box, or the bare spreader). */
  get bodyBottom(): number {
    return this.spreaderBottom - this.bodyDims().height;
  }

  private footAt(x: number, z: number): Footprint {
    return footprintOf({ x, z }, 0, this.bodyDims());
  }

  /** Highest surface the hanging body can come down on here. */
  private supportAt(x: number, z: number): number {
    const foot = this.footAt(x, z);
    let h = this.world.supportBelow(foot, this.bodyBottom, this.attachedId).height;
    h = Math.max(h, x < QUAY_EDGE_X ? QUAY_TOP_Y : WATER_FLOOR);
    if (this.attachedId) {
      for (const t of this.trucks) {
        if (t.state !== 'WAITING' && t.state !== 'ARRIVING') continue;
        if (Math.abs(t.x - x) < (this.trailer.width + foot.hx * 2) / 2 && Math.abs(t.z - z) < (this.trailer.length + foot.hz * 2) / 2) h = Math.max(h, this.deckHeight);
      }
    }
    return h;
  }

  private blocked(x: number, z: number): boolean {
    const bottom = this.bodyBottom;
    return this.world.sideContact(this.footAt(x, z), bottom, this.spreaderBottom + this.spreaderHeight, this.attachedId) !== null;
  }

  private drive(v: number, command: number, maxSpeed: number, accel: number, braking: number, dt: number): number {
    const target = command * maxSpeed;
    const speedingUp = Math.sign(target) === Math.sign(v) && Math.abs(target) > Math.abs(v);
    return approach(v, target, (speedingUp || v === 0 ? accel : braking) * dt);
  }

  private stepCrane(dt: number, input: CraneInput): void {
    const c = this.cfg.crane;
    this.trolleyVelocity = this.drive(this.trolleyVelocity, input.trolleyVertical, c.trolley.maxSpeed, c.trolley.acceleration, c.trolley.braking, dt);
    this.gantryVelocity = this.drive(this.gantryVelocity, input.trolleyHorizontal, c.gantry.maxSpeed, c.gantry.acceleration, c.gantry.braking, dt);

    // Horizontal travel: stop against anything in the way (no damage in arcade).
    const [t0, t1] = this.trolleyRange;
    const nx = clamp(this.trolley + this.trolleyVelocity * dt, t0, t1);
    if (nx !== this.trolley) {
      if (this.blocked(nx, this.gantry)) this.bump('x');
      else this.trolley = nx;
    }
    if (nx === t0 || nx === t1) this.trolleyVelocity = 0;
    const [g0, g1] = this.gantryRange;
    const nz = clamp(this.gantry + this.gantryVelocity * dt, g0, g1);
    if (nz !== this.gantry) {
      if (this.blocked(this.trolley, nz)) this.bump('z');
      else this.gantry = nz;
    }
    if (nz === g0 || nz === g1) this.gantryVelocity = 0;

    // Hoist (+ raise). A short automatic pop after each grab and drop keeps things moving.
    const command = input.hoist;
    if (command < -0.05) this.autoRaise = 0;
    const maxSpeed = command >= 0 ? c.hoist.raiseSpeed : c.hoist.lowerSpeed;
    let target = command * maxSpeed;
    if (this.autoRaise > 0) target = Math.max(target, c.hoist.raiseSpeed * 0.75);
    const speedingUp = Math.abs(target) > Math.abs(this.hoistVelocity) && Math.sign(target) === Math.sign(this.hoistVelocity || target);
    this.hoistVelocity = approach(this.hoistVelocity, target, (speedingUp ? c.hoist.acceleration : c.hoist.braking) * dt);
    const top = this.suspensionHeight - c.hoist.topClearance - this.spreaderHeight;
    let bottom = this.spreaderBottom + this.hoistVelocity * dt;
    if (this.hoistVelocity > 0) this.autoRaise = Math.max(0, this.autoRaise - this.hoistVelocity * dt);
    if (bottom > top) {
      bottom = top;
      this.hoistVelocity = Math.min(0, this.hoistVelocity);
      this.autoRaise = 0;
    }
    const support = this.supportAt(this.trolley, this.gantry) + this.bodyDims().height;
    if (bottom < support) {
      // Never let the body sink into what it is over; a box landing on top of a box does nothing (find a truck).
      bottom = support;
      if (this.hoistVelocity < -3) this.bump('y');
      this.hoistVelocity = Math.max(0, this.hoistVelocity);
    }
    this.spreaderBottom = bottom;

    // Telescope to the box below (or the one carried).
    const a = this.attachedId ? this.world.get(this.attachedId) : undefined;
    const under = a ?? this.world.containerUnderPoint({ x: this.trolley, z: this.gantry }, this.spreaderBottom, null);
    const lengthTarget = under ? under.instance.type.dimensions.length : FORTY_FOOT;
    if (!a) this.spreaderLength = approach(this.spreaderLength, lengthTarget, TELESCOPE_SPEED * dt);
  }

  private bump(axis: 'x' | 'y' | 'z'): void {
    const v = axis === 'x' ? this.trolleyVelocity : axis === 'z' ? this.gantryVelocity : this.hoistVelocity;
    if (axis === 'x') this.trolleyVelocity = 0;
    if (axis === 'z') this.gantryVelocity = 0;
    if (Math.abs(v) > 2 && this.time - this.lastBump > 0.4) {
      this.lastBump = this.time;
      this.events.push({ type: 'BUMP', speed: Math.abs(v) });
    }
  }

  // --- Grab and drop ------------------------------------------------------------

  private isReachable(c: WorldContainer): boolean {
    if (c.attached) return false;
    const top = c.position.y + c.instance.type.dimensions.height / 2;
    if (this.world.hasLoadOnTop(c)) return false;
    const probe = footprintOf(c.position, 0, { width: 1.5, length: 1.5 });
    return this.world.supportBelow(probe, Infinity, null).height <= top + 0.01;
  }

  /** Recompute which boxes on the ship can be taken (after the cargo world changes). */
  refreshFree(): void {
    this.free.clear();
    this.grabbable.clear();
    for (const c of this.world.containers.values()) {
      if (c.position.x <= QUAY_EDGE_X || !this.isReachable(c)) continue;
      this.free.add(c.instance.containerId);
      if (this.bayOf(c.position.z) === this.activeBay) this.grabbable.add(c.instance.containerId);
    }
    for (const id of [...this.hot.keys()]) if (!this.grabbable.has(id)) this.hot.delete(id);
  }

  // --- Rows ---------------------------------------------------------------------

  bayZ(bay: number): number {
    return this.ops.geometry.bayCentreZ(bay);
  }

  bayOf(z: number): number {
    const n = this.ops.geometry.vessel.bays;
    let best = 0;
    for (let b = 1; b < n; b++) if (Math.abs(this.bayZ(b) - z) < Math.abs(this.bayZ(best) - z)) best = b;
    return best;
  }

  private indexDeck(): void {
    for (const c of this.world.containers.values()) {
      if (c.position.x <= QUAY_EDGE_X) continue;
      const { x, z } = c.position;
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      const covered = this.world.statics.some((b) => b.enabled && b.min.y >= top - 0.05 && x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z);
      if (covered) continue;
      const bay = this.bayOf(z);
      const list = this.deckBoxes.get(bay) ?? [];
      list.push(c.instance.containerId);
      this.deckBoxes.set(bay, list);
    }
  }

  /** Deck boxes still on the ship in a row. */
  rowRemaining(bay = this.activeBay): number {
    let n = 0;
    for (const id of this.deckBoxes.get(bay) ?? []) {
      const c = this.world.get(id);
      if (c && !c.attached) n++;
    }
    return n;
  }

  /** The nearest row (to a gantry position) that still has a box to take. */
  private nextBay(fromZ: number): number | null {
    const has = new Set<number>();
    for (const c of this.world.containers.values()) if (c.position.x > QUAY_EDGE_X && !c.attached && this.isReachable(c)) has.add(this.bayOf(c.position.z));
    let best: number | null = null;
    for (const b of has) if (best === null || Math.abs(this.bayZ(b) - fromZ) < Math.abs(this.bayZ(best) - fromZ)) best = b;
    return best;
  }

  /** Row done: pay the bonus, move the marker and the trucks to the next row. */
  private checkRowCleared(): void {
    if (this.grabbable.size > 0) return;
    if (this.attachedId && this.bayOf(this.world.get(this.attachedId)?.position.z ?? Infinity) === this.activeBay) return;
    const bay = this.activeBay;
    const next = this.nextBay(this.bayZ(bay));
    const bonus = this.scoring.rowCleared();
    this.rowsCleared++;
    if (next !== null) this.activeBay = next;
    this.refreshFree();
    for (const t of this.trucks) if (t.state === 'WAITING' || t.state === 'ARRIVING') t.parkZ = this.bayZ(this.activeBay) + t.offset;
    this.events.push({ type: 'ROW_CLEARED', bay, bonus, next });
  }

  private nearestFree(x: number, z: number): string | null {
    let best: string | null = null;
    let bestD = Infinity;
    for (const id of this.grabbable) {
      const c = this.world.get(id)!;
      const d = Math.abs(c.position.x - x) * 0.5 + Math.abs(c.position.z - z);
      if (d < bestD) (bestD = d), (best = id);
    }
    return best;
  }

  /** The free box lined up under the spreader (within the snap box), nearest first. */
  private lineUp(): WorldContainer | null {
    const s = this.cfg.snap;
    let best: WorldContainer | null = null;
    let bestD = Infinity;
    for (const id of this.grabbable) {
      const c = this.world.get(id)!;
      const dx = Math.abs(c.position.x - this.trolley);
      const dz = Math.abs(c.position.z - this.gantry);
      if (dx > s.grabX || dz > s.grabZ) continue;
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      if (top > this.spreaderBottom + 0.05) continue;
      const d = dx + dz;
      if (d < bestD) (bestD = d), (best = c);
    }
    return best;
  }

  private tryGrab(): void {
    const c = this.lineUp();
    if (!c) return;
    const top = c.position.y + c.instance.type.dimensions.height / 2;
    if (this.spreaderBottom - top > this.cfg.snap.grabHeight) return;
    const id = c.instance.containerId;
    const hot = this.hot.has(id);
    c.attached = true;
    this.attachedId = id;
    this.focusId = id;
    this.spreaderBottom = Math.max(this.spreaderBottom, top);
    this.spreaderLength = c.instance.type.dimensions.length;
    // The box rides in the spreader from where it is: line it up under the trolley.
    this.world.touch();
    this.refreshFree();
    this.hot.delete(id);
    if (hot) this.hotIds.add(id);
    this.autoRaise = this.cfg.crane.popAfterGrab;
    this.hoistVelocity = Math.max(this.hoistVelocity, 0);
    this.scoring.grabbed();
    this.events.push({ type: 'GRAB', containerId: id, hot });
  }

  /** Hot boxes in the spreader (their bonus is paid on delivery). */
  private readonly hotIds = new Set<string>();

  /** The waiting truck under the carried box, if close enough to drop. */
  dropTarget(): { truck: ArcadeTruck; dx: number; dz: number; ready: boolean } | null {
    if (!this.attachedId) return null;
    const s = this.cfg.snap;
    let best: { truck: ArcadeTruck; dx: number; dz: number; ready: boolean } | null = null;
    for (const t of this.trucks) {
      if (t.state !== 'WAITING') continue;
      const dx = this.trolley - t.x;
      const dz = this.gantry - t.z;
      if (Math.abs(dx) > s.dropX || Math.abs(dz) > s.dropZ) continue;
      const gap = this.bodyBottom - this.deckHeight;
      const ready = gap <= s.dropHeight;
      if (!best || Math.hypot(dx, dz) < Math.hypot(best.dx, best.dz)) best = { truck: t, dx, dz, ready };
    }
    return best;
  }

  private tryDrop(): void {
    const target = this.dropTarget();
    if (!target || !target.ready) return;
    const id = this.attachedId!;
    const c = this.world.get(id)!;
    const t = target.truck;
    const perfect = Math.hypot(target.dx, target.dz) <= this.cfg.snap.perfect;
    const hot = this.hotIds.delete(id);
    // The box stays out of the static world while it rides the truck (the scene draws it there).
    c.position = { x: t.x, y: this.deckHeight + c.instance.type.dimensions.height / 2, z: t.z };
    c.yaw = 0;
    t.cargoId = id;
    t.state = 'LOADED';
    t.timer = 0.35;
    this.attachedId = null;
    this.spreaderBottom = this.deckHeight + c.instance.type.dimensions.height;
    this.autoRaise = this.cfg.crane.popAfterDrop;
    this.hoistVelocity = Math.max(this.hoistVelocity, 0);
    const score = this.scoring.delivered({ perfect, hot });
    this.events.push({ type: 'DROP', containerId: id, truckId: t.id, score });
    this.topUpTrucks();
    this.checkRowCleared();
  }

  // --- Hot boxes ---------------------------------------------------------------

  private stepHot(dt: number): void {
    for (const [id, left] of this.hot) {
      if (left - dt <= 0) this.hot.delete(id);
      else this.hot.set(id, left - dt);
    }
    if (!this.scoring.running || this.over) return;
    this.hotTimer -= dt;
    if (this.hotTimer > 0 || this.hot.size >= 2) return;
    this.hotTimer = 6 + this.rng.next() * 8;
    if (this.rng.next() > this.cfg.round.hotChance * 5) return;
    // Somewhere worth chasing: not the box right under the spreader.
    // Somewhere in the row worth chasing: not the box right under the spreader.
    const pool = [...this.grabbable].filter((id) => {
      const c = this.world.get(id)!;
      return Math.abs(c.position.x - this.trolley) > 4;
    });
    if (!pool.length) return;
    const id = pool[Math.floor(this.rng.next() * pool.length)];
    this.hot.set(id, 15);
    this.events.push({ type: 'HOT', containerId: id });
  }

  // --- Trucks -------------------------------------------------------------------

  private wantedTrucks(): number {
    let n = this.cfg.trucks.waiting;
    for (const [level, count] of this.cfg.trucks.waitingAtLevel) if (this.scoring.level >= level) n = Math.max(n, count);
    return n;
  }

  private topUpTrucks(): void {
    const waiting = this.trucks.filter((t) => t.state === 'WAITING' || t.state === 'ARRIVING').length;
    for (let i = waiting; i < this.wantedTrucks(); i++) this.spawnTruck(false);
  }

  private spawnTruck(parked: boolean): void {
    const lanes = this.cfg.trucks.laneXs;
    const busy = new Set(this.trucks.filter((t) => t.state === 'WAITING' || t.state === 'ARRIVING' || t.state === 'LOADED').map((t) => t.lane));
    const freeLanes = lanes.map((_, i) => i).filter((i) => !busy.has(i));
    if (!freeLanes.length) return;
    const lane = freeLanes[Math.floor(this.rng.next() * freeLanes.length)];
    const offset = (this.rng.next() - 0.5) * 2 * 3;
    const index = ++this.truckSeq;
    const z = parked ? this.bayZ(this.activeBay) + offset : this.gantry + offset - this.cfg.trucks.spawnBack - (this.rng.next() * this.cfg.trucks.stagger);
    this.trucks.push({ id: `AT-${index}`, index, lane, x: lanes[lane], z, speed: parked ? 0 : this.cfg.trucks.arriveSpeed, state: parked ? 'WAITING' : 'ARRIVING', offset, parkZ: this.bayZ(this.activeBay) + offset, cargoId: null, timer: 0 });
  }

  private stepTrucks(dt: number): void {
    const cfg = this.cfg.trucks;
    const brake = 14;
    for (const t of this.trucks) {
      if (t.state === 'ARRIVING' || t.state === 'WAITING') {
        // Trucks park at the row being worked and move up when it is cleared.
        const target = clamp(t.parkZ, this.gantryRange[0] - 6, this.gantryRange[1] + 6);
        const d = target - t.z;
        const limit = t.state === 'ARRIVING' ? cfg.arriveSpeed : cfg.followSpeed;
        const want = Math.sign(d) * Math.min(limit, Math.sqrt(2 * brake * Math.abs(d)));
        t.speed = approach(t.speed, want, (Math.abs(want) > Math.abs(t.speed) ? 18 : 30) * dt);
        t.z += t.speed * dt;
        if (t.state === 'ARRIVING' && Math.abs(d) < 0.3) {
          t.state = 'WAITING';
          this.events.push({ type: 'TRUCK_ARRIVED', truckId: t.id });
        }
      } else if (t.state === 'LOADED') {
        t.speed = approach(t.speed, 0, 30 * dt);
        t.z += t.speed * dt;
        t.timer -= dt;
        if (t.timer <= 0) t.state = 'LEAVING';
      } else if (t.state === 'LEAVING') {
        t.speed = approach(t.speed, cfg.leaveSpeed, 10 * dt);
        t.z += t.speed * dt;
        if (t.z > this.gantry + cfg.despawnAhead || t.z > this.gantryRange[1] + cfg.despawnAhead) {
          t.state = 'GONE';
          if (t.cargoId) this.world.removeContainer(t.cargoId);
          this.world.touch();
        }
      }
      if (t.cargoId) {
        const c = this.world.get(t.cargoId);
        if (c) c.position = { x: t.x, y: c.position.y, z: t.z };
      }
    }
    for (let i = this.trucks.length - 1; i >= 0; i--) if (this.trucks[i].state === 'GONE') this.trucks.splice(i, 1);
  }

  // --- Aim and rendering -----------------------------------------------------------

  private updateAim(): void {
    if (this.attachedId) {
      const d = this.dropTarget();
      this.aim = { containerId: null, lined: !!d, surfaceY: this.supportAt(this.trolley, this.gantry) };
      return;
    }
    const c = this.lineUp();
    this.aim = { containerId: c?.instance.containerId ?? null, lined: !!c, surfaceY: this.supportAt(this.trolley, this.gantry) };
  }

  renderState(): CraneRenderState {
    const suspension: Vec3 = { x: this.trolley, y: this.suspensionHeight, z: this.gantry };
    const L = this.suspensionHeight - (this.spreaderBottom + this.spreaderHeight);
    // Arcade: the load never swings; it hangs plumb under the trolley.
    const q: Quat = { x: 0, y: 0, z: 0, w: 1 };
    const down = { x: 0, y: -1, z: 0 };
    const centreDrop = L + this.spreaderHeight / 2;
    const spreader: Vec3 = { x: suspension.x + down.x * centreDrop, y: suspension.y + down.y * centreDrop, z: suspension.z + down.z * centreDrop };
    const a = this.attachedId ? this.world.get(this.attachedId) : undefined;
    let containerPosition: Vec3;
    let containerRotation: Quat = { x: 0, y: 0, z: 0, w: 1 };
    if (a) {
      const off = this.spreaderHeight / 2 + a.instance.type.dimensions.height / 2;
      containerPosition = { x: spreader.x + down.x * off, y: spreader.y + down.y * off, z: spreader.z + down.z * off };
      containerRotation = q;
    } else {
      const f = this.world.get(this.focusId);
      containerPosition = f ? { ...f.position } : { x: 0, y: -50, z: 0 };
    }
    return {
      trolleyPosition: this.trolley,
      gantryPosition: this.gantry,
      cableLength: L,
      suspensionPosition: suspension,
      spreaderPosition: spreader,
      spreaderRotation: q,
      containerPosition,
      containerRotation,
      twistlockProgress: this.lockProgress,
      spreaderLength: this.spreaderLength,
      attachedContainerId: this.attachedId,
      focusContainerId: this.attachedId ?? this.focusId,
    };
  }
}
