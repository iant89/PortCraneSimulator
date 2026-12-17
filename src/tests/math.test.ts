import { describe, expect, it } from 'vitest';
import { fromAxisAngle, rotateVec, slerp, angularVelocityBetween, fromUnitVectors } from '../engine/math/quat';
import { projectedArea, boxDrag } from '../engine/physics/aerodynamics';
import { SeededRandom } from '../engine/math/random';
import { IDENTITY } from '../engine/math/quat';

describe('math utilities', () => {
  it('slerps halfway between two rotations', () => {
    const a = fromAxisAngle({ x: 0, y: 1, z: 0 }, 0);
    const b = fromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
    const m = slerp(a, b, 0.5);
    const v = rotateVec(m, { x: 1, y: 0, z: 0 });
    expect(v.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(v.z).toBeCloseTo(-Math.SQRT1_2, 6);
  });

  it('recovers angular velocity from successive rotations', () => {
    const a = fromAxisAngle({ x: 0, y: 0, z: 1 }, 0.1);
    const b = fromAxisAngle({ x: 0, y: 0, z: 1 }, 0.1 + 0.02);
    const w = angularVelocityBetween(a, b, 0.01);
    expect(w.z).toBeCloseTo(2, 6);
  });

  it('builds shortest-arc rotations', () => {
    const q = fromUnitVectors({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 });
    const v = rotateVec(q, { x: 0, y: 1, z: 0 });
    expect(v.x).toBeCloseTo(1, 9);
  });

  it('computes container projected area by orientation', () => {
    const dims = { length: 12.192, width: 2.438, height: 2.591 };
    expect(projectedArea(dims, { x: 1, y: 0, z: 0 })).toBeCloseTo(12.192 * 2.591, 6); // broadside
    expect(projectedArea(dims, { x: 0, y: 0, z: 1 })).toBeCloseTo(2.438 * 2.591, 6); // end-on
  });

  it('applies quadratic drag along the relative airflow', () => {
    const dims = { length: 12.192, width: 2.438, height: 2.591 };
    const slow = boxDrag({ x: 5, y: 0, z: 0 }, IDENTITY, dims, 1.2);
    const fast = boxDrag({ x: 10, y: 0, z: 0 }, IDENTITY, dims, 1.2);
    expect(fast.force.x / slow.force.x).toBeCloseTo(4, 6);
    expect(slow.force.x).toBeCloseTo(0.5 * 1.225 * 1.2 * 12.192 * 2.591 * 25, 3);
  });

  it('produces a repeatable random sequence from a seed', () => {
    const a = new SeededRandom(42);
    const b = new SeededRandom(42);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });
});
