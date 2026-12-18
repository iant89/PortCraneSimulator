import * as THREE from 'three/webgpu';
import { Batch } from '../shared/craneDetails';
import { buildHull } from './hullGeometry';

/**
 * Scenery further along the quay so the berth reads as part of a working
 * terminal: neighbouring berths with their own quay cranes and ships, and
 * the container yard running on behind them. None of it is in the cargo
 * world; it is drawn only, with merged and instanced geometry.
 */

const CONTAINER_COLORS = [0x1f5d8c, 0xb5332e, 0x2f7d4a, 0xd88b1f, 0x6b6f75, 0x7a2f8c, 0x2b8c8c, 0xc9c6bc, 0x8c4a2b];

/** Deterministic pseudo-random in [0, 1). */
const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/**
 * A simplified quay crane (same proportions as the player's) at gantry
 * position z. Idle cranes park with the boom luffed up.
 */
export const buildNeighbourCrane = (z: number, boomUp: boolean, paint = 0xd9dde0, accent = 0xc23b2a, working = false, phase = 0): THREE.Group => {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: paint, roughness: 0.6, metalness: 0.3 });
  const S = new Batch(steel);
  const R = new Batch(new THREE.MeshStandardMaterial({ color: accent, roughness: 0.6, metalness: 0.3 }));
  const D = new Batch(new THREE.MeshStandardMaterial({ color: 0x3a3f44, roughness: 0.6, metalness: 0.4 }));
  const landX = -15;
  const waterX = 15;
  const legZ = 9;
  const portalY = 40;
  const girderY = 47.6;
  const apex = v(-13, 72, 0);
  for (const x of [landX, waterX]) {
    for (const lz of [-legZ, legZ]) {
      S.box(1.6, portalY, 1.6, x, portalY / 2, lz);
      D.box(1.2, 1.2, 6.4, x, 0.9, lz);
    }
    S.box(1.8, 2.4, legZ * 2 + 1.6, x, portalY, 0);
    S.box(1.2, 1.2, legZ * 2, x, 9, 0);
  }
  for (const lz of [-legZ, legZ]) {
    S.box(waterX - landX, 1.4, 1.2, 0, portalY - 0.5, lz);
    S.tube(v(landX, 10, lz), v(waterX, portalY - 2, lz), 0.3);
    S.tube(apex, v(landX, portalY + 1, lz), 0.7);
    S.tube(apex, v(waterX, portalY + 1, lz), 0.6);
  }
  // Back reach (fixed) and the luffing front boom hinged at the waterside legs.
  for (const gz of [-2.4, 2.4]) {
    S.box(waterX + 27, 2.2, 1.0, (waterX - 27) / 2, girderY, gz);
    S.tube(v(landX, portalY + 1, Math.sign(gz) * legZ), v(landX, girderY, gz), 0.45);
    S.tube(v(waterX, portalY + 1, Math.sign(gz) * legZ), v(waterX, girderY, gz), 0.45);
    S.tube(apex, v(-26, girderY + 1, gz), 0.3);
  }
  const reach = 43;
  const angle = boomUp ? 1.32 : 0;
  const tip = v(waterX + reach * Math.cos(angle), girderY + reach * Math.sin(angle), 0);
  for (const gz of [-2.4, 2.4]) {
    S.tube(v(waterX, girderY, gz), v(tip.x, tip.y, gz), 0.75, 4);
    R.tube(apex, v(boomUp ? tip.x : tip.x - 2, tip.y + 1, gz), 0.25);
  }
  if (!boomUp && !working) {
    // Trolley parked over the ship and its hanging spreader.
    D.box(6.5, 1.6, 6.4, 30, girderY + 1.9, 0);
    D.box(2.3, 1.0, 12.2, 30, 22, 0);
    for (const dx of [-1, 1]) D.tube(v(30 + dx, girderY, 0), v(30 + dx, 22.5, 0), 0.05, 4);
  }
  S.box(10, 4.5, 8, -22, girderY + 3.3, 0);
  R.box(10.05, 0.6, 8.05, -22, girderY + 4.5, 0);
  for (const b of [S, R, D]) {
    const m = b.mesh();
    if (m) g.add(m);
  }
  if (!boomUp && working) addWorkingTrolley(g, phase);
  g.position.z = z;
  return g;
};

/** Seconds a working crane takes for one ship-to-quay cycle. */
const CYCLE = 64;

/**
 * Trolley, hoist ropes, spreader and a box that cycles between the ship deck
 * and the quay. Installs g.userData.animate(timeSeconds); purely visual.
 */
const addWorkingTrolley = (g: THREE.Group, phase: number): void => {
  const girderY = 47.6;
  const dark = new THREE.MeshStandardMaterial({ color: 0x3a3f44, roughness: 0.6, metalness: 0.4 });
  const trolley = new THREE.Group();
  trolley.add(new THREE.Mesh(new THREE.BoxGeometry(6.5, 1.6, 6.4), dark));
  trolley.position.y = girderY + 1.9;
  const spreader = new THREE.Group();
  spreader.add(new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.0, 12.2), dark));
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(2.438, 2.591, 12.192),
    new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3 }),
  );
  box.position.y = -1.8;
  box.castShadow = true;
  spreader.add(box);
  const ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 4);
  const ropes = [-1, 1].map((dx) => {
    const r = new THREE.Mesh(ropeGeo, dark);
    r.userData.dynamic = true;
    g.add(r);
    return { r, dx };
  });
  g.add(trolley, spreader);
  const palette = CONTAINER_COLORS.map((c) => new THREE.Color(c));
  const ease = (t: number) => t * t * (3 - 2 * t);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * ease(Math.min(1, Math.max(0, t)));
  const SHIP_X = 33, QUAY_X = 6, TOP_Y = 26, SHIP_Y = 15, QUAY_Y = 3.3;
  // Phases of one cycle (fractions): lower, hoist, traverse, lower, release/raise, return.
  const keys = [0, 0.1, 0.22, 0.5, 0.62, 0.74, 1];
  let lastCycle = -1;
  g.userData.animate = (time: number) => {
    const u = (((time + phase * CYCLE) % CYCLE) + CYCLE) % CYCLE / CYCLE;
    const cycle = Math.floor((time + phase * CYCLE) / CYCLE);
    if (cycle !== lastCycle) {
      lastCycle = cycle;
      (box.material as THREE.MeshStandardMaterial).color.copy(palette[Math.abs(Math.floor(hash(cycle + phase * 97) * 1000)) % palette.length]);
    }
    const seg = (i: number) => (u - keys[i]) / (keys[i + 1] - keys[i]);
    let x = SHIP_X, y = TOP_Y, loaded = true;
    if (u < keys[1]) { y = lerp(TOP_Y, SHIP_Y, seg(0)); loaded = false; }
    else if (u < keys[2]) { y = lerp(SHIP_Y, TOP_Y, seg(1)); }
    else if (u < keys[3]) { x = lerp(SHIP_X, QUAY_X, seg(2)); }
    else if (u < keys[4]) { x = QUAY_X; y = lerp(TOP_Y, QUAY_Y, seg(3)); }
    else if (u < keys[5]) { x = QUAY_X; y = lerp(QUAY_Y, TOP_Y, seg(4)); loaded = false; }
    else { x = lerp(QUAY_X, SHIP_X, seg(5)); loaded = false; }
    // Loaded phase on the way down to the ship: the box rides only after pickup.
    if (u < keys[1]) loaded = u > keys[1] - 0.005;
    box.visible = loaded;
    trolley.position.x = x;
    spreader.position.set(x, y, 0);
    for (const { r, dx } of ropes) {
      const top = girderY;
      r.scale.y = Math.max(0.1, top - y);
      r.position.set(x + dx, (top + y) / 2, 0);
    }
  };
};

/** A container ship alongside a neighbouring berth: hull, deck stacks and accommodation. */
export const buildNeighbourShip = (o: { portX: number; beam: number; bowZ: number; length: number; waterY: number; hull: number; seed: number }): THREE.Group => {
  const g = new THREE.Group();
  const deckY = 2.6;
  const sternZ = o.bowZ + o.length;
  const bowStart = o.bowZ + 0.2 * o.length;
  const sternStart = sternZ - 0.18 * o.length;
  const hull = buildHull({
    portX: o.portX,
    beam: o.beam,
    keelY: -13,
    deckY,
    forecastleY: 7.5,
    poopY: 3.4,
    waterY: o.waterY,
    bowZ: o.bowZ,
    sternZ,
    bowStartZ: bowStart,
    sternStartZ: sternStart,
  });
  const topsides = new THREE.MeshStandardMaterial({ color: o.hull, roughness: 0.55, metalness: 0.25, side: THREE.DoubleSide });
  const bottom = new THREE.MeshStandardMaterial({ color: 0x7a2620, roughness: 0.7, side: THREE.DoubleSide });
  const deckMat = new THREE.MeshStandardMaterial({ color: 0x5f6a63, roughness: 0.85, side: THREE.DoubleSide });
  for (const [geo, m] of [
    [hull.bottom, bottom],
    [hull.topsides, topsides],
    [hull.decks, deckMat],
  ] as const) {
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }
  const cx = o.portX + o.beam / 2;
  // Main deck plating over the holds (hatch covers closed on a ship we don't work).
  const cover = new THREE.Mesh(new THREE.BoxGeometry(o.beam - 0.4, 0.6, sternStart - bowStart + 4), new THREE.MeshStandardMaterial({ color: 0x34503f, roughness: 0.7 }));
  cover.position.set(cx, deckY + 0.3, (bowStart + sternStart) / 2 - 2);
  g.add(cover);
  // Deck stacks: 40 ft bays of uneven height.
  const bays = Math.floor((sternStart - bowStart - 16) / 13.4);
  const rows = Math.floor((o.beam - 3) / 2.54);
  const box = new THREE.BoxGeometry(2.438, 2.591, 12.192);
  const stacks = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3 }), bays * rows * 7);
  stacks.castShadow = true;
  stacks.receiveShadow = true;
  const m4 = new THREE.Matrix4();
  const c = new THREE.Color();
  let i = 0;
  for (let b = 0; b < bays; b++) {
    const z = bowStart + 2 + b * 13.4 + 6.7;
    for (let r = 0; r < rows; r++) {
      const x = cx + (r - (rows - 1) / 2) * 2.54;
      const edge = Math.min(r, rows - 1 - r);
      const tiers = Math.max(1, Math.min(7, Math.floor(2 + hash(o.seed + b * 31 + r) * 4 + Math.min(edge, 2))));
      for (let t = 0; t < tiers; t++) {
        m4.makeTranslation(x, deckY + 0.6 + 1.3 + t * 2.6, z);
        stacks.setMatrixAt(i, m4);
        stacks.setColorAt(i, c.setHex(CONTAINER_COLORS[Math.floor(hash(o.seed + i * 7.3) * CONTAINER_COLORS.length)]));
        i++;
      }
    }
  }
  stacks.count = i;
  g.add(stacks);
  // Accommodation, bridge and funnel aft.
  const white = new THREE.MeshStandardMaterial({ color: 0xeeeeea, roughness: 0.6 });
  const house = new THREE.Mesh(new THREE.BoxGeometry(o.beam - 6, 20, 12), white);
  house.position.set(cx, deckY + 10, sternStart + 6);
  house.castShadow = true;
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(o.beam + 1.5, 3, 6), white);
  bridge.position.set(cx, deckY + 21, sternStart + 4);
  const funnel = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.9, 9, 16).scale(1, 1, 1.4), white);
  funnel.position.set(cx, deckY + 23, sternStart + 16);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.6, 1.8, 16).scale(1, 1, 1.4), new THREE.MeshStandardMaterial({ color: 0x1f5d8c }));
  band.position.set(cx, deckY + 26, sternStart + 16);
  g.add(house, bridge, funnel, band);
  return g;
};

/**
 * Container yard blocks behind the quay road, between zFrom and zTo,
 * skipping the part the berth already draws. Stacks vary in height and
 * some slots are empty so the blocks don't read as solid walls.
 */
export const buildYard = (zFrom: number, zTo: number, skip: [number, number]): THREE.Object3D => {
  const group = new THREE.Group();
  const geo = new THREE.BoxGeometry(2.438, 2.591, 12.192);
  const positions: Array<[number, number, number, number]> = [];
  for (let blockZ = zFrom; blockZ <= zTo; blockZ += 30) {
    if (blockZ > skip[0] && blockZ < skip[1]) continue;
    for (const [x0, rows] of [
      [-48, 10],
      [-86, 8],
      [-118, 8],
    ] as const) {
      for (let row = 0; row < rows; row++) {
        const n = hash(blockZ * 0.37 + row * 13.1 + x0);
        if (n < 0.08) continue;
        const tiers = 1 + Math.floor(n * 4.2);
        for (let tier = 0; tier < tiers; tier++) positions.push([x0 - row * 2.8, 1.3 + tier * 2.6, blockZ, Math.floor(hash(blockZ + row * 3 + tier * 17 + x0) * CONTAINER_COLORS.length)]);
      }
    }
  }
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3 }), positions.length);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const m4 = new THREE.Matrix4();
  const c = new THREE.Color();
  positions.forEach(([x, y, z, k], i) => {
    mesh.setMatrixAt(i, m4.makeTranslation(x, y, z));
    mesh.setColorAt(i, c.setHex(CONTAINER_COLORS[k]));
  });
  group.add(mesh);

  // Rubber-tyred gantries straddling some of the blocks.
  const rtg = new Batch(new THREE.MeshStandardMaterial({ color: 0xe0b020, roughness: 0.6, metalness: 0.3 }));
  for (let blockZ = zFrom + 15; blockZ <= zTo; blockZ += 120) {
    if (blockZ > skip[0] - 30 && blockZ < skip[1] + 30) continue;
    for (const [xa, xb] of [
      [-46, -76],
      [-84, -108],
    ] as const) {
      const z = blockZ + (hash(blockZ + xa) - 0.5) * 20;
      for (const x of [xa, xb]) {
        for (const dz of [-3.5, 3.5]) rtg.box(0.8, 18, 0.8, x, 9, z + dz);
        rtg.box(0.9, 0.9, 8, x, 1, z);
      }
      for (const dz of [-3.5, 3.5]) rtg.box(xa - xb + 0.8, 1.4, 0.9, (xa + xb) / 2, 18.4, z + dz);
      rtg.box(4, 1.6, 7.9, (xa + xb) / 2 + 4, 19.2, z);
    }
  }
  const r = rtg.mesh();
  if (r) group.add(r);

  // Warehouses and a gatehouse row along the back of the terminal.
  const shedMat = new THREE.MeshStandardMaterial({ color: 0xc9c6bc, roughness: 0.85, metalness: 0.1 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x5b6670, roughness: 0.7, metalness: 0.3 });
  for (let z = zFrom + 60; z <= zTo; z += 210) {
    if (z > skip[0] - 60 && z < skip[1] + 60) continue;
    const len = 70 + hash(z) * 50;
    const shed = new THREE.Mesh(new THREE.BoxGeometry(34, 13, len), shedMat);
    shed.position.set(-165, 6.5, z);
    shed.castShadow = true;
    shed.receiveShadow = true;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(35, 0.6, len + 1), roofMat);
    roof.position.set(-165, 13.2, z);
    group.add(shed, roof);
  }
  return group;
};
