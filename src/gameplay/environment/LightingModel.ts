import type { Vec3 } from '../../engine/math/vec3';
import type { EnvironmentConfig, MastRow } from './EnvironmentConfig';
import type { CraneLightingConfig } from '../crane/CraneConfig';

/**
 * Artificial lighting of the berth (spec §14.1). Every floodlight is a
 * point source aimed straight down; illuminance on the ground follows the
 * inverse-square cosine law E = I·cosθ / d². The renderer places its lamp
 * heads, light pools and real lights from this same fixture list, so the lit
 * areas you see are the ones the model computes.
 */
export type FixtureGroup = 'DOCK' | 'CRANE' | 'WORK' | 'SHIP';

export interface Fixture {
  id: string;
  group: FixtureGroup;
  /** World position, or relative to the crane (x trolley axis, z gantry offset) when `onCrane`. */
  position: Vec3;
  /** Luminous intensity straight down, cd. */
  intensityCd: number;
  /** Rides with the crane (boom floodlights). */
  onCrane?: boolean;
  /** Rides with the trolley (work lights). */
  onTrolley?: boolean;
}

export interface CranePose {
  gantryZ: number;
  trolleyX: number;
}

export type FixtureSwitches = Record<FixtureGroup, boolean>;

const mastRow = (prefix: string, row: MastRow): Fixture[] => {
  const out: Fixture[] = [];
  for (let z = row.zFrom, i = 0; z <= row.zTo + 1e-6; z += row.spacing, i++) {
    out.push({ id: `${prefix}-${i}`, group: 'DOCK', position: { x: row.x, y: row.height, z }, intensityCd: row.intensityCd });
  }
  return out;
};

export class LightingModel {
  readonly fixtures: Fixture[] = [];

  /**
   * @param craneLights the crane's own floodlight fit (spec §19.2 LIGHTING):
   * the boom lamps keep their positions and share the crane's total intensity
   * in the same proportions as the reference fit. Defaults to the reference.
   */
  constructor(cfg: EnvironmentConfig['fixtures'], craneSuspensionHeight = 38, craneLights?: CraneLightingConfig) {
    this.fixtures.push(...mastRow('dock-mast', cfg.dockMasts), ...mastRow('yard-mast', cfg.yardMasts));
    const boomTotal = cfg.craneBoom.reduce((s, b) => s + b.intensityCd, 0);
    const boomScale = craneLights && boomTotal > 0 ? craneLights.boomIntensityCd / boomTotal : 1;
    cfg.craneBoom.forEach((b, i) => {
      for (const side of [-1, 1]) {
        this.fixtures.push({ id: `boom-${i}-${side < 0 ? 'n' : 's'}`, group: 'CRANE', position: { x: b.x, y: b.y, z: side * 3.2 }, intensityCd: (b.intensityCd * boomScale) / 2, onCrane: true });
      }
    });
    const work = craneLights?.workIntensityCd ?? cfg.workLights.intensityCd;
    for (const x of [-2, 2]) {
      this.fixtures.push({ id: `work-${x < 0 ? 'l' : 'w'}`, group: 'WORK', position: { x, y: craneSuspensionHeight - 0.4, z: 0 }, intensityCd: work / 2, onTrolley: true });
    }
  }

  /** Luminous intensity of one trolley work light, cd. */
  get workLightCd(): number {
    return this.fixtures.find((f) => f.group === 'WORK')?.intensityCd ?? 0;
  }

  /** Add fixtures that belong to a scene (the ship's deck floodlights). */
  add(...fixtures: Fixture[]): void {
    this.fixtures.push(...fixtures);
  }

  /** World position of a fixture with the crane at `pose`. */
  positionOf(f: Fixture, pose: CranePose): Vec3 {
    if (f.onTrolley) return { x: pose.trolleyX + f.position.x, y: f.position.y, z: pose.gantryZ + f.position.z };
    if (f.onCrane) return { x: f.position.x, y: f.position.y, z: pose.gantryZ + f.position.z };
    return f.position;
  }

  /** Horizontal-plane illuminance from the switched-on floodlights at a point, lux. */
  artificialLux(p: Vec3, pose: CranePose, on: FixtureSwitches): number {
    let lux = 0;
    for (const f of this.fixtures) {
      if (!on[f.group]) continue;
      const q = this.positionOf(f, pose);
      const h = q.y - p.y;
      if (h <= 0.5) continue;
      const d2 = (q.x - p.x) ** 2 + h * h + (q.z - p.z) ** 2;
      // Floodlight optics: cosθ for the surface plus a beam that narrows to the sides (cos²).
      const cos = h / Math.sqrt(d2);
      lux += (f.intensityCd * cos * cos * cos) / d2;
    }
    return lux;
  }
}
