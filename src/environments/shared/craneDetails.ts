import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Secondary steelwork that makes the quay crane read as a real machine:
 * gantry wheels, knee braces, boom catwalks with handrails, girder
 * stiffeners, trolley rails, a boom-tip head, a stair tower and an
 * aircraft warning light. Everything is static, so parts sharing a
 * material are merged into one mesh (a handful of draw calls in all).
 */
export interface CraneFrame {
  landX: number;
  waterX: number;
  legZ: number;
  portalY: number;
  girderY: number;
  girderZ: number;
  boomBackX: number;
  boomTipX: number;
  apex: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);

export class Batch {
  private readonly parts: THREE.BufferGeometry[] = [];
  constructor(readonly material: THREE.Material) {}
  box(w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0): void {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rotY) g.rotateY(rotY);
    this.parts.push(g.translate(x, y, z));
  }
  tube(a: THREE.Vector3, b: THREE.Vector3, r: number, sides = 6): void {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 1e-3) return;
    const g = new THREE.CylinderGeometry(r, r, len, sides);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
    g.applyQuaternion(q);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.parts.push(g.translate(mid.x, mid.y, mid.z));
  }
  /** A flat plate of width w (across x) and thickness t from a to b (a and b share x). */
  slab(a: THREE.Vector3, b: THREE.Vector3, w: number, t: number): void {
    const len = a.distanceTo(b);
    const g = new THREE.BoxGeometry(w, t, len);
    g.rotateX(-Math.atan2(b.y - a.y, b.z - a.z));
    const mid = a.clone().add(b).multiplyScalar(0.5);
    this.parts.push(g.translate(mid.x, mid.y, mid.z));
  }
  wheel(x: number, y: number, z: number, r: number, w: number): void {
    const g = new THREE.CylinderGeometry(r, r, w, 14);
    g.rotateZ(Math.PI / 2);
    this.parts.push(g.translate(x, y, z));
  }
  mesh(castShadow = true): THREE.Mesh | null {
    if (!this.parts.length) return null;
    const geos = this.parts.map((g) => (g.index ? g.toNonIndexed() : g));
    for (const g of geos) if (g.getAttribute('uv')) g.deleteAttribute('uv');
    const merged = mergeGeometries(geos, false);
    const m = new THREE.Mesh(merged, this.material);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  }
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export const addCraneDetails = (crane: THREE.Group, f: CraneFrame, steel: THREE.Material, dark: THREE.Material): void => {
  const S = new Batch(steel);
  const D = new Batch(dark);
  const Y = new Batch(new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.6, metalness: 0.2 }));
  const G = new Batch(new THREE.MeshStandardMaterial({ color: 0x8a8f94, roughness: 0.5, metalness: 0.6 }));

  // --- Gantry: equaliser beams and eight wheels per corner on the rail ---------
  for (const x of [f.landX, f.waterX]) {
    for (const z of [-f.legZ, f.legZ]) {
      D.box(1.4, 0.7, 6.4, x, 1.75, z);
      for (const dz of [-2.55, -1.55, -0.55, 0.55, 1.55, 2.55]) D.wheel(x, 0.45, z + dz, 0.45, 0.5);
      // Leg foot plate and a yellow/black buffer at each end.
      S.box(2.2, 0.5, 2.2, x, 2.35, z);
      for (const end of [-1, 1]) Y.box(0.8, 0.8, 0.5, x, 1.1, z + end * 3.45);
      // Cable reel housing on the landside.
      if (x === f.landX && z > 0) D.box(1.6, 3.2, 3.2, x - 1.9, 3.2, z - 4.5);
    }
  }

  // --- Portal frame: knee braces at each leg/portal joint ----------------------
  for (const x of [f.landX, f.waterX]) {
    for (const s of [-1, 1]) {
      S.tube(v(x, f.portalY - 7, s * f.legZ), v(x, f.portalY - 1, s * (f.legZ - 5)), 0.32);
      S.tube(v(x, 15, s * f.legZ), v(x, 9.6, s * (f.legZ - 4.5)), 0.28);
    }
  }
  for (const s of [-1, 1]) {
    // Diagonals in the side frames between the landside and waterside legs.
    S.tube(v(f.landX, 10, s * f.legZ), v(f.waterX, f.portalY - 2, s * f.legZ), 0.3);
    S.tube(v(f.landX + 1, f.portalY - 6, s * f.legZ), v(f.landX + 7, f.portalY - 1, s * f.legZ), 0.3);
    S.tube(v(f.waterX - 1, f.portalY - 6, s * f.legZ), v(f.waterX - 7, f.portalY - 1, s * f.legZ), 0.3);
  }

  // --- Boom: stiffeners, trolley rails, catwalks with handrails ----------------
  const len = f.boomTipX - f.boomBackX;
  for (const s of [-1, 1]) {
    const zOut = s * (f.girderZ + 0.5);
    for (let x = f.boomBackX + 1.5; x < f.boomTipX - 0.5; x += 3) {
      S.box(0.12, 2.1, 0.16, x, f.girderY, zOut + s * 0.06);
    }
    // Rails on the girder tops.
    G.box(len, 0.18, 0.22, (f.boomTipX + f.boomBackX) / 2, f.girderY + 1.19, s * f.girderZ);
    // Catwalk outboard of the girder, carried on brackets.
    const zw = s * (f.girderZ + 1.25);
    G.box(len, 0.06, 1.0, (f.boomTipX + f.boomBackX) / 2, f.girderY - 1.0, zw);
    const zr = s * (f.girderZ + 1.72);
    S.box(len, 0.07, 0.07, (f.boomTipX + f.boomBackX) / 2, f.girderY + 0.1, zr);
    S.box(len, 0.05, 0.05, (f.boomTipX + f.boomBackX) / 2, f.girderY - 0.45, zr);
    for (let x = f.boomBackX; x <= f.boomTipX + 0.01; x += 2.5) {
      S.box(0.06, 1.1, 0.06, x, f.girderY - 0.45, zr);
      if (Math.round((x - f.boomBackX) / 2.5) % 2 === 0) S.box(0.1, 0.1, 1.3, x, f.girderY - 1.05, s * (f.girderZ + 1.05));
    }
  }
  // Cross girders tying the two boom girders together (open between for the ropes).
  for (let x = f.boomBackX + 2; x < f.boomTipX - 1; x += 9) {
    if (Math.abs(x - f.landX) < 3 || Math.abs(x - f.waterX) < 3) continue;
    S.box(0.5, 0.4, f.girderZ * 2 - 1, x, f.girderY + 1.0, 0);
  }

  // --- Boom tip: head frame and the rope sheaves ----------------------------------
  S.box(1.6, 3.2, f.girderZ * 2 + 1.0, f.boomTipX - 0.6, f.girderY + 0.5, 0);
  for (const s of [-1, 1]) D.wheel(f.boomTipX - 0.4, f.girderY + 2.4, s * 1.0, 0.9, 0.35);
  // Boom hinge pins at the waterside legs (the boom luffs up here when idle).
  for (const s of [-1, 1]) D.wheel(f.waterX, f.girderY - 0.4, s * (f.girderZ + 0.7), 0.55, 0.5);

  // --- Stair tower on the landside +z leg, landings every 6 m --------------------
  const sx = f.landX - 1.7;
  const sz = f.legZ + 1.6;
  let flip = 1;
  for (let y = 3; y < f.portalY - 1; y += 3, flip = -flip) {
    const a = v(sx, y, sz - flip * 1.6);
    const b = v(sx, y + 3, sz + flip * 1.6);
    G.slab(a, b, 1.0, 0.18);
    S.tube(a.clone().add(v(-0.5, 1, 0)), b.clone().add(v(-0.5, 1, 0)), 0.04, 4);
    G.box(1.0, 0.1, 1.0, sx, y + 3, sz + flip * 2.1);
  }
  for (const dz of [-2.6, 2.6]) S.box(0.12, f.portalY - 2, 0.12, sx - 0.55, (f.portalY - 2) / 2 + 1, sz + dz);

  // --- Apex: warning light and a lightning rod ---------------------------------
  S.box(0.12, 3, 0.12, f.apex.x, f.apex.y + 1.5, f.apex.z);

  for (const b of [S, D, Y, G]) {
    const m = b.mesh();
    if (m) crane.add(m);
  }
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff2a1a, emissiveIntensity: 1.5 }));
  beacon.position.set(f.apex.x, f.apex.y + 0.6, f.apex.z);
  crane.add(beacon);
};
