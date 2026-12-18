import type { Vec3 } from '../../engine/math/vec3';
import type { CargoWorld } from '../simulation/CargoWorld';
import type { DeckLayout } from '../crew/DeckLayout';
import type { GroundCrewConfig } from '../crew/GroundCrewConfig';
import { BAY_PITCH, DECK_BASE_Y, HATCH_UNDERSIDE_Y, type VesselGeometry } from './Vessel';

/**
 * Hydraulic folding hatch covers (spec §10, §12.2).
 *
 * Each hold has a two-panel cover hinged at the bay ends. Cleats on the
 * coaming hold it down; the crew must knock off every cleat, then a crew
 * member at the hatch control stand runs the hydraulics. The rams only move
 * the panels while the operator holds the control, the cleats are off and
 * nobody is in the sweep of the panels. Folded upright, the panels stand
 * over the bay-end structure and are solid to the crane like any other
 * structure; flat, the cover is the deck the deck stows stand on.
 */

export type HatchCondition = 'CLOSED_CLEATED' | 'CLOSED' | 'OPENING' | 'OPEN' | 'CLOSING';

export interface HatchCleat {
  id: string;
  bayIndex: number;
  position: Vec3;
  face: number;
  fitted: boolean;
}

export interface HatchCover {
  bayIndex: number;
  cleats: HatchCleat[];
  /** Panel fold angle, rad: 0 flat (closed) … openAngle (upright). */
  angle: number;
  /** Fold rate, rad/s. */
  rate: number;
  /** Command from the control stand: −1 close, 0 hold, +1 open. */
  drive: -1 | 0 | 1;
  /** Why the last drive command could not move the panels. */
  inhibit: string | null;
}

/** Panel thickness, m: the cover's depth from its underside to the deck stow base. */
const PANEL_THICKNESS = DECK_BASE_Y - HATCH_UNDERSIDE_Y;

export class HatchCoverSystem {
  readonly covers: HatchCover[] = [];
  /** Is anyone in the panels' sweep? Supplied by the crew system. */
  crewInSweep: (bayIndex: number) => boolean = () => false;
  /** Is there cargo standing on the cover? Supplied by the dependency system. */
  cargoOnCover: (bayIndex: number) => boolean = () => false;
  /** Cover reached fully open / fully closed. */
  onChange: ((bayIndex: number, open: boolean) => void) | null = null;
  version = 0;

  constructor(
    readonly geometry: VesselGeometry,
    readonly layout: DeckLayout,
    readonly config: GroundCrewConfig['hatch'],
    readonly world: CargoWorld,
  ) {
    const [hx0, hx1] = geometry.holdSpanX();
    for (let b = 0; b < geometry.vessel.bays; b++) {
      const cleats: HatchCleat[] = [];
      const n = Math.max(2, Math.round(config.cleatsPerCover / 2) * 2);
      for (let k = 0; k < n; k++) {
        const face = k % 2 === 0 ? b : b + 1;
        const along = Math.floor(k / 2) / Math.max(1, n / 2 - 1);
        const x = n === 2 ? (hx0 + hx1) / 2 : hx0 + 0.5 + (hx1 - hx0 - 1) * along;
        const zc = geometry.bayCentreZ(b);
        cleats.push({ id: `cleat-${b}-${k}`, bayIndex: b, face, fitted: true, position: { x, y: DECK_BASE_Y, z: zc + (face === b ? -1 : 1) * (BAY_PITCH / 2 - 0.45) } });
      }
      this.covers.push({ bayIndex: b, cleats, angle: 0, rate: 0, drive: 0, inhibit: null });
      // Folded panels: contact boxes enabled only while the cover stands open.
      const zc = geometry.bayCentreZ(b);
      const edge = BAY_PITCH / 2 - 0.45;
      // Each panel hinges at its outer bottom edge and stands up over the bay-end structure.
      const top = HATCH_UNDERSIDE_Y + edge;
      world.addStatic({ id: this.foldId(b, 'FORE'), kind: 'HATCH', min: { x: hx0, y: HATCH_UNDERSIDE_Y, z: zc - edge - PANEL_THICKNESS }, max: { x: hx1, y: top, z: zc - edge } });
      world.addStatic({ id: this.foldId(b, 'AFT'), kind: 'HATCH', min: { x: hx0, y: HATCH_UNDERSIDE_Y, z: zc + edge }, max: { x: hx1, y: top, z: zc + edge + PANEL_THICKNESS } });
      world.setStaticEnabled(this.foldId(b, 'FORE'), false);
      world.setStaticEnabled(this.foldId(b, 'AFT'), false);
    }
  }

  foldId(bayIndex: number, panel: 'FORE' | 'AFT'): string {
    return `hatch-${bayIndex}-fold-${panel.toLowerCase()}`;
  }

  cover(bayIndex: number): HatchCover {
    return this.covers[bayIndex];
  }

  condition(bayIndex: number): HatchCondition {
    const c = this.covers[bayIndex];
    if (c.angle >= this.config.openAngle - 1e-6) return 'OPEN';
    if (c.angle <= 1e-6 && c.rate === 0) return c.cleats.every((k) => k.fitted) ? 'CLOSED_CLEATED' : 'CLOSED';
    return c.rate < 0 || c.drive < 0 ? 'CLOSING' : 'OPENING';
  }

  isOpen(bayIndex: number): boolean {
    return this.condition(bayIndex) === 'OPEN';
  }

  /** 0 closed … 1 open, for animation. */
  openness(bayIndex: number): number {
    return this.covers[bayIndex].angle / this.config.openAngle;
  }

  cleatsFitted(bayIndex: number): boolean {
    return this.covers[bayIndex].cleats.every((k) => k.fitted);
  }

  cleatsReleased(bayIndex: number): boolean {
    return this.covers[bayIndex].cleats.every((k) => !k.fitted);
  }

  /** Knock off or fit a cleat. Cleats only go on a cover lying flat. */
  setCleat(id: string, fitted: boolean): boolean {
    for (const c of this.covers) {
      const k = c.cleats.find((x) => x.id === id);
      if (!k) continue;
      if (fitted && c.angle > 1e-6) return false;
      k.fitted = fitted;
      this.version++;
      return true;
    }
    return false;
  }

  /** Why the cover cannot move in this direction now, or null. */
  driveRefusal(bayIndex: number, dir: -1 | 1): string | null {
    const c = this.covers[bayIndex];
    if (dir > 0 && c.angle >= this.config.openAngle) return 'Fully open';
    if (dir < 0 && c.angle <= 0) return 'Fully closed';
    if (c.cleats.some((k) => k.fitted)) return 'Cleats fitted';
    if (this.cargoOnCover(bayIndex)) return 'Cargo on the hatch cover';
    if (this.crewInSweep(bayIndex)) return 'Crew in the way of the panels';
    return null;
  }

  /** Control stand command (held by the operating crew member every step). */
  command(bayIndex: number, drive: -1 | 0 | 1): void {
    this.covers[bayIndex].drive = drive;
  }

  step(dt: number): void {
    const cfg = this.config;
    for (const c of this.covers) {
      const wasOpen = c.angle >= cfg.openAngle - 1e-6;
      const wasClosed = c.angle <= 1e-6;
      c.inhibit = c.drive !== 0 ? this.driveRefusal(c.bayIndex, c.drive) : null;
      const target = c.drive !== 0 && !c.inhibit ? c.drive * cfg.maxRate : 0;
      // Hydraulic flow limits the fold rate; the valves ramp it up and down.
      const dv = target - c.rate;
      c.rate += Math.sign(dv) * Math.min(Math.abs(dv), cfg.acceleration * dt);
      const before = c.angle;
      let next = c.angle + c.rate * dt;
      if (next >= cfg.openAngle) {
        next = cfg.openAngle;
        if (c.rate > 0) c.rate = 0;
      }
      if (next <= 0) {
        next = 0;
        if (c.rate < 0) c.rate = 0;
      }
      c.angle = next;
      if (c.angle !== before) this.version++;
      const isOpen = c.angle >= cfg.openAngle - 1e-6;
      const isClosed = c.angle <= 1e-6;
      if (!wasClosed && isClosed) this.setStatics(c.bayIndex, 'CLOSED');
      if (wasClosed && !isClosed) this.setStatics(c.bayIndex, 'MOVING');
      if (!wasOpen && isOpen) this.setStatics(c.bayIndex, 'OPEN');
      if (wasOpen && !isOpen) this.setStatics(c.bayIndex, 'MOVING');
      if (!wasOpen && isOpen) this.onChange?.(c.bayIndex, true);
      if (wasOpen && !isOpen) this.onChange?.(c.bayIndex, false);
    }
  }

  /**
   * Contact boxes: the flat cover is a deck until it leaves its seat; folded
   * panels are solid once upright. While moving, both stay solid so nothing
   * is lowered through the sweep.
   */
  private setStatics(bayIndex: number, s: 'CLOSED' | 'MOVING' | 'OPEN'): void {
    this.world.setStaticEnabled(this.geometry.hatchId(bayIndex), s !== 'OPEN');
    this.world.setStaticEnabled(this.foldId(bayIndex, 'FORE'), s !== 'CLOSED');
    this.world.setStaticEnabled(this.foldId(bayIndex, 'AFT'), s !== 'CLOSED');
  }
}

