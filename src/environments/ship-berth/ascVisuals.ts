import * as THREE from 'three/webgpu';
import { Batch } from '../shared/craneDetails';
import type { AscCrane, AscYard, TransferVehicle } from '../../gameplay/yard/AscYard';

/**
 * The automated stacking crane yard, drawn: block pavements with their
 * crane rails and transfer lanes (static), the container stacks (one
 * instanced mesh rebuilt when a stack changes), the ASCs themselves (rail
 * mounted portals with a trolley, ropes and spreader), the AGVs and road
 * trucks at the transfer points, and the remote-operator cameras.
 */

const COLORS = [0x1f5d8c, 0xb5332e, 0x2f7d4a, 0xd88b1f, 0x6b6f75, 0x7a2f8c, 0x2b8c8c, 0xc9c6bc, 0x8c4a2b];

export type AscCameraView = 'TROLLEY' | 'SPREADER' | 'GANTRY' | 'LANE';
export const ASC_VIEWS: readonly AscCameraView[] = ['TROLLEY', 'SPREADER', 'GANTRY', 'LANE'];
export const ASC_VIEW_LABELS: Record<AscCameraView, string> = {
  TROLLEY: 'Trolley · down',
  SPREADER: 'Spreader corner',
  GANTRY: 'Gantry leg',
  LANE: 'Transfer lane',
};

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A grey corrugated-steel texture: instance colours tint it per box. */
const corrugation = (() => {
  let tex: THREE.CanvasTexture | null = null;
  return () => {
    if (tex) return tex;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#d8d8d8';
    g.fillRect(0, 0, 256, 64);
    for (let x = 0; x < 256; x += 8) {
      g.fillStyle = '#ffffff';
      g.fillRect(x, 0, 3, 64);
      g.fillStyle = '#9c9c9c';
      g.fillRect(x + 5, 0, 2, 64);
    }
    g.fillStyle = '#6e6e6e';
    g.fillRect(0, 0, 256, 3);
    g.fillRect(0, 61, 256, 3);
    g.fillRect(0, 0, 4, 64);
    g.fillRect(252, 0, 4, 64);
    tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  };
})();

export class AscYardView {
  /** Never moves: merge into the scene's static batch. */
  readonly statics = new THREE.Group();
  /** Cranes, stacks and vehicles. */
  readonly dynamic = new THREE.Group();
  readonly camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 900);
  private readonly stacks: THREE.InstancedMesh;
  private readonly moving: THREE.InstancedMesh;
  private readonly cranes = new Map<string, { root: THREE.Group; trolley: THREE.Group; spreader: THREE.Group; beacon: THREE.Mesh }>();
  /** Every crane's hoist ropes in one draw. */
  private readonly ropes: THREE.InstancedMesh;
  private readonly vehicles = new Map<string, THREE.Group>();
  private readonly vehicleParts: { agv: THREE.Mesh[]; truck: THREE.Mesh[] };
  private version = -1;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private readonly p = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly beaconMat = new THREE.MeshStandardMaterial({ color: 0x664400, emissive: 0xffa000, emissiveIntensity: 0 });
  private time = 0;

  constructor(private readonly yard: AscYard) {
    const c = yard.config;
    this.buildGround();
    const boxGeo = new THREE.BoxGeometry(c.containerLength, c.containerHeight, c.containerWidth);
    const boxMat = new THREE.MeshStandardMaterial({ map: corrugation(), roughness: 0.65, metalness: 0.3 });
    const cap = c.blocks.length * c.bays * c.rows * (c.maxTiers + 1);
    this.stacks = new THREE.InstancedMesh(boxGeo, boxMat, cap);
    this.stacks.castShadow = true;
    this.stacks.receiveShadow = true;
    this.stacks.count = 0;
    this.moving = new THREE.InstancedMesh(boxGeo, boxMat, 64);
    this.moving.castShadow = true;
    this.moving.count = 0;
    this.stacks.frustumCulled = false;
    this.moving.frustumCulled = false;
    this.dynamic.add(this.stacks, this.moving);
    const parts = this.buildCraneParts();
    for (const cr of yard.cranes) this.addCrane(cr, parts);
    this.ropes = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 4).translate(0, -0.5, 0), parts.ropeMat, yard.cranes.length * 4);
    this.ropes.frustumCulled = false;
    this.dynamic.add(this.ropes);
    this.vehicleParts = this.buildVehicleParts();
    this.camera.rotation.order = 'YXZ';
  }

  // --- Static ground ----------------------------------------------------------

  private buildGround(): void {
    const y = this.yard;
    const c = y.config;
    const xWater = c.waterTpX + 9;
    const xLand = y.tpX('LAND') - 9;
    const len = xWater - xLand;
    const midX = (xWater + xLand) / 2;
    const pave = new THREE.MeshStandardMaterial({ color: 0x6f716e, roughness: 0.95 });
    const rail = new THREE.MeshStandardMaterial({ color: 0x8d9094, roughness: 0.4, metalness: 0.8 });
    const beam = new THREE.MeshStandardMaterial({ color: 0x9a9890, roughness: 0.9 });
    const paint = new THREE.MeshStandardMaterial({ color: 0xe8e4d0, roughness: 0.8 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.7 });
    const fence = new THREE.MeshStandardMaterial({ color: 0x9aa3a8, roughness: 0.6, metalness: 0.5 });
    const add = (w: number, h: number, d: number, x: number, yy: number, z: number, m: THREE.Material, shadow = false) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, yy, z);
      mesh.receiveShadow = true;
      mesh.castShadow = shadow;
      this.statics.add(mesh);
    };
    for (const b of y.blocks) {
      const z0 = b.centreZ;
      add(len, 0.06, c.railGauge + 3, midX, 0.03, z0, pave);
      for (const side of [-1, 1]) {
        const rz = z0 + side * (c.railGauge / 2);
        add(len, 0.35, 1.2, midX, 0.17, rz, beam);
        add(len, 0.18, 0.12, midX, 0.42, rz, rail);
        // Safety fence along the outside of the block (automated area).
        add(len, 2.2, 0.06, midX, 1.1, z0 + side * (c.railGauge / 2 + 1.3), fence);
        // Rail end stops.
        add(0.8, 1.2, 1.4, xWater + 0.4, 0.6, rz, yellow, true);
        add(0.8, 1.2, 1.4, xLand - 0.4, 0.6, rz, yellow, true);
      }
      // Ground slot markings between bays and rows.
      for (let bay = 0; bay <= c.bays; bay++) add(0.15, 0.02, c.rows * c.rowPitch, c.stackWaterX - bay * c.bayPitch, 0.07, z0, paint);
      // Transfer lanes at both ends.
      for (const side of ['WATER', 'LAND'] as const) {
        const x = y.tpX(side);
        for (const lane of c.laneRows) {
          const z = y.rowZ(b.index, lane);
          for (const dz of [-1.6, 1.6]) add(16, 0.02, 0.18, x, 0.07, z + dz, side === 'LAND' ? yellow : paint);
        }
        // Lane gantry marker posts (truck stop line on the landside).
        if (side === 'LAND') add(0.3, 0.02, c.rows * c.rowPitch, x + 7.8, 0.07, z0, yellow);
      }
    }
  }

  // --- Cranes -------------------------------------------------------------------

  private buildCraneParts() {
    const c = this.yard.config;
    const H = c.suspensionHeight;
    const half = c.railGauge / 2;
    const white = new THREE.MeshStandardMaterial({ color: 0xe9ebec, roughness: 0.55, metalness: 0.3 });
    const blue = new THREE.MeshStandardMaterial({ color: 0x1f5d9c, roughness: 0.55, metalness: 0.3 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x33383d, roughness: 0.6, metalness: 0.5 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.55, metalness: 0.3 });
    const W = new Batch(white);
    const B = new Batch(blue);
    const D = new Batch(dark);
    const girderY = H + 1.6;
    // Legs (a portal at each rail), sill beams and bogies.
    for (const side of [-1, 1]) {
      const z = side * half;
      for (const x of [-3.6, 3.6]) {
        W.tube(v(x * 0.85, 1.6, z), v(x * 0.55, girderY - 1, z), 0.55, 8);
        D.box(2.4, 0.9, 1.0, x, 0.85, z);
        for (const dx of [-0.6, 0.6]) D.wheel(x + dx, 0.42, z, 0.38, 0.4);
      }
      B.box(8.6, 1.1, 1.2, 0, 1.6, z);
      W.box(5.2, 1.6, 1.6, 0, girderY - 0.4, z);
      W.tube(v(-2.8, 4.5, z), v(2.8, 4.5, z), 0.18);
      W.tube(v(-3.2, 4.5, z), v(-0.4, girderY - 1.2, z), 0.15);
      W.tube(v(3.2, 4.5, z), v(0.4, girderY - 1.2, z), 0.15);
      // Cable reel and stair on the outside.
      D.wheel(-3.9, 4.0, z + side * 1.3, 1.5, 0.7);
    }
    // Two box girders across the block, trolley rails on top.
    for (const x of [-2.1, 2.1]) {
      W.box(1.2, 2.2, c.railGauge + 2, x, girderY, 0);
      D.box(0.2, 0.2, c.railGauge, x, girderY + 1.2, 0);
    }
    B.box(5.4, 0.35, c.railGauge + 2.2, 0, girderY + 1.25, 0);
    // E-house over one leg.
    W.box(4.4, 3, 6, 0, girderY + 2.6, half - 1.5);
    B.box(4.45, 0.5, 6.05, 0, girderY + 3.9, half - 1.5);
    D.box(0.6, 0.6, 0.6, 0, girderY + 4.4, half + 0.8);
    // Trolley (local to its own group).
    const T = new Batch(dark);
    const TW = new Batch(white);
    TW.box(5.6, 1.5, 4.2, 0, girderY + 2.1, 0);
    T.box(5.8, 0.4, 4.4, 0, girderY + 1.45, 0);
    for (const x of [-2.1, 2.1]) for (const z of [-1.6, 1.6]) T.wheel(x, girderY + 1.45, z, 0.3, 0.3);
    for (const x of [-1.5, 1.5]) for (const z of [-0.6, 0.6]) T.wheel(x, H + 0.3, z, 0.45, 0.25);
    T.box(1.2, 0.3, 1.2, 0, H - 0.25, 0);
    // Spreader (local: underside at y=0, long along x).
    const S = new Batch(yellow);
    const SD = new Batch(dark);
    S.box(c.containerLength - 0.2, 0.32, 0.5, 0, 0.2, 0);
    S.box(0.5, 0.32, c.containerWidth, (c.containerLength - 0.5) / 2, 0.2, 0);
    S.box(0.5, 0.32, c.containerWidth, -(c.containerLength - 0.5) / 2, 0.2, 0);
    S.box(3.2, 0.7, 1.9, 0, 0.6, 0);
    for (const x of [-1, 1]) for (const z of [-1, 1]) SD.box(0.35, 0.12, 0.35, x * (c.containerLength / 2 - 0.25), 0.0, z * (c.containerWidth / 2 - 0.2));
    // Flippers (guide arms) at the corners.
    for (const x of [-1, 1]) for (const z of [-1, 1]) SD.box(0.1, 0.7, 0.5, x * (c.containerLength / 2 + 0.05), -0.2, z * (c.containerWidth / 2 - 0.25));
    SD.box(1.3, 0.5, 1.1, 0, 1.15, 0);
    return {
      gantry: [W, B, D].map((b) => b.mesh()!).filter(Boolean),
      trolley: [T, TW].map((b) => b.mesh()!).filter(Boolean),
      spreader: [S, SD].map((b) => b.mesh()!).filter(Boolean),
      ropeMat: new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.5, metalness: 0.7 }),
    };
  }

  private addCrane(cr: AscCrane, parts: ReturnType<AscYardView['buildCraneParts']>): void {
    const root = new THREE.Group();
    root.position.z = this.yard.blocks[cr.block].centreZ;
    for (const m of parts.gantry) root.add(m.clone());
    const trolley = new THREE.Group();
    for (const m of parts.trolley) trolley.add(m.clone());
    root.add(trolley);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 6), this.beaconMat);
    beacon.position.set(0, this.yard.config.suspensionHeight + 6.4, this.yard.config.railGauge / 2 - 1.5);
    root.add(beacon);
    const spreader = new THREE.Group();
    for (const m of parts.spreader) spreader.add(m.clone());
    this.dynamic.add(root, spreader);
    this.cranes.set(cr.id, { root, trolley, spreader, beacon });
  }

  // --- Vehicles -----------------------------------------------------------------

  private buildVehicleParts() {
    const c = this.yard.config;
    const deck = c.chassisDeck;
    const agvBody = new Batch(new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.6, metalness: 0.2 }));
    const agvDark = new Batch(new THREE.MeshStandardMaterial({ color: 0x2b2e31, roughness: 0.7, metalness: 0.3 }));
    agvBody.box(14.8, deck - 0.6, 3.0, 0, 0.3 + (deck - 0.6) / 2, 0);
    agvDark.box(12.6, 0.12, 2.6, 0, deck - 0.06, 0);
    for (const x of [-5.6, -2, 2, 5.6]) for (const z of [-1.2, 1.2]) agvDark.wheel(x, 0.42, z, 0.42, 0.45);
    for (const x of [-7.45, 7.45]) agvDark.box(0.1, 0.4, 2.4, x, 0.9, 0);
    const cab = new Batch(new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.5, metalness: 0.3 }));
    const chassis = new Batch(new THREE.MeshStandardMaterial({ color: 0x2b2e31, roughness: 0.7, metalness: 0.4 }));
    // Road truck: tractor at -x (it reverses into the lane), chassis under the box.
    chassis.box(12.4, 0.3, 2.4, 0.4, deck - 0.15, 0);
    for (const x of [4.2, 5.4]) for (const z of [-1, 1]) chassis.wheel(x, 0.5, z, 0.5, 0.5);
    for (const z of [-1, 1]) chassis.wheel(-7.4, 0.5, z, 0.5, 0.5);
    for (const z of [-1, 1]) chassis.wheel(-10.6, 0.5, z, 0.5, 0.5);
    chassis.box(5.6, 0.4, 1.0, -8.6, 0.9, 0);
    cab.box(2.4, 2.8, 2.5, -10.4, 2.3, 0);
    cab.box(1.4, 1.2, 2.5, -9.4, 1.4, 0);
    return {
      agv: [agvBody, agvDark].map((b) => b.mesh()!).filter(Boolean),
      truck: [cab, chassis].map((b) => b.mesh()!).filter(Boolean),
    };
  }

  private vehicleFigure(veh: TransferVehicle): THREE.Group {
    let g = this.vehicles.get(veh.id);
    if (g) return g;
    g = new THREE.Group();
    for (const m of veh.side === 'WATER' ? this.vehicleParts.agv : this.vehicleParts.truck) g.add(m.clone());
    this.vehicles.set(veh.id, g);
    this.dynamic.add(g);
    return g;
  }

  // --- Per frame ----------------------------------------------------------------

  update(dt: number): void {
    const y = this.yard;
    const c = y.config;
    this.time += dt;
    if (y.version !== this.version) {
      this.version = y.version;
      this.syncStacks();
    }
    let n = 0;
    const put = (x: number, yy: number, z: number, color: number) => {
      if (n >= this.moving.instanceMatrix.count) return;
      this.p.set(x, yy, z);
      this.moving.setMatrixAt(n, this.m4.compose(this.p, this.q.identity(), this.s));
      this.moving.setColorAt(n, this.col.setHex(COLORS[color % COLORS.length]));
      n++;
    };
    const blink = Math.sin(this.time * 6) > 0;
    let rope = 0;
    for (const cr of y.cranes) {
      const f = this.cranes.get(cr.id)!;
      const z0 = y.blocks[cr.block].centreZ;
      f.root.position.x = cr.gantry.pos;
      f.trolley.position.z = cr.trolley.pos - z0;
      const sp = y.spreaderPose(cr);
      f.spreader.position.set(sp.x, sp.y, sp.z);
      f.spreader.rotation.set(-cr.swing.z * 0.5, 0, cr.swing.x * 0.5);
      // Ropes from the trolley sheaves to the headblock.
      for (const dx of [-1.5, 1.5])
        for (const dz of [-0.6, 0.6]) {
          const top = this.p.set(cr.gantry.pos + dx, c.suspensionHeight + 0.3, cr.trolley.pos + dz);
          const bx = sp.x + dx * 0.4;
          const by = sp.y + 1.4;
          const bz = sp.z + dz;
          const d = TMP.set(bx - top.x, by - top.y, bz - top.z);
          ROPE_SCALE.set(1, d.length(), 1);
          ROPE_Q.setFromUnitVectors(DOWN, d.normalize());
          this.ropes.setMatrixAt(rope++, this.m4.compose(top, ROPE_Q, ROPE_SCALE));
        }
      if (cr.carrying) put(sp.x, sp.y - c.containerHeight / 2, sp.z, cr.carrying.color);
    }
    this.ropes.instanceMatrix.needsUpdate = true;
    this.beaconMat.emissiveIntensity = blink ? 2.5 : 0.1;
    // Vehicles.
    const seen = new Set<string>();
    for (const veh of y.vehicles) {
      seen.add(veh.id);
      const g = this.vehicleFigure(veh);
      const x = y.vehicleX(veh);
      const z = y.rowZ(veh.block, c.laneRows[veh.lane]);
      g.position.set(x, 0, z);
      if (veh.box) put(x, c.chassisDeck + c.containerHeight / 2, z, veh.box.color);
    }
    for (const [id, g] of this.vehicles)
      if (!seen.has(id)) {
        this.dynamic.remove(g);
        this.vehicles.delete(id);
      }
    this.moving.count = n;
    this.moving.instanceMatrix.needsUpdate = true;
    if (this.moving.instanceColor) this.moving.instanceColor.needsUpdate = true;
  }

  private syncStacks(): void {
    const y = this.yard;
    const c = y.config;
    let n = 0;
    for (const b of y.blocks)
      for (let bay = 0; bay < c.bays; bay++)
        for (let row = 0; row < c.rows; row++) {
          const s = b.stacks[bay][row];
          for (let t = 0; t < s.length; t++) {
            this.p.set(y.bayX(bay), (t + 0.5) * c.containerHeight + 0.02 * t, y.rowZ(b.index, row));
            this.stacks.setMatrixAt(n, this.m4.compose(this.p, this.q.identity(), this.s));
            this.stacks.setColorAt(n, this.col.setHex(COLORS[s[t].color % COLORS.length]));
            n++;
          }
        }
    this.stacks.count = n;
    this.stacks.instanceMatrix.needsUpdate = true;
    if (this.stacks.instanceColor) this.stacks.instanceColor.needsUpdate = true;
  }

  // --- Remote-operator cameras ---------------------------------------------------

  /** Place the shared camera for a crane's view. */
  aimCamera(cr: AscCrane, view: AscCameraView): THREE.PerspectiveCamera {
    const y = this.yard;
    const c = y.config;
    const cam = this.camera;
    const sp = y.spreaderPose(cr);
    const z0 = y.blocks[cr.block].centreZ;
    cam.up.set(0, 1, 0);
    switch (view) {
      case 'TROLLEY':
        // Under the trolley frame, straight down the ropes; image "up" toward the water.
        cam.fov = 72;
        cam.position.set(cr.gantry.pos + 0.2, c.suspensionHeight - 0.6, cr.trolley.pos + 1.3);
        cam.rotation.set(-Math.PI / 2, -Math.PI / 2, 0);
        break;
      case 'SPREADER': {
        // On the spreader's waterside corner, looking down past the twistlock and guide arm.
        // Outboard of the corner casting, so it sees down past the box's side to the landing below.
        // Image "up" toward the water end, like the trolley camera.
        cam.fov = 76;
        cam.up.set(1, 0, 0);
        cam.position.set(sp.x + c.containerLength / 2 + 0.6, sp.y + 0.5, sp.z + c.containerWidth / 2 + 0.6);
        cam.lookAt(sp.x + c.containerLength / 2 - 0.4, sp.y - 9, sp.z + c.containerWidth / 2 - 0.4);
        break;
      }
      case 'GANTRY': {
        // High on the gantry's landside leg, watching the trolley work across the block.
        cam.fov = 62;
        const legZ = z0 + (cr.trolley.pos > z0 ? -1 : 1) * (c.railGauge / 2 - 0.6);
        cam.position.set(cr.gantry.pos + (cr.side === 'WATER' ? -4.4 : 4.4), 15, legZ);
        cam.lookAt(sp.x, Math.max(0, sp.y - 3), sp.z);
        break;
      }
      case 'LANE': {
        // Fixed camera on the block-end portal over the transfer lanes.
        cam.fov = 60;
        const x = y.tpX(cr.side);
        const out = cr.side === 'WATER' ? 1 : -1;
        // Follows the lane the crane is working, or watches the middle lane.
        const job = cr.job;
        const lane = job?.from.kind === 'TP' ? job.from.lane : job?.to.kind === 'TP' ? job.to.lane : 1;
        const lz = y.rowZ(cr.block, c.laneRows[lane]);
        cam.position.set(x + out * 13, 14, z0 + c.railGauge / 2 - 1.2);
        cam.lookAt(x, 3, lz);
        break;
      }
    }
    cam.updateProjectionMatrix();
    return cam;
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }
}

const DOWN = new THREE.Vector3(0, -1, 0);
const TMP = new THREE.Vector3();
const ROPE_SCALE = new THREE.Vector3();
const ROPE_Q = new THREE.Quaternion();
