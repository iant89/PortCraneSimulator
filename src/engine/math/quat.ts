import type { Vec3 } from './vec3';

/** Unit quaternion (x, y, z, w). Independent of Three.js by design. */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const IDENTITY: Readonly<Quat> = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });

export const quat = (x = 0, y = 0, z = 0, w = 1): Quat => ({ x, y, z, w });

export const fromAxisAngle = (axis: Vec3, angle: number): Quat => {
  const half = angle / 2;
  const s = Math.sin(half);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(half) };
};

export const multiply = (a: Quat, b: Quat): Quat => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});

export const conjugate = (q: Quat): Quat => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });

export const normalizeQuat = (q: Quat): Quat => {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  return len > 1e-12 ? { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len } : { ...IDENTITY };
};

/** Shortest-arc rotation taking unit vector `from` onto unit vector `to`. */
export const fromUnitVectors = (from: Vec3, to: Vec3): Quat => {
  let r = from.x * to.x + from.y * to.y + from.z * to.z + 1;
  let x: number;
  let y: number;
  let z: number;
  if (r < 1e-9) {
    r = 0;
    if (Math.abs(from.x) > Math.abs(from.z)) {
      x = -from.y;
      y = from.x;
      z = 0;
    } else {
      x = 0;
      y = -from.z;
      z = from.y;
    }
  } else {
    x = from.y * to.z - from.z * to.y;
    y = from.z * to.x - from.x * to.z;
    z = from.x * to.y - from.y * to.x;
  }
  return normalizeQuat({ x, y, z, w: r });
};

/** Rotate a vector by a unit quaternion. */
export const rotateVec = (q: Quat, v: Vec3): Vec3 => {
  const ix = q.w * v.x + q.y * v.z - q.z * v.y;
  const iy = q.w * v.y + q.z * v.x - q.x * v.z;
  const iz = q.w * v.z + q.x * v.y - q.y * v.x;
  const iw = -q.x * v.x - q.y * v.y - q.z * v.z;
  return {
    x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y,
    y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
    z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x,
  };
};

/** Spherical linear interpolation (spec §21: quaternion interpolation for rotation). */
export const slerp = (a: Quat, b: Quat, t: number): Quat => {
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let cosHalf = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cosHalf < 0) {
    cosHalf = -cosHalf;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (cosHalf > 0.9995) {
    return normalizeQuat({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }
  const half = Math.acos(cosHalf);
  const sinHalf = Math.sqrt(1 - cosHalf * cosHalf);
  const ra = Math.sin((1 - t) * half) / sinHalf;
  const rb = Math.sin(t * half) / sinHalf;
  return { x: a.x * ra + bx * rb, y: a.y * ra + by * rb, z: a.z * ra + bz * rb, w: a.w * ra + bw * rb };
};

/**
 * Angular velocity (rad/s, world frame) that rotates `prev` into `next` over `dt`.
 */
export const angularVelocityBetween = (prev: Quat, next: Quat, dt: number): Vec3 => {
  let d = multiply(next, conjugate(prev));
  if (d.w < 0) d = { x: -d.x, y: -d.y, z: -d.z, w: -d.w };
  const sinHalf = Math.hypot(d.x, d.y, d.z);
  if (sinHalf < 1e-12 || dt <= 0) return { x: 0, y: 0, z: 0 };
  const angle = 2 * Math.atan2(sinHalf, d.w);
  const k = angle / (sinHalf * dt);
  return { x: d.x * k, y: d.y * k, z: d.z * k };
};
