import data from '../data/asc-yard.json';
import { formatContainerId } from '../cargo/containerIds';

/**
 * Automated stacking cranes (ASC / ARMG) working the container yard behind
 * the berth. Each block runs perpendicular to the quay (along x) with a
 * waterside and a landside crane on shared rails. The cranes never pass:
 * the waterside crane works the waterside transfer points and bays up to
 * the exchange bay, the landside crane works from the exchange bay to the
 * landside transfer points, and only one of them may be over the exchange
 * bay at a time (an interlock, like the real anti-collision zone).
 *
 * Moves are fully automatic except the last few metres over a road truck
 * at the landside end, which wait for a remote operator (the player, when
 * they are watching that crane, or a colleague after a few seconds).
 *
 * Kinematics only: drives follow trapezoidal profiles at real ARMG speeds
 * and the spreader swings as a damped pendulum (electronic anti-sway).
 * Nothing here is in the berth's CargoWorld.
 */

export type AscConfig = typeof data;
export const ASC_CONFIG: AscConfig = data;

export type Side = 'WATER' | 'LAND';

export interface YardBox {
  id: string;
  /** Index into the scenery container palette. */
  color: number;
  mass: number;
}

export type Loc = { kind: 'STACK'; bay: number; row: number } | { kind: 'TP'; side: Side; lane: number };

export type JobKind = 'RECEIVE' | 'DELIVER' | 'GATE_IN' | 'GATE_OUT' | 'RESHUFFLE' | 'HOUSEKEEP';

export interface AscJob {
  kind: JobKind;
  from: Loc;
  to: Loc;
  boxId: string;
}

export type AscPhase = 'IDLE' | 'RAISE' | 'TRAVEL' | 'WAIT_INTERLOCK' | 'REMOTE' | 'LOWER' | 'LOCK' | 'UNLOCK' | 'PARK';

export interface Axis {
  pos: number;
  vel: number;
  target: number;
}

export interface AscCrane {
  id: string;
  block: number;
  side: Side;
  gantry: Axis;
  trolley: Axis;
  /** Height of the spreader's underside above the yard (m). */
  hoist: Axis;
  /** Spreader swing (rad) along the gantry (x) and trolley (z) directions, and their rates. */
  swing: { x: number; z: number; vx: number; vz: number };
  phase: AscPhase;
  job: AscJob | null;
  /** 0: travelling to pick, 1: travelling to drop. */
  leg: 0 | 1;
  carrying: YardBox | null;
  locked: boolean;
  timer: number;
  /** Remote-assist request waiting for an operator (landside trucks only). */
  remote: { waiting: boolean; autoIn: number } | null;
  movesDone: number;
  log: string[];
}

export interface TransferVehicle {
  id: string;
  side: Side;
  block: number;
  lane: number;
  /** Laden vehicles bring a box in; empty ones come to collect `wanted`. */
  box: YardBox | null;
  wanted: string | null;
  state: 'ARRIVING' | 'WAITING' | 'DEPARTING' | 'GONE';
  /** 0 at the entrance, 1 at the transfer point. */
  progress: number;
  plate: string;
}

export interface AscBlock {
  index: number;
  centreZ: number;
  /** stacks[bay][row] bottom to top. */
  stacks: YardBox[][][];
  cranes: [AscCrane, AscCrane];
  /** Crane id holding the exchange-bay interlock. */
  exchangeHeldBy: string | null;
}

export interface AscEvent {
  craneId: string;
  text: string;
}

const OWNERS = ['MSC', 'MAE', 'CMA', 'HLX', 'ONE', 'EGH', 'COS', 'TGH', 'OOL', 'YML'];
const G = 9.81;

const mulberry = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** One axis of a trapezoidal profile: returns the acceleration applied this step. */
export const stepAxis = (a: Axis, vmax: number, acc: number, dt: number): number => {
  const d = a.target - a.pos;
  const v0 = a.vel;
  if (Math.abs(d) < 1e-3 && Math.abs(a.vel) < acc * dt * 1.5) {
    a.pos = a.target;
    a.vel = 0;
    return -v0 / dt;
  }
  const dir = Math.sign(d);
  const stopDist = (a.vel * a.vel) / (2 * acc);
  let want: number;
  if (Math.sign(a.vel) === dir && stopDist >= Math.abs(d) - Math.abs(a.vel) * dt * 0.5) want = 0;
  else want = dir * vmax;
  const dv = Math.max(-acc * dt, Math.min(acc * dt, want - a.vel));
  a.vel += dv;
  // Never overshoot the target.
  const step = a.vel * dt;
  if (Math.abs(step) >= Math.abs(d) && Math.sign(step) === dir) {
    a.pos = a.target;
    a.vel = 0;
  } else a.pos += step;
  return (a.vel - v0) / dt;
};

export class AscYard {
  readonly config: AscConfig;
  readonly blocks: AscBlock[] = [];
  readonly vehicles: TransferVehicle[] = [];
  /** Bumped whenever a stack changes (for the instanced stack mesh). */
  version = 0;
  time = 0;
  private readonly rng: () => number;
  private serial = 0;
  private vehicleSerial = 0;
  private readonly spawnIn: Record<Side, number> = { WATER: 4, LAND: 7 };
  private events: AscEvent[] = [];
  /** The crane the player is watching: its remote-assist requests wait for them. */
  watching: string | null = null;

  constructor(seed = 1, config: AscConfig = ASC_CONFIG) {
    this.config = config;
    this.rng = mulberry(seed * 9973 + 17);
    const c = config;
    c.blocks.forEach((z, index) => {
      const stacks: YardBox[][][] = [];
      for (let bay = 0; bay < c.bays; bay++) {
        stacks.push([]);
        for (let row = 0; row < c.rows; row++) {
          const n = this.rng();
          const fill = bay === c.exchangeBay ? c.initialFill * 0.6 : c.initialFill;
          // Mostly full stacks with some empty and low ones: mean height ~ fill * maxTiers.
          const h = n < 0.08 ? 0 : Math.min(c.maxTiers - 1, Math.round(fill * c.maxTiers + (this.rng() - 0.5) * 3));
          stacks[bay].push(Array.from({ length: Math.max(0, h) }, () => this.newBox()));
        }
      }
      const letter = String.fromCharCode(65 + index);
      const water = this.makeCrane(`ASC ${letter}1`, index, 'WATER');
      const land = this.makeCrane(`ASC ${letter}2`, index, 'LAND');
      this.blocks.push({ index, centreZ: z, stacks, cranes: [water, land], exchangeHeldBy: null });
    });
  }

  // --- Geometry ---------------------------------------------------------------

  bayX(bay: number): number {
    return this.config.stackWaterX - (bay + 0.5) * this.config.bayPitch;
  }

  rowZ(block: number, row: number): number {
    return this.blocks[block].centreZ + (row - (this.config.rows - 1) / 2) * this.config.rowPitch;
  }

  tpX(side: Side): number {
    const c = this.config;
    return side === 'WATER' ? c.waterTpX : c.stackWaterX - c.bays * c.bayPitch - c.landTpGap;
  }

  /** Gantry and trolley position over a location. */
  locXZ(block: number, loc: Loc): { x: number; z: number } {
    if (loc.kind === 'STACK') return { x: this.bayX(loc.bay), z: this.rowZ(block, loc.row) };
    return { x: this.tpX(loc.side), z: this.rowZ(block, this.config.laneRows[loc.lane]) };
  }

  /** Parking position of a crane: clear of its partner, spreader up. */
  parkX(side: Side): number {
    return side === 'WATER' ? this.bayX(0) + 3 : this.bayX(this.config.bays - 1) - 3;
  }

  // --- Setup --------------------------------------------------------------------

  private newBox(): YardBox {
    this.serial++;
    const owner = OWNERS[Math.floor(this.rng() * OWNERS.length)];
    return { id: formatContainerId(owner, 100000 + Math.floor(this.rng() * 899999)), color: Math.floor(this.rng() * 9), mass: Math.round(4 + this.rng() * 26) * 1000 };
  }

  private makeCrane(id: string, block: number, side: Side): AscCrane {
    const x = this.parkX(side);
    const z = this.config.blocks[block] + (this.rng() - 0.5) * 8;
    const y = this.travelHeightFloor();
    return {
      id,
      block,
      side,
      gantry: { pos: x, vel: 0, target: x },
      trolley: { pos: z, vel: 0, target: z },
      hoist: { pos: y, vel: 0, target: y },
      swing: { x: 0, z: 0, vx: 0, vz: 0 },
      phase: 'IDLE',
      job: null,
      leg: 0,
      carrying: null,
      locked: false,
      timer: 1 + this.rng() * 4,
      remote: null,
      movesDone: 0,
      log: [],
    };
  }

  private travelHeightFloor(): number {
    const c = this.config;
    return (c.maxTiers + 1) * c.containerHeight + c.clearance;
  }

  get cranes(): AscCrane[] {
    return this.blocks.flatMap((b) => b.cranes);
  }

  crane(id: string): AscCrane | undefined {
    return this.cranes.find((c) => c.id === id);
  }

  partner(cr: AscCrane): AscCrane {
    const b = this.blocks[cr.block];
    return b.cranes[0] === cr ? b.cranes[1] : b.cranes[0];
  }

  drainEvents(): AscEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  get boxCount(): number {
    let n = 0;
    for (const b of this.blocks) for (const bay of b.stacks) for (const s of bay) n += s.length;
    return n;
  }

  fill(block: number, bays?: number[]): number {
    const c = this.config;
    const b = this.blocks[block];
    const list = bays ?? [...Array(c.bays).keys()];
    let n = 0;
    for (const bay of list) for (const s of b.stacks[bay]) n += s.length;
    return n / (list.length * c.rows * c.maxTiers);
  }

  /** Bays a crane may work (its zone; both include the exchange bay). */
  zone(side: Side): number[] {
    const c = this.config;
    return side === 'WATER' ? [...Array(c.exchangeBay + 1).keys()] : Array.from({ length: c.bays - c.exchangeBay }, (_, i) => c.exchangeBay + i);
  }

  // --- Simulation -------------------------------------------------------------

  /** Advance the yard by dt seconds of simulation time. */
  step(dt: number): void {
    if (dt <= 0) return;
    // Sub-step so long frames stay stable.
    const n = Math.max(1, Math.ceil(dt / 0.05));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.time += h;
      this.stepVehicles(h);
      for (const b of this.blocks) for (const cr of b.cranes) this.stepCrane(b, cr, h);
    }
  }

  /** The remote operator approves the landing the crane is waiting on. */
  approveRemote(craneId: string): boolean {
    const cr = this.crane(craneId);
    if (!cr?.remote?.waiting) return false;
    cr.remote.autoIn = 0;
    this.note(cr, 'Remote operator: landing approved');
    return true;
  }

  private note(cr: AscCrane, text: string): void {
    cr.log.unshift(text);
    if (cr.log.length > 6) cr.log.pop();
    this.events.push({ craneId: cr.id, text });
  }

  private stepVehicles(dt: number): void {
    const v = this.config.vehicles;
    for (const side of ['WATER', 'LAND'] as const) {
      this.spawnIn[side] -= dt;
      if (this.spawnIn[side] <= 0) {
        this.spawnIn[side] = v.intervalMin + this.rng() * (v.intervalMax - v.intervalMin);
        this.spawnVehicle(side);
      }
    }
    for (const veh of this.vehicles) {
      if (veh.state === 'ARRIVING') {
        veh.progress = Math.min(1, veh.progress + dt / v.approachTime);
        if (veh.progress >= 1) veh.state = 'WAITING';
      } else if (veh.state === 'DEPARTING') {
        veh.progress = Math.max(0, veh.progress - dt / v.approachTime);
        if (veh.progress <= 0) veh.state = 'GONE';
      }
    }
    for (let i = this.vehicles.length - 1; i >= 0; i--) if (this.vehicles[i].state === 'GONE') this.vehicles.splice(i, 1);
  }

  /** Bring a vehicle to a free lane of a random block: laden or empty to keep the yard near its target fill. */
  spawnVehicle(side: Side, block?: number, laden?: boolean): TransferVehicle | null {
    const c = this.config;
    const b = block ?? Math.floor(this.rng() * this.blocks.length);
    const used = new Set(this.vehicles.filter((v) => v.side === side && v.block === b).map((v) => v.lane));
    const free = c.laneRows.map((_, i) => i).filter((i) => !used.has(i));
    if (!free.length) return null;
    const lane = free[Math.floor(this.rng() * free.length)];
    const zone = this.zone(side);
    const f = this.fill(b, zone);
    const isLaden = laden ?? (f < c.vehicles.targetFill ? this.rng() < 0.75 : this.rng() < 0.3);
    let wanted: string | null = null;
    if (!isLaden) {
      // Collect a box from this crane's zone, preferring the exchange bay on the landside (imports moved there).
      const pool: string[] = [];
      for (const bay of zone) for (const s of this.blocks[b].stacks[bay]) for (const bx of s) if (!this.isWanted(bx.id)) pool.push(bx.id);
      if (!pool.length) return null;
      wanted = pool[Math.floor(this.rng() * pool.length)];
    }
    this.vehicleSerial++;
    const veh: TransferVehicle = {
      id: `${side === 'WATER' ? 'SC' : 'TRK'}-${this.vehicleSerial}`,
      side,
      block: b,
      lane,
      box: isLaden ? this.newBox() : null,
      wanted,
      state: 'ARRIVING',
      progress: 0,
      plate: `${String.fromCharCode(65 + Math.floor(this.rng() * 26))}${String.fromCharCode(65 + Math.floor(this.rng() * 26))} ${100 + Math.floor(this.rng() * 900)}`,
    };
    this.vehicles.push(veh);
    return veh;
  }

  private isWanted(id: string): boolean {
    return this.vehicles.some((v) => v.wanted === id);
  }

  private locate(block: number, id: string): { bay: number; row: number; tier: number } | null {
    const st = this.blocks[block].stacks;
    for (let bay = 0; bay < st.length; bay++)
      for (let row = 0; row < st[bay].length; row++) {
        const tier = st[bay][row].findIndex((b) => b.id === id);
        if (tier >= 0) return { bay, row, tier };
      }
    return null;
  }

  /** Lowest stack with room in the given bays, nearest the preferred bay; never the reserved ones. */
  private chooseStack(block: number, bays: number[], prefer: number, avoid: Array<{ bay: number; row: number }> = []): { bay: number; row: number } | null {
    const c = this.config;
    let best: { bay: number; row: number } | null = null;
    let bestScore = Infinity;
    for (const bay of bays)
      for (let row = 0; row < c.rows; row++) {
        const h = this.blocks[block].stacks[bay][row].length;
        if (h >= c.maxTiers) continue;
        if (avoid.some((a) => a.bay === bay && a.row === row)) continue;
        if (this.reserved(block, { kind: 'STACK', bay, row })) continue;
        const score = h * 10 + Math.abs(bay - prefer) * 4 + this.rng() * 6;
        if (score < bestScore) {
          bestScore = score;
          best = { bay, row };
        }
      }
    return best;
  }

  /** Is a stack the source or destination of the partner crane's current job? */
  private reserved(block: number, loc: Loc): boolean {
    if (loc.kind !== 'STACK') return false;
    return this.blocks[block].cranes.some((cr) => cr.job && [cr.job.from, cr.job.to].some((l) => l.kind === 'STACK' && l.bay === loc.bay && l.row === loc.row));
  }

  /** Choose the next job for an idle crane. */
  private planJob(b: AscBlock, cr: AscCrane): AscJob | null {
    const c = this.config;
    const zone = this.zone(cr.side);
    const own = zone.filter((bay) => bay !== c.exchangeBay);
    const waiting = this.vehicles.filter((v) => v.side === cr.side && v.block === b.index && v.state === 'WAITING');
    // 1. A laden vehicle: take its box into the stack.
    const laden = waiting.find((v) => v.box);
    if (laden) {
      const dest = this.chooseStack(b.index, own, cr.side === 'WATER' ? 0 : c.bays - 1);
      if (dest) return { kind: cr.side === 'WATER' ? 'RECEIVE' : 'GATE_IN', from: { kind: 'TP', side: cr.side, lane: laden.lane }, to: { kind: 'STACK', ...dest }, boxId: laden.box!.id };
    }
    // 2. An empty vehicle: dig out the box it came for.
    for (const veh of waiting.filter((v) => !v.box && v.wanted)) {
      const at = this.locate(b.index, veh.wanted!);
      if (!at || !zone.includes(at.bay)) continue;
      const loc: Loc = { kind: 'STACK', bay: at.bay, row: at.row };
      if (this.reserved(b.index, loc)) continue;
      const stack = b.stacks[at.bay][at.row];
      if (at.tier === stack.length - 1) return { kind: cr.side === 'WATER' ? 'DELIVER' : 'GATE_OUT', from: loc, to: { kind: 'TP', side: cr.side, lane: veh.lane }, boxId: veh.wanted! };
      // Buried: move the top box to another stack in the zone (same bay preferred).
      const dest = this.chooseStack(b.index, zone, at.bay, [{ bay: at.bay, row: at.row }]);
      if (dest) return { kind: 'RESHUFFLE', from: loc, to: { kind: 'STACK', ...dest }, boxId: stack[stack.length - 1].id };
    }
    // 3. Housekeeping: imports move landward through the exchange bay, exports come back.
    if (this.rng() < c.housekeepChance) {
      const ex = c.exchangeBay;
      const exFill = this.fill(b.index, [ex]);
      const toward = cr.side === 'WATER' ? exFill < 0.5 : exFill > 0.4;
      const fromBays = toward ? own : [ex];
      const toBays = toward ? [ex] : own;
      const sources: Array<{ bay: number; row: number }> = [];
      for (const bay of fromBays)
        for (let row = 0; row < c.rows; row++) {
          const s = b.stacks[bay][row];
          if (s.length && !this.isWanted(s[s.length - 1].id) && !this.reserved(b.index, { kind: 'STACK', bay, row })) sources.push({ bay, row });
        }
      if (sources.length) {
        const src = sources[Math.floor(this.rng() * sources.length)];
        const dest = this.chooseStack(b.index, toBays, toward ? ex : cr.side === 'WATER' ? 0 : c.bays - 1, [src]);
        const s = b.stacks[src.bay][src.row];
        if (dest) return { kind: 'HOUSEKEEP', from: { kind: 'STACK', ...src }, to: { kind: 'STACK', ...dest }, boxId: s[s.length - 1].id };
      }
    }
    return null;
  }

  /** Safe travel height between two plan positions: over every stack in the way. */
  private travelHeight(b: AscBlock, cr: AscCrane, x1: number, z1: number): number {
    const c = this.config;
    const xa = Math.min(cr.gantry.pos, x1) - c.bayPitch / 2;
    const xb = Math.max(cr.gantry.pos, x1) + c.bayPitch / 2;
    const za = Math.min(cr.trolley.pos, z1) - c.rowPitch / 2;
    const zb = Math.max(cr.trolley.pos, z1) + c.rowPitch / 2;
    let tiers = 0;
    for (let bay = 0; bay < c.bays; bay++) {
      const x = this.bayX(bay);
      if (x < xa || x > xb) continue;
      for (let row = 0; row < c.rows; row++) {
        const z = this.rowZ(b.index, row);
        if (z < za || z > zb) continue;
        tiers = Math.max(tiers, b.stacks[bay][row].length);
      }
    }
    // Vehicles on the path carry at most one box on a chassis.
    tiers = Math.max(tiers, 1);
    const load = cr.carrying ? c.containerHeight : 0;
    return Math.min(c.suspensionHeight - 2.5, Math.max(tiers * c.containerHeight + load + c.clearance, c.chassisDeck + c.containerHeight + load + c.clearance));
  }

  private target(cr: AscCrane): Loc {
    return cr.leg === 0 ? cr.job!.from : cr.job!.to;
  }

  private landingY(b: AscBlock, cr: AscCrane): number {
    const loc = this.target(cr);
    const c = this.config;
    if (cr.leg === 0) {
      // Picking: spreader lands on the box's roof.
      if (loc.kind === 'STACK') return b.stacks[loc.bay][loc.row].length * c.containerHeight;
      return c.chassisDeck + c.containerHeight;
    }
    // Placing: the box's underside lands on the surface.
    const surface = loc.kind === 'STACK' ? b.stacks[loc.bay][loc.row].length * c.containerHeight : c.chassisDeck;
    return surface + c.containerHeight;
  }

  private needsExchange(x: number): boolean {
    return Math.abs(x - this.bayX(this.config.exchangeBay)) < this.config.bayPitch * 0.75;
  }

  private stepCrane(b: AscBlock, cr: AscCrane, dt: number): void {
    const c = this.config;
    const d = c.drives;
    const hoistDrive = cr.carrying ? d.hoistLoaded : d.hoistEmpty;
    // Creep speed close to the landing surface (fine positioning).
    let hoistMax = hoistDrive.maxSpeed;
    if ((cr.phase === 'LOWER' || cr.phase === 'REMOTE') && cr.hoist.pos - cr.hoist.target < d.creepHeight) hoistMax = d.creepSpeed;
    const ax = stepAxis(cr.gantry, d.gantry.maxSpeed, d.gantry.accel, dt);
    const az = stepAxis(cr.trolley, d.trolley.maxSpeed, d.trolley.accel, dt);
    stepAxis(cr.hoist, hoistMax, hoistDrive.accel, dt);
    // Spreader pendulum, driven by the drive accelerations, damped by anti-sway.
    const L = Math.max(1.5, c.suspensionHeight - cr.hoist.pos);
    const w2 = G / L;
    const k = c.antiSwayDamping;
    cr.swing.vx += (-w2 * cr.swing.x - ax / L - k * cr.swing.vx) * dt;
    cr.swing.vz += (-w2 * cr.swing.z - az / L - k * cr.swing.vz) * dt;
    cr.swing.x += cr.swing.vx * dt;
    cr.swing.z += cr.swing.vz * dt;

    // Release the exchange-bay interlock once clear of it.
    if (b.exchangeHeldBy === cr.id && !this.needsExchange(cr.gantry.pos) && !this.needsExchange(cr.gantry.target)) b.exchangeHeldBy = null;

    const arrived = (a: Axis) => a.pos === a.target && a.vel === 0;
    const settled = Math.hypot(cr.swing.x, cr.swing.z) < c.settleSwing;

    switch (cr.phase) {
      case 'IDLE': {
        cr.timer -= dt;
        if (cr.timer > 0) return;
        const job = this.planJob(b, cr);
        if (!job) {
          cr.timer = c.idleMin + this.rng() * (c.idleMax - c.idleMin);
          // Park clear of the exchange bay when there is nothing to do.
          const px = this.parkX(cr.side);
          if (Math.abs(cr.gantry.pos - px) > 1) {
            cr.gantry.target = px;
            cr.phase = 'PARK';
          }
          return;
        }
        cr.job = job;
        cr.leg = 0;
        this.note(cr, `${job.kind.replace('_', ' ')} ${job.boxId} · ${this.describe(job.from)} → ${this.describe(job.to)}`);
        this.beginRaise(b, cr);
        return;
      }
      case 'PARK':
        if (arrived(cr.gantry)) {
          cr.phase = 'IDLE';
        }
        return;
      case 'RAISE':
        if (cr.hoist.pos >= cr.hoist.target - 0.05) this.beginTravel(b, cr);
        return;
      case 'WAIT_INTERLOCK':
        cr.timer -= dt;
        if (cr.timer <= 0) this.beginTravel(b, cr);
        return;
      case 'TRAVEL':
        if (arrived(cr.gantry) && arrived(cr.trolley) && settled) {
          const loc = this.target(cr);
          const y = this.landingY(b, cr);
          if (loc.kind === 'TP' && loc.side === 'LAND') {
            // Remote assist: hold a few metres over the road truck for the operator.
            cr.hoist.target = y + c.remoteAssist.height;
            cr.remote = { waiting: false, autoIn: c.remoteAssist.autoMin + this.rng() * (c.remoteAssist.autoMax - c.remoteAssist.autoMin) };
            cr.phase = 'REMOTE';
          } else {
            cr.hoist.target = y;
            cr.phase = 'LOWER';
          }
        }
        return;
      case 'REMOTE': {
        const r = cr.remote!;
        if (!arrived(cr.hoist)) return;
        if (!r.waiting) {
          r.waiting = true;
          this.note(cr, `Remote assist: ${cr.leg === 0 ? 'pick from' : 'land on'} road truck, lane ${(this.target(cr) as { lane: number }).lane + 1}`);
        }
        // A watched crane waits for the player; otherwise a colleague takes it.
        // (Approval zeroes the timer; a watched crane gives the player several times longer.)
        r.autoIn -= this.watching === cr.id && r.autoIn > 0 ? dt * 0.2 : dt;
        if (r.autoIn <= 0) {
          cr.remote = null;
          cr.hoist.target = this.landingY(b, cr);
          cr.phase = 'LOWER';
        }
        return;
      }
      case 'LOWER':
        if (arrived(cr.hoist)) {
          cr.timer = c.twistlockTime;
          cr.phase = cr.leg === 0 ? 'LOCK' : 'UNLOCK';
        }
        return;
      case 'LOCK':
        cr.timer -= dt;
        if (cr.timer <= 0) {
          this.pick(b, cr);
          cr.locked = true;
          cr.leg = 1;
          this.beginRaise(b, cr);
        }
        return;
      case 'UNLOCK':
        cr.timer -= dt;
        if (cr.timer <= 0) {
          this.drop(b, cr);
          cr.locked = false;
          cr.movesDone++;
          cr.job = null;
          cr.phase = 'RAISE';
          cr.hoist.target = Math.max(cr.hoist.pos + 2, this.travelHeight(b, cr, cr.gantry.pos, cr.trolley.pos));
          // After clearing, go idle (handled in RAISE -> beginTravel with no job).
        }
        return;
    }
  }

  private beginRaise(b: AscBlock, cr: AscCrane): void {
    const { x, z } = this.locXZ(b.index, this.target(cr));
    cr.hoist.target = Math.max(cr.hoist.pos, this.travelHeight(b, cr, x, z));
    cr.phase = 'RAISE';
  }

  private beginTravel(b: AscBlock, cr: AscCrane): void {
    if (!cr.job) {
      cr.phase = 'IDLE';
      cr.timer = 0.5 + this.rng();
      return;
    }
    const { x, z } = this.locXZ(b.index, this.target(cr));
    if (this.needsExchange(x) || this.crosses(cr, x)) {
      if (b.exchangeHeldBy && b.exchangeHeldBy !== cr.id) {
        if (cr.phase !== 'WAIT_INTERLOCK') this.note(cr, 'Waiting: exchange bay occupied by ' + b.exchangeHeldBy);
        cr.phase = 'WAIT_INTERLOCK';
        cr.timer = 0.5;
        return;
      }
      b.exchangeHeldBy = cr.id;
    }
    cr.gantry.target = x;
    cr.trolley.target = z;
    cr.phase = 'TRAVEL';
  }

  /** Does travelling to x pass through the exchange bay? */
  private crosses(cr: AscCrane, x: number): boolean {
    const ex = this.bayX(this.config.exchangeBay);
    return (cr.gantry.pos - ex) * (x - ex) < 0;
  }

  private pick(b: AscBlock, cr: AscCrane): void {
    const loc = cr.job!.from;
    if (loc.kind === 'STACK') {
      cr.carrying = b.stacks[loc.bay][loc.row].pop() ?? null;
      this.version++;
    } else {
      const veh = this.vehicleAt(b.index, loc);
      cr.carrying = veh?.box ?? null;
      if (veh) {
        veh.box = null;
        veh.state = 'DEPARTING';
      }
    }
  }

  private drop(b: AscBlock, cr: AscCrane): void {
    const loc = cr.job!.to;
    const box = cr.carrying;
    cr.carrying = null;
    if (!box) return;
    if (loc.kind === 'STACK') {
      b.stacks[loc.bay][loc.row].push(box);
      this.version++;
    } else {
      const veh = this.vehicleAt(b.index, loc);
      if (veh) {
        veh.box = box;
        veh.wanted = null;
        veh.state = 'DEPARTING';
      }
    }
  }

  vehicleAt(block: number, loc: Loc): TransferVehicle | undefined {
    if (loc.kind !== 'TP') return undefined;
    return this.vehicles.find((v) => v.block === block && v.side === loc.side && v.lane === loc.lane && v.state === 'WAITING');
  }

  /** Bay/row/tier label like the yard system's: "B03 R5" or "WS TP 2". */
  describe(loc: Loc): string {
    if (loc.kind === 'TP') return `${loc.side === 'WATER' ? 'WS' : 'LS'} TP${loc.lane + 1}`;
    return `B${String(loc.bay + 1).padStart(2, '0')} R${loc.row + 1}`;
  }

  /** Spreader world position (underside centre) including swing. */
  spreaderPose(cr: AscCrane): { x: number; y: number; z: number } {
    const L = Math.max(1.5, this.config.suspensionHeight - cr.hoist.pos);
    return { x: cr.gantry.pos + L * Math.sin(cr.swing.x), y: cr.hoist.pos, z: cr.trolley.pos + L * Math.sin(cr.swing.z) };
  }

  /** World x of a vehicle's chassis centre (it drives in along the block axis). */
  vehicleX(v: TransferVehicle): number {
    const tp = this.tpX(v.side);
    const away = v.side === 'WATER' ? 1 : -1;
    const ease = 1 - (1 - v.progress) * (1 - v.progress);
    return tp + away * (1 - ease) * (v.side === 'WATER' ? 13 : 24);
  }
}
