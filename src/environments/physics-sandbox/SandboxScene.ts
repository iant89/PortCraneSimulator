import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import { CraneScene } from '../shared/CraneScene';

export type { CameraMode } from '../shared/CraneScene';

/** The physics sandbox: the crane over open ground with practice pads. */
export class SandboxScene extends CraneScene {
  constructor(config: CraneConfig, container: ContainerInstance) {
    super(config, container);
    this.buildGround();
  }
}
