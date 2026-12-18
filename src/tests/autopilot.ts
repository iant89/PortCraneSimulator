import type { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { NEUTRAL_INPUT, type CraneInput } from '../gameplay/input/CraneInput';
import type { SpreaderEvent } from '../gameplay/spreader/SpreaderSystem';

/**
 * A scripted test operator: drives the crane through the same normalised
 * joystick commands a player gives, closed-loop on what the cab instruments
 * show. Used only by tests.
 */
export class TestOperator {
  readonly events: SpreaderEvent[] = [];
  private pending: Partial<CraneInput> = {};
  private command: Partial<CraneInput> = {};

  constructor(readonly sim: CraneSimulation) {
    sim.setInputProvider(() => {
      const c = { ...NEUTRAL_INPUT, ...this.command, ...this.pending };
      this.pending = {};
      return c;
    });
  }

  private run(seconds: number, until?: () => boolean): boolean {
    const steps = Math.round(seconds / this.sim.dt);
    for (let i = 0; i < steps; i++) {
      this.sim.step();
      this.events.push(...this.sim.drainEvents());
      if (until?.()) return true;
    }
    return false;
  }

  wait(seconds: number): void {
    this.command = {};
    this.run(seconds);
  }

  /** Hold the controls neutral until a condition holds (or the timeout passes). */
  waitUntil(condition: () => boolean, timeout = 300): boolean {
    this.command = {};
    if (condition()) return true;
    return this.run(timeout, condition);
  }

  /** Bottom of the hoisted body (container or bare spreader), m. */
  bottom(): number {
    const s = this.sim.state;
    return s.load.position.y - this.sim.load.properties.dimensions.height / 2;
  }

  /** Hoist until the hoisted body's underside is at `y`. */
  hoistTo(y: number, timeout = 120): boolean {
    const ok = this.run(timeout, () => {
      const err = y - this.bottom();
      this.command = { hoist: Math.max(-1, Math.min(1, err * 0.6)) };
      return Math.abs(err) < 0.15;
    });
    this.command = {};
    return ok;
  }

  /** Travel the trolley and gantry until the load hangs still over (x, z). */
  travelTo(x: number, z: number, tolerance = 0.03, timeout = 240): boolean {
    const cfg = this.sim.config;
    // Speed that can still be braked away (with margin for the anti-sway shaping lag).
    // Like a skilled operator: chase the target, and follow the load to damp its swing.
    const command = (err: number, swingOffset: number, maxSpeed: number, braking: number) => {
      const near = Math.abs(err) < tolerance * 0.3;
      const v = near ? 0 : Math.sign(err) * Math.min(maxSpeed, 0.5 * Math.sqrt(2 * braking * Math.abs(err)), Math.abs(err) * 0.4 + 0.02);
      return Math.max(-1, Math.min(1, (v + 0.5 * swingOffset) / maxSpeed));
    };
    const ok = this.run(timeout, () => {
      const s = this.sim.state;
      const ex = x - s.trolley.position;
      const ez = z - s.gantry.position;
      this.command = {
        trolleyVertical: command(ex, s.load.position.x - s.trolley.position, cfg.trolley.maxSpeed, cfg.trolley.maxBraking),
        trolleyHorizontal: command(ez, s.load.position.z - s.gantry.position, cfg.gantry.maxSpeed, cfg.gantry.maxBraking),
      };
      const lx = x - s.load.position.x;
      const lz = z - s.load.position.z;
      return Math.hypot(ex, ez) < tolerance && Math.hypot(lx, lz) < tolerance && Math.hypot(s.load.velocity.x, s.load.velocity.z) < 0.02;
    });
    this.command = {};
    return ok;
  }

  /** Lower slowly until the load lands. */
  land(timeout = 120): boolean {
    const ok = this.run(timeout, () => {
      const clearance = this.sim.state.loadClearance;
      this.command = { hoist: -Math.max(0.08, Math.min(1, clearance * 0.25)) };
      return this.sim.state.spreader.landed || (this.sim.state.load.contact === 'GROUNDED' && this.sim.state.cable.slack);
    });
    // Pay out a little more so the landing pins seat.
    this.command = { hoist: -0.1 };
    this.run(0.6);
    this.command = {};
    return ok;
  }

  lock(): void {
    this.pending = { spreaderLock: true };
    this.wait(this.sim.config.spreader.twistlockTime + 0.4);
  }

  unlock(): void {
    this.pending = { spreaderUnlock: true };
    this.wait(this.sim.config.spreader.twistlockTime + 0.4);
  }

  /** Full move: rise to a safe height, travel, settle and land. */
  moveAndLand(x: number, z: number, safeY: number): boolean {
    return this.hoistTo(safeY) && this.travelTo(x, z) && this.land();
  }
}
