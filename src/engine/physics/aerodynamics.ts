import { AIR_DENSITY } from '../simulation/constants';
import { conjugate, rotateVec, type Quat } from '../math/quat';
import { length, scale, type Vec3 } from '../math/vec3';

/** Box dimensions in the body's local frame (metres). */
export interface BoxDimensions {
  /** Along local z (a container's long axis). */
  length: number;
  /** Along local x. */
  width: number;
  /** Along local y. */
  height: number;
}

/**
 * Area of a box projected onto the plane normal to `localDirection` (unit
 * vector in the box's local frame). A 40 ft container broadside to the wind
 * presents ~32 m²; end-on it presents ~6 m².
 */
export const projectedArea = (dims: BoxDimensions, localDirection: Vec3): number =>
  Math.abs(localDirection.x) * dims.height * dims.length +
  Math.abs(localDirection.y) * dims.width * dims.length +
  Math.abs(localDirection.z) * dims.height * dims.width;

export interface AeroResult {
  force: Vec3;
  /** Exposed area normal to the relative airflow, m². */
  exposedArea: number;
}

/**
 * Quadratic aerodynamic drag on a box: F = ½ ρ Cd A |v| v, where v is the air
 * velocity relative to the body and A depends on the body's orientation.
 */
export const boxDrag = (
  relativeAirVelocity: Vec3,
  rotation: Quat,
  dims: BoxDimensions,
  dragCoefficient: number,
  airDensity = AIR_DENSITY,
): AeroResult => {
  const speed = length(relativeAirVelocity);
  if (speed < 1e-9) return { force: { x: 0, y: 0, z: 0 }, exposedArea: 0 };
  const worldDir = scale(relativeAirVelocity, 1 / speed);
  const localDir = rotateVec(conjugate(rotation), worldDir);
  const area = projectedArea(dims, localDir);
  const magnitude = 0.5 * airDensity * dragCoefficient * area * speed * speed;
  return { force: scale(worldDir, magnitude), exposedArea: area };
};
