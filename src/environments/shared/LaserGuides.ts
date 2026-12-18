import * as THREE from 'three/webgpu';
import type { AlignmentStatus } from '../../gameplay/spreader/AlignmentSensor';

/** One frame of laser guides, in world coordinates (computed by the runtime from render state). */
export interface LaserFrame {
  /** The hoisted body's four bottom corners, in order round the footprint, with the surface each beam hits. */
  corners: Array<{ x: number; y: number; z: number; hitY: number }>;
  /** Footprint centre on the surface below. */
  centre: { x: number; z: number; hitY: number };
  /** Footprint heading, rad, and size, m. */
  yaw: number;
  length: number;
  width: number;
  status: AlignmentStatus;
}

const COLORS: Record<AlignmentStatus, number> = {
  ALIGNED: 0x38ff7a,
  CAPTURE: 0xffc23a,
  ADJUST: 0xff3b30,
  NONE: 0xff3b30,
};

/** Centre-line overshoot beyond the footprint: along and across, m. */
const OVERSHOOT_ALONG = 2.5;
const OVERSHOOT_ACROSS = 1.6;
/** Lift off the surface so the projected lines never z-fight with it, m. */
const LIFT = 0.03;

/**
 * Spreader laser guides: a beam straight down from each corner, the
 * footprint traced on whatever the beams hit, and a centre cross that runs
 * past the box so it can be lined up with a chassis or cell guide.
 * Lines rasterise at one pixel at any distance, so they stay readable from
 * the cab 40 m up; the spots are small bright discs.
 */
export class LaserGuides {
  readonly group = new THREE.Group();
  private readonly positions = new Float32Array(16 * 2 * 3);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.LineBasicMaterial({ color: COLORS.ADJUST, transparent: true, opacity: 0.95, toneMapped: false, depthWrite: false });
  private readonly spotMaterial = new THREE.MeshBasicMaterial({ color: COLORS.ADJUST, transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false });
  private readonly spots: THREE.Mesh[] = [];

  constructor() {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    const lines = new THREE.LineSegments(this.geometry, this.material);
    lines.frustumCulled = false;
    lines.renderOrder = 5;
    this.group.add(lines);
    const disc = new THREE.CircleGeometry(0.09, 16);
    disc.rotateX(-Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(disc, this.spotMaterial);
      m.renderOrder = 5;
      this.spots.push(m);
      this.group.add(m);
    }
    this.group.visible = false;
  }

  update(f: LaserFrame | null): void {
    this.group.visible = !!f;
    if (!f) return;
    const color = COLORS[f.status];
    this.material.color.setHex(color);
    this.spotMaterial.color.setHex(color);
    const p = this.positions;
    let i = 0;
    const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
      p[i++] = ax;
      p[i++] = ay;
      p[i++] = az;
      p[i++] = bx;
      p[i++] = by;
      p[i++] = bz;
    };
    const c = f.corners;
    for (let k = 0; k < 4; k++) {
      const a = c[k];
      const b = c[(k + 1) % 4];
      seg(a.x, a.y, a.z, a.x, a.hitY + LIFT, a.z);
      seg(a.x, a.hitY + LIFT, a.z, b.x, b.hitY + LIFT, b.z);
      this.spots[k].position.set(a.x, a.hitY + LIFT, a.z);
    }
    // Centre cross: along the box (local z) and across it (local x).
    const along = { x: Math.sin(f.yaw), z: Math.cos(f.yaw) };
    const across = { x: Math.cos(f.yaw), z: -Math.sin(f.yaw) };
    const y = f.centre.hitY + LIFT;
    const la = f.length / 2 + OVERSHOOT_ALONG;
    const lc = f.width / 2 + OVERSHOOT_ACROSS;
    seg(f.centre.x - along.x * la, y, f.centre.z - along.z * la, f.centre.x + along.x * la, y, f.centre.z + along.z * la);
    seg(f.centre.x - across.x * lc, y, f.centre.z - across.z * lc, f.centre.x + across.x * lc, y, f.centre.z + across.z * lc);
    this.spots[4].position.set(f.centre.x, y, f.centre.z);
    this.geometry.setDrawRange(0, i / 3);
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}
