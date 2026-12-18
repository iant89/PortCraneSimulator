import type { Vec3 } from '../../engine/math/vec3';
import type { DeckLayout } from './DeckLayout';
import type { GroundCrewConfig } from './GroundCrewConfig';

/**
 * Ground crew aboard the vessel (spec §8, §9.1, §27 GroundCrewSystem).
 *
 * Crew members are agents with a position on the ship. Lashers take work
 * orders from the crane management system, walk the side walkways and
 * lashing bridges to the work, inspect the equipment, do each restraint or
 * cleat with its own work time, confirm, move to a safe location and signal.
 * They will not walk into the danger zone of a suspended load or the lift
 * zone of a container waiting for the crane, and wait until it is clear.
 * A signalman keeps the crane operator informed with hand signals.
 *
 * The work itself (what a restraint or cleat is, whether it can be done) is
 * owned by the lashing and hatch cover systems; the crew system only
 * performs it, through the callbacks in each work step.
 */

export type CrewRole = 'LASHER' | 'SIGNALMAN';

export type CrewActivity =
  | 'IDLE'
  | 'WALKING'
  | 'CLIMBING'
  | 'WAITING_CLEAR'
  | 'BLOCKED'
  | 'INSPECTING'
  | 'UNLASHING'
  | 'SECURING'
  | 'CONFIRMING'
  | 'SIGNALLING'
  | 'RELEASING_CLEATS'
  | 'FITTING_CLEATS'
  | 'OPERATING_HATCH';

/** Hand signals to the crane operator (spec §8.3). */
export type CrewSignal = 'NONE' | 'READY_TO_LIFT' | 'STOP' | 'LOWER_SLOWLY' | 'RAISE' | 'MOVE_TOWARD_DOCK' | 'MOVE_TOWARD_SHIP' | 'CONTAINER_LANDED' | 'AREA_NOT_CLEAR';

export const SIGNAL_TEXT: Record<CrewSignal, string> = {
  NONE: '—',
  READY_TO_LIFT: 'Ready to lift',
  STOP: 'STOP',
  LOWER_SLOWLY: 'Lower slowly',
  RAISE: 'Raise',
  MOVE_TOWARD_DOCK: 'Move toward dock',
  MOVE_TOWARD_SHIP: 'Move toward ship',
  CONTAINER_LANDED: 'Container landed',
  AREA_NOT_CLEAR: 'Area not clear',
};

/** One thing a crew member does, in order. */
export type CrewStep =
  | { t: 'walk'; to: Vec3 }
  | {
      t: 'work';
      activity: CrewActivity;
      duration: number;
      /** Where the hands are (for facing and animation). */
      at?: Vec3;
      /** Where to stand for the work (walks back there if moved away). */
      stand?: Vec3;
      /** Restraint or cleat being worked, for display. */
      subject?: string;
      /** Can the work start? (Checked until it can.) */
      ready?: () => string | null;
      /** Apply the result when done. */
      action?: () => void;
    }
  | {
      t: 'hold';
      activity: CrewActivity;
      at?: Vec3;
      stand?: Vec3;
      /** Called every step while holding; return true when finished. */
      tick: (dt: number) => boolean;
      /** Called when the hold ends or is abandoned. */
      release?: () => void;
    };

export interface WorkOrder {
  id: string;
  kind: 'UNLASH' | 'SECURE' | 'HATCH_CLEATS' | 'HATCH_OPERATE';
  /** Container or hatch the order is about. */
  containerId: string | null;
  bayIndex: number | null;
  /** Bay-end face, for container work. */
  face: number | null;
  label: string;
  /** Lower goes first. */
  priority: number;
  /** Where the work starts (for choosing the nearest crew member). */
  start: Vec3;
  /** Steps, built when a crew member takes the order. */
  plan: (member: CrewMember) => CrewStep[];
  assignee: string | null;
  done: boolean;
}

export interface CrewMember {
  id: string;
  name: string;
  role: CrewRole;
  position: Vec3;
  /** Facing about +y, rad (0 = +z). */
  heading: number;
  activity: CrewActivity;
  order: WorkOrder | null;
  steps: CrewStep[];
  path: Vec3[];
  /** Time into the current work step, s. */
  progress: number;
  /** What the hands are on (restraint / cleat id). */
  subject: string | null;
  /** Gait phase for walking animation, rad. */
  gait: number;
  /** Signal shown (signalman). */
  signal: CrewSignal;
  /** Why the crew member is waiting, when BLOCKED or WAITING_CLEAR. */
  waitingFor: string | null;
}

/**
 * Is a point unsafe for this crew member? LOAD: under a suspended load (get
 * out); LIFT_ZONE: round a container waiting for the crane (keep out).
 */
export interface Hazard {
  kind: 'LOAD' | 'LIFT_ZONE';
  text: string;
}
export type HazardTest = (p: Vec3, member: CrewMember) => Hazard | null;

export interface CrewEvent {
  memberId: string;
  text: string;
  level: 'info' | 'ok' | 'warn';
}

const LASHER_NAMES = ['Ade', 'Bram', 'Caro', 'Dimi', 'Eli', 'Fen', 'Gus', 'Hana'];

export class GroundCrewSystem {
  readonly members: CrewMember[] = [];
  private readonly orders: WorkOrder[] = [];
  private nextOrder = 1;
  private readonly events: CrewEvent[] = [];
  hazard: HazardTest = () => null;
  onOrderDone: ((order: WorkOrder) => void) | null = null;
  /** Where the signalman should stand (set by the crane management system). */
  signalPost: Vec3 | null = null;

  constructor(
    readonly layout: DeckLayout,
    readonly config: GroundCrewConfig,
  ) {
    const g = layout.geometry;
    const n = config.crew.lashers;
    for (let i = 0; i < n; i++) {
      const z = g.bayCentreZ(Math.round(((i + 0.5) / n) * (g.vessel.bays - 1)));
      this.members.push(this.member(`lasher-${i + 1}`, LASHER_NAMES[i % LASHER_NAMES.length], 'LASHER', layout.walkwayPoint('STBD', z + 1.5 * (i % 2))));
    }
    for (let i = 0; i < config.crew.signalmen; i++) {
      this.members.push(this.member(`signalman-${i + 1}`, i === 0 ? 'Foreman' : `Signalman ${i + 1}`, 'SIGNALMAN', layout.walkwayPoint('STBD', g.bayCentreZ(0))));
    }
  }

  private member(id: string, name: string, role: CrewRole, position: Vec3): CrewMember {
    return { id, name, role, position, heading: 0, activity: 'IDLE', order: null, steps: [], path: [], progress: 0, subject: null, gait: 0, signal: 'NONE', waitingFor: null };
  }

  get lashers(): CrewMember[] {
    return this.members.filter((m) => m.role === 'LASHER');
  }

  get signalman(): CrewMember | undefined {
    return this.members.find((m) => m.role === 'SIGNALMAN');
  }

  drainEvents(): CrewEvent[] {
    return this.events.splice(0, this.events.length);
  }

  private say(m: CrewMember, text: string, level: CrewEvent['level'] = 'info'): void {
    this.events.push({ memberId: m.id, text, level });
  }

  // ---------------------------------------------------------------------------
  // Orders
  // ---------------------------------------------------------------------------

  post(order: Omit<WorkOrder, 'id' | 'assignee' | 'done'>): WorkOrder {
    const o: WorkOrder = { ...order, id: `wo-${this.nextOrder++}`, assignee: null, done: false };
    this.orders.push(o);
    return o;
  }

  pending(): WorkOrder[] {
    return this.orders.filter((o) => !o.done);
  }

  ordersFor(containerId: string): WorkOrder[] {
    return this.orders.filter((o) => !o.done && o.containerId === containerId);
  }

  hatchOrders(bayIndex: number): WorkOrder[] {
    return this.orders.filter((o) => !o.done && o.bayIndex === bayIndex && (o.kind === 'HATCH_CLEATS' || o.kind === 'HATCH_OPERATE'));
  }

  /** Withdraw an unassigned order (e.g. its container was re-handled). */
  cancel(order: WorkOrder): void {
    if (order.assignee) {
      const m = this.members.find((x) => x.id === order.assignee);
      if (m) this.abandon(m);
    }
    order.done = true;
    this.prune();
  }

  private prune(): void {
    for (let i = this.orders.length - 1; i >= 0; i--) if (this.orders[i].done) this.orders.splice(i, 1);
  }

  /** Walking distance estimate between two points, m. */
  routeLength(from: Vec3, to: Vec3): number {
    let d = 0;
    let p = from;
    for (const q of this.layout.route(from, to)) {
      d += Math.abs(q.x - p.x) + Math.abs(q.y - p.y) * 3 + Math.abs(q.z - p.z);
      p = q;
    }
    return d;
  }

  private assign(): void {
    const free = this.lashers.filter((m) => !m.order);
    if (!free.length) return;
    const open = this.orders.filter((o) => !o.done && !o.assignee).sort((a, b) => a.priority - b.priority);
    for (const o of open) {
      const candidates = free.filter((m) => !m.order);
      if (!candidates.length) return;
      let best = candidates[0];
      let bestD = Infinity;
      for (const m of candidates) {
        const d = this.routeLength(m.position, o.start);
        if (d < bestD) {
          bestD = d;
          best = m;
        }
      }
      best.order = o;
      o.assignee = best.id;
      best.steps = o.plan(best);
      best.path = [];
      best.progress = 0;
    }
  }

  private abandon(m: CrewMember): void {
    const s = m.steps[0];
    if (s && s.t === 'hold') s.release?.();
    if (m.order) m.order.assignee = null;
    m.order = null;
    m.steps = [];
    m.path = [];
    m.activity = 'IDLE';
    m.subject = null;
  }

  // ---------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------

  update(dt: number): void {
    this.assign();
    for (const m of this.members) {
      this.evacuateIfUnderLoad(m);
      if (m.role === 'SIGNALMAN') this.updateSignalman(m, dt);
      else this.updateLasher(m, dt);
    }
    this.prune();
  }

  /** Anyone under a suspended load drops what they are doing and walks out from under it. */
  private evacuateIfUnderLoad(m: CrewMember): void {
    const h = this.hazard(m.position, m);
    if (!h || h.kind !== 'LOAD') return;
    const first = m.steps[0];
    if (first && first.t === 'walk' && (first as { evacuate?: boolean }).evacuate) return;
    if (first && first.t === 'hold') first.release?.();
    m.progress = 0;
    const z = m.position.z;
    const options = [this.layout.walkwayPoint('STBD', z), this.layout.walkwayPoint('PORT', z), ...[-8, 8].flatMap((d) => [this.layout.walkwayPoint('STBD', z + d), this.layout.walkwayPoint('PORT', z + d)])];
    const out = options.filter((p) => !this.hazard(p, m)).sort((a, b) => this.routeLength(m.position, a) - this.routeLength(m.position, b))[0] ?? options[0];
    const step = { t: 'walk', to: out, evacuate: true } as CrewStep;
    m.steps.unshift(step);
    m.path = [];
    this.say(m, `${m.name}: load overhead, standing clear.`, 'warn');
  }

  private updateSignalman(m: CrewMember, dt: number): void {
    const post = this.signalPost;
    const evacuating = m.steps[0] && (m.steps[0] as { evacuate?: boolean }).evacuate;
    if (post && !evacuating && Math.hypot(post.x - m.position.x, post.z - m.position.z) > 0.6) {
      if (!m.steps.length || m.steps[0].t !== 'walk' || Math.hypot(m.steps[0].to.x - post.x, m.steps[0].to.z - post.z) > 2) {
        m.steps = [{ t: 'walk', to: post }];
        m.path = [];
      }
    }
    if (m.steps.length) {
      this.walkStep(m, m.steps[0] as Extract<CrewStep, { t: 'walk' }>, dt);
      return;
    }
    m.activity = m.signal === 'NONE' ? 'IDLE' : 'SIGNALLING';
  }

  private updateLasher(m: CrewMember, dt: number): void {
    const step = m.steps[0];
    if (!step) {
      if (m.order) {
        const o = m.order;
        o.done = true;
        m.order = null;
        this.onOrderDone?.(o);
      }
      m.activity = 'IDLE';
      m.subject = null;
      m.waitingFor = null;
      return;
    }
    if (step.t === 'walk') {
      this.walkStep(m, step, dt);
      return;
    }
    if (step.stand && Math.hypot(step.stand.x - m.position.x, step.stand.y - m.position.y, step.stand.z - m.position.z) > 0.35) {
      m.steps.unshift({ t: 'walk', to: step.stand });
      m.path = [];
      return;
    }
    if (step.at) m.heading = Math.atan2(step.at.x - m.position.x, step.at.z - m.position.z);
    if (step.t === 'hold') {
      m.activity = step.activity;
      m.waitingFor = null;
      if (step.tick(dt)) {
        step.release?.();
        m.steps.shift();
      }
      return;
    }
    // Work step.
    if (m.progress === 0 && step.ready) {
      const why = step.ready();
      if (why) {
        m.activity = 'BLOCKED';
        m.waitingFor = why;
        return;
      }
    }
    const hazard = this.hazard(m.position, m);
    if (hazard) {
      m.activity = 'WAITING_CLEAR';
      m.waitingFor = hazard.text;
      return;
    }
    m.activity = step.activity;
    m.subject = step.subject ?? null;
    m.waitingFor = null;
    m.progress += dt;
    if (m.progress >= step.duration) {
      m.progress = 0;
      step.action?.();
      m.steps.shift();
      m.subject = null;
    }
  }

  private walkStep(m: CrewMember, step: Extract<CrewStep, { t: 'walk' }>, dt: number): void {
    if (!m.path.length) {
      m.path = this.layout.route(m.position, step.to);
      if (!m.path.length) {
        m.steps.shift();
        return;
      }
    }
    const target = m.path[0];
    const dx = target.x - m.position.x;
    const dy = target.y - m.position.y;
    const dz = target.z - m.position.z;
    const horiz = Math.hypot(dx, dz);
    const climbing = horiz < 1e-3 && Math.abs(dy) > 1e-3;
    const speed = climbing ? this.config.crew.climbSpeed : this.config.crew.walkSpeed;
    const dist = Math.hypot(dx, dy, dz);
    const move = Math.min(dist, speed * dt);
    const next = dist > 1e-9 ? { x: m.position.x + (dx / dist) * move, y: m.position.y + (dy / dist) * move, z: m.position.z + (dz / dist) * move } : { ...target };
    // Never walk into a danger zone; anyone already inside keeps going to get out.
    const ahead = this.hazard(next, m);
    if (ahead && !this.hazard(m.position, m)) {
      m.activity = 'WAITING_CLEAR';
      m.waitingFor = ahead.text;
      return;
    }
    m.waitingFor = null;
    m.activity = climbing ? 'CLIMBING' : 'WALKING';
    if (!climbing && horiz > 1e-6) m.heading = Math.atan2(dx, dz);
    m.gait += (move / 0.75) * Math.PI;
    m.position = next;
    if (move >= dist - 1e-9) {
      m.position = { ...target };
      m.path.shift();
      if (!m.path.length) m.steps.shift();
    }
  }

  /** Crew members within `r` (horizontally) of a point, optionally below a height. */
  near(p: { x: number; z: number }, r: number): CrewMember[] {
    return this.members.filter((m) => Math.hypot(m.position.x - p.x, m.position.z - p.z) < r);
  }
}
