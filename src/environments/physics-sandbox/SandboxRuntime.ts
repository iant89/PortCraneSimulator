import { CraneSimulation, type ContainerPlacement } from '../../gameplay/simulation/CraneSimulation';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import { CraneRuntime } from '../shared/CraneRuntime';
import { SandboxScene } from './SandboxScene';

export type { FrameRateMode, FrameStats, OperatorState, RadioMessage, SwingSample, TelemetrySnapshot } from '../shared/CraneRuntime';

/** Where the sandbox container rests at start and on "reset to pad". */
export const SANDBOX_PAD: ContainerPlacement = { x: 24, z: 0, yaw: 0 };

/** The physics sandbox runtime: one container on open ground, with tuning controls (spec §32.3). */
export class SandboxRuntime extends CraneRuntime<SandboxScene> {
  constructor(crane: CraneConfig, container: ContainerInstance) {
    super(new CraneSimulation({ crane, container, initialTrolleyPosition: 6, initialCableLength: 28, containerPlacement: SANDBOX_PAD }), new SandboxScene(crane, container));
    this.radio('CMS', 'Shift started. Container on pad 3 is cleared for lifting.', 'info');
  }

  setContainer(container: ContainerInstance): void {
    const typeChanged = container.type.id !== this.sim.container.type.id || container.containerId !== this.sim.container.containerId;
    this.sim.setContainer(container);
    if (typeChanged) {
      this.scene.setContainer(container);
      this.sim.hangAtRest(this.sim.state.cable.length);
      this.runner.resync();
    }
    this.publish();
  }

  /** Reset the load to hang still at a given cable length (adjustable cable length, spec §32.3). */
  hangAt(cableLength: number): void {
    this.sim.resetAttached(cableLength);
    this.runner.resync();
    this.history = [];
    this.lastHistoryTime = -Infinity;
    this.publish();
  }

  /** Put the container back on its pad with the empty spreader above (spreader practice). */
  resetToPad(lashed = false): void {
    this.sim.resetOnGround({ ...SANDBOX_PAD, state: lashed ? 'SECURED' : 'CLEARED' }, this.sim.state.cable.length);
    this.runner.resync();
    this.radio('CMS', lashed ? 'Container on pad 3 is lashed. Clear lashings before locking.' : 'Container on pad 3 is cleared for lifting.', 'info');
    this.publish();
  }

  /** Stand-in for the lashing crew (Stage 4). */
  clearLashings(): void {
    if (this.sim.clearLashings()) this.radio('CMS', 'Lashings removed. Container cleared.', 'ok');
    this.publish();
  }

}
