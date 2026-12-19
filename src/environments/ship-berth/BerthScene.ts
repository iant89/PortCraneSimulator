import * as THREE from 'three/webgpu';
import type { CraneRenderState } from '../../gameplay/simulation/CraneSimulation';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { CraneInput } from '../../gameplay/input/CraneInput';
import type { ContainerInstance, ContainerKind } from '../../gameplay/cargo/ContainerTypes';
import { QUAY_EDGE_X, QUAY_TOP_Y, type ShipOperations } from '../../gameplay/cargo/ShipOperations';
import { DECK_BASE_Y, MAIN_DECK_Y, type SlotRef } from '../../gameplay/cargo/Vessel';
import { buildHull, railingTexture, ribbon } from './hullGeometry';
import type { StaticBox } from '../../gameplay/simulation/CargoWorld';
import { box, containerTexture, CraneScene, mat } from '../shared/CraneScene';
import type { CabControlsState } from '../shared/OperatorCab';
import { buildContainerGroup, containerParts, lineColor } from './containerVisuals';
import { CrewFigure, LashingGear } from './crewVisuals';
import { TruckFigure } from './truckVisuals';
import { buildNeighbourCrane, buildNeighbourShip, buildYard } from './portScenery';
import type { WorldContainer } from '../../gameplay/simulation/CargoWorld';
import type { EnvironmentSystem } from '../../gameplay/environment/EnvironmentSystem';
import type { Fixture } from '../../gameplay/environment/LightingModel';
import { setTruckLights } from './truckVisuals';

const WATER_Y = -3.2;
/** Quay length drawn (m): far beyond the clear-air fog distance. */
const QUAY_LENGTH = 4000;
/** How far along the quay the neighbouring berths, yard and masts carry on (m). */
const SCENERY_REACH = 1000;
const HULL_TOP = DECK_BASE_Y;
const WHITE = new THREE.Color(1, 1, 1);

/** Ship-to-shore berth: quay apron, water and a container ship full of cargo. */
export class BerthScene extends CraneScene {
  private readonly instanced = new Map<string, THREE.InstancedMesh>();
  private worldVersion = -1;
  private attachedShown: string | null = null;
  /** Hinged hatch panels per bay: [fore, aft]. */
  private readonly hatchPanels: Array<[THREE.Group, THREE.Group]> = [];
  private readonly crewFigures = new Map<string, CrewFigure>();
  private readonly truckFigures = new Map<string, TruckFigure>();
  /** The camera follows what is being lifted, or the spreader itself, never the next job's box. */
  override focusPoint(state: CraneRenderState): THREE.Vector3 {
    const p = state.attachedContainerId ? state.containerPosition : state.spreaderPosition;
    return this.focusAt.set(p.x, p.y + (state.attachedContainerId ? 6 : 0), p.z);
  }
  private readonly focusAt = new THREE.Vector3();

  /** Instance slots of each resting container, for moving boxes on trucks without a full resync. */
  private readonly slots = new Map<string, Array<[THREE.InstancedMesh, number]>>();
  private readonly gear: LashingGear;
  private readonly beacon: THREE.Group;
  private readonly ghost: THREE.Mesh;
  private time = 0;
  private waterMat!: THREE.MeshStandardMaterial;
  private windowMat!: THREE.MeshStandardMaterial;
  private readonly shipLamps = new THREE.MeshStandardMaterial({ color: 0x777777, emissive: 0xffe6b8, emissiveIntensity: 0 });
  private readonly navLights: THREE.MeshStandardMaterial[] = [];
  /** Quay, ship structure and scenery that never move (merged into few draws once built). */
  private readonly statics = new THREE.Group();
  /** Neighbouring working cranes (visual only). */
  private readonly sceneryAnimators: Array<(t: number) => void> = [];


  constructor(
    config: CraneConfig,
    private readonly ops: ShipOperations,
  ) {
    super(config, [...ops.world.containers.values()][0].instance);
    this.clearFogFar = 900;
    const sc = this.sun.shadow.camera;
    sc.left = -120;
    sc.right = 120;
    sc.top = 120;
    sc.bottom = -120;
    sc.far = 420;
    this.sun.shadow.camera.updateProjectionMatrix();
    this.scene.add(this.statics);
    this.buildQuay();
    this.buildShip();
    this.batchStatic(this.statics);
    // Neighbouring cranes and ships are static scenery groups too.
    for (const child of this.statics.children) if (child instanceof THREE.Group && !this.hatchPanels.some((p) => p.includes(child))) this.batchStatic(child);
    this.statics.traverse((o) => {
      if (o.userData.animate) this.sceneryAnimators.push(o.userData.animate);
    });
    this.buildContainerInstances();
    this.gear = new LashingGear(ops.lashing, ops.hatches);
    this.scene.add(this.gear.group);
    for (const m of ops.crew.members) {
      const f = new CrewFigure(m.role);
      this.crewFigures.set(m.id, f);
      this.scene.add(f.group);
    }
    this.beacon = this.buildBeacon();
    this.ghost = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x3cff8a, emissive: 0x1d8a4a, transparent: true, opacity: 0.28, depthWrite: false }),
    );
    this.ghost.visible = false;
    this.scene.add(this.beacon, this.ghost);
    this.container.visible = false;
    this.cameras.orbit.position.set(-40, 55, 95);
  }

  // ---------------------------------------------------------------------------
  // Quay and water
  // ---------------------------------------------------------------------------

  private buildQuay(): void {
    // The quay runs well past the fog in both directions, so it never visibly ends.
    const L = QUAY_LENGTH;
    const concrete = mat(0x8a8b86, 0.95, 0);
    this.wetSurfaces.push(concrete);
    const quay = box(QUAY_EDGE_X + 400, 8, L, concrete);
    quay.position.set((QUAY_EDGE_X - 400) / 2, QUAY_TOP_Y - 4, 0);
    this.statics.add(quay);
    const cope = box(0.8, 0.5, L, mat(0xdedcd2, 0.8, 0));
    cope.position.set(QUAY_EDGE_X - 0.4, QUAY_TOP_Y + 0.25, 0);
    this.statics.add(cope);
    // Tide-stained wall face below the cope.
    const stain = new THREE.Mesh(new THREE.PlaneGeometry(L, 3.2), mat(0x4f5a52, 0.95, 0));
    stain.rotation.y = Math.PI / 2;
    stain.position.set(QUAY_EDGE_X + 0.01, WATER_Y + 1.2, 0);
    this.statics.add(stain);

    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x2b4f63, roughness: 0.18, metalness: 0.25 });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), this.waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(QUAY_EDGE_X + 4000, WATER_Y, 0);
    water.receiveShadow = true;
    this.statics.add(water);

    // One material per paint colour, so static batching can merge every line of a colour.
    const paints = new Map<number, THREE.MeshStandardMaterial>();
    const paint = (x: number, z: number, w: number, d: number, color: number) => {
      let pm = paints.get(color);
      if (!pm) paints.set(color, (pm = new THREE.MeshStandardMaterial({ color, roughness: 0.8 })));
      const l = new THREE.Mesh(new THREE.PlaneGeometry(w, d), pm);
      l.rotation.x = -Math.PI / 2;
      l.position.set(x, QUAY_TOP_Y + 0.01, z);
      l.receiveShadow = true;
      this.statics.add(l);
    };
    // Crane rails.
    for (const x of [-15, 15]) paint(x, 0, 0.3, L, 0x3c3c3c);
    // Truck lanes under the crane (white) and the terminal road behind the backreach.
    const q = this.ops.truckConfig.quay;
    for (let i = 0; i <= q.laneCount; i++) paint(q.laneMinX + ((q.laneMaxX - q.laneMinX) * i) / q.laneCount, 0, 0.15, L, 0xf2f2ea);
    const road = this.ops.truckConfig.route.roadX;
    const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x4a4b4d, roughness: 0.9 });
    this.wetSurfaces.push(asphaltMat);
    const asphalt = new THREE.Mesh(new THREE.PlaneGeometry(9, L), asphaltMat);
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.set(road, QUAY_TOP_Y + 0.005, 0);
    asphalt.receiveShadow = true;
    this.statics.add(asphalt);
    for (const x of [road - 4.3, road + 4.3]) paint(x, 0, 0.15, L, 0xf2f2ea);
    const m4 = new THREE.Matrix4();
    const instances = (geo: THREE.BufferGeometry, material: THREE.Material, at: Array<[number, number, number]>, shadow = false) => {
      const mesh = new THREE.InstancedMesh(geo, material, at.length);
      at.forEach(([x, y, z], i) => mesh.setMatrixAt(i, m4.makeTranslation(x, y, z)));
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      this.statics.add(mesh);
      return mesh;
    };
    const dashes: Array<[number, number, number]> = [];
    for (let z = -L / 2 + 10; z < L / 2 - 10; z += 12) dashes.push([road, QUAY_TOP_Y + 0.012, z]);
    instances(new THREE.PlaneGeometry(0.15, 6).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.8 }), dashes);
    // Bollards and fenders along the quay edge.
    const black = mat(0x1d1d1d, 0.8, 0.1);
    const bollards: Array<[number, number, number]> = [];
    const fenders: Array<[number, number, number]> = [];
    for (let z = -SCENERY_REACH; z <= SCENERY_REACH; z += 20) {
      bollards.push([QUAY_EDGE_X - 1.2, QUAY_TOP_Y + 0.4, z]);
      fenders.push([QUAY_EDGE_X + 0.6, QUAY_TOP_Y - 1.6, z + 10]);
    }
    instances(new THREE.CylinderGeometry(0.3, 0.35, 0.8, 10), black, bollards, true);
    instances(new THREE.BoxGeometry(1.2, 2.6, 2.2), black, fenders, true);
    // Dock light masts carry on along the quay and the yard (scenery: they glow, but light nothing).
    for (let z = 225; z <= SCENERY_REACH; z += 45) this.scenicMasts.push([-34, z], [-34, -z]);
    for (let z = 210; z <= SCENERY_REACH; z += 60) this.scenicMasts.push([-78, z], [-78, -z]);
    // Neighbouring berths: a ship being worked to the north, idle cranes and another ship to the south.
    this.statics.add(
      buildNeighbourShip({ portX: QUAY_EDGE_X + 1.5, beam: 32, bowZ: -470, length: 215, waterY: WATER_Y, hull: 0x2a3a2c, seed: 3 }),
      buildNeighbourCrane(-300, false, undefined, undefined, true, 0),
      buildNeighbourCrane(-385, false, undefined, undefined, true, 0.45),
      buildNeighbourCrane(240, true),
      buildNeighbourCrane(310, true, 0x3c6e9e, 0xe4e2da),
      buildNeighbourShip({ portX: QUAY_EDGE_X + 1.5, beam: 28, bowZ: 420, length: 180, waterY: WATER_Y, hull: 0x6b1f1f, seed: 11 }),
      buildNeighbourCrane(500, false, 0x3c6e9e, 0xe4e2da, true, 0.7),
      buildYard(-SCENERY_REACH, SCENERY_REACH, [-100, 100]),
    );
    // Container yard beyond the backreach (scenery).
    const colors = [0x1f5d8c, 0xb5332e, 0x2f7d4a, 0xd88b1f, 0x6b6f75, 0x7a2f8c, 0x2b8c8c];
    const geo = new THREE.BoxGeometry(2.438, 2.591, 12.192);
    const count = 360;
    const yard = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3 }), count);
    yard.castShadow = true;
    yard.receiveShadow = true;
    const m = new THREE.Matrix4();
    let i = 0;
    for (let blockZ = -90; blockZ <= 90 && i < count; blockZ += 30) {
      for (let row = 0; row < 10 && i < count; row++) {
        const tiers = 1 + ((row * 7 + blockZ) % 4 + 4) % 4;
        for (let tier = 0; tier < tiers && i < count; tier++) {
          m.makeTranslation(-48 - row * 2.8, 1.3 + tier * 2.6, blockZ);
          yard.setMatrixAt(i, m);
          yard.setColorAt(i, new THREE.Color(colors[(row + tier * 3 + Math.abs(blockZ)) % colors.length]));
          i++;
        }
      }
    }
    yard.count = i;
    this.statics.add(yard);
    const shed = box(30, 12, 80, mat(0xc9c6bc, 0.85, 0.1));
    shed.position.set(-110, 6, -20);
    this.statics.add(shed);
  }

  // ---------------------------------------------------------------------------
  // Ship
  // ---------------------------------------------------------------------------

  private buildShip(): void {
    const g = this.ops.geometry;
    const hull = buildHull({
      portX: g.placement.portSideX - 0.06,
      beam: g.beam + 0.12,
      keelY: g.keelY,
      deckY: HULL_TOP - 0.01,
      forecastleY: 7,
      poopY: MAIN_DECK_Y + 2.4,
      waterY: WATER_Y,
      bowZ: g.bowZ,
      sternZ: g.sternZ,
      bowStartZ: g.cargoMinZ - 4,
      sternStartZ: g.cargoMaxZ + 4,
    });

    const hullBlue = mat(0x1c2c40, 0.5, 0.25);
    hullBlue.side = THREE.DoubleSide;
    const antifouling = mat(0x7a2620, 0.7, 0.1);
    antifouling.side = THREE.DoubleSide;
    const shell = (geo: THREE.BufferGeometry, m: THREE.Material) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.statics.add(mesh);
      return mesh;
    };
    shell(hull.bottom, antifouling);
    shell(hull.topsides, hullBlue);
    const deckPaint = mat(0x5f6a63, 0.85, 0.15);
    deckPaint.side = THREE.DoubleSide;
    this.wetSurfaces.push(deckPaint);
    shell(hull.decks, deckPaint);
    // Bulwark round the forecastle, railings along the rest of the deck edge.
    const bowCount = hull.edge.port.findIndex((p) => p.z >= g.cargoMinZ - 4.5);
    const bulwark = (pts: THREE.Vector3[]) => shell(ribbon(pts, 1.3, 4), hullBlue);
    bulwark(hull.edge.port.slice(0, bowCount + 1));
    bulwark(hull.edge.stbd.slice(0, bowCount + 1));
    const railMat = new THREE.MeshStandardMaterial({ map: railingTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 });
    for (const side of [hull.edge.port, hull.edge.stbd]) {
      const rail = new THREE.Mesh(ribbon(side.slice(bowCount), 1.1, 2), railMat);
      rail.castShadow = true;
      this.statics.add(rail);
    }
    // Transom closing rail.
    const aft = [hull.edge.port[hull.edge.port.length - 1], hull.edge.stbd[hull.edge.stbd.length - 1]];
    this.statics.add(new THREE.Mesh(ribbon(aft, 1.1, 2), railMat));
    // Rudder below the counter.
    const rudder = box(0.6, 7, 4.2, antifouling);
    rudder.position.set(g.centreX, g.keelY + 4.2, g.sternZ - 9.5);
    this.statics.add(rudder);
    // Anchors in their hawse pockets on each bow.
    const anchorMat = mat(0x2b2b2b, 0.6, 0.6);
    for (const side of [-1, 1]) {
      const i = Math.floor(bowCount * 0.55);
      const e = (side < 0 ? hull.edge.port : hull.edge.stbd)[i];
      const pocket = box(0.25, 1.6, 1.8, anchorMat);
      pocket.position.set(e.x + side * 0.02, e.y - 2.6, e.z);
      pocket.rotation.y = side * 0.35;
      this.statics.add(pocket);
    }

    const deckGrey = mat(0x6f7a73, 0.8, 0.2);
    this.wetSurfaces.push(deckGrey);
    const coaming = mat(0x55615a, 0.75, 0.3);
    const holdPaint = mat(0x4a5550, 0.9, 0.1);

    // Fixed structure straight from the contact boxes, so what you see is what the spreader hits.
    for (const b of this.ops.world.statics) {
      if (b.kind === 'QUAY' || b.kind === 'HATCH' || b.kind === 'SUPERSTRUCTURE') continue;
      const material = b.kind === 'FLOOR' ? holdPaint : b.kind === 'BULKHEAD' ? coaming : b.id.startsWith('lashing') ? mat(0xd8c23a, 0.7, 0.3) : deckGrey;
      const top = Math.min(b.max.y, b.id.startsWith('wing') ? HULL_TOP : b.max.y);
      const bottom = Math.max(b.min.y, b.kind === 'FLOOR' ? b.max.y - 0.5 : b.id.startsWith('wing') ? WATER_Y : b.min.y);
      const m = box(b.max.x - b.min.x, top - bottom, b.max.z - b.min.z, material);
      m.position.set((b.min.x + b.max.x) / 2, (top + bottom) / 2, (b.min.z + b.max.z) / 2);
      this.statics.add(m);
    }
    // Folding hatch covers: two panels per hold, hinged at their outer bottom edges.
    const hatchMat = mat(0x34503f, 0.65, 0.3);
    const ribMat = mat(0x2a4033, 0.7, 0.3);
    for (const b of this.ops.world.statics.filter((s) => s.kind === 'HATCH' && s.id === this.ops.geometry.hatchId(Number(s.id.split('-')[1])))) {
      const width = b.max.x - b.min.x;
      const depth = b.max.y - b.min.y;
      const half = (b.max.z - b.min.z) / 2;
      const cx = (b.min.x + b.max.x) / 2;
      const panels = (['FORE', 'AFT'] as const).map((which) => {
        const pivot = new THREE.Group();
        pivot.position.set(cx, b.min.y, which === 'FORE' ? b.min.z : b.max.z);
        const dir = which === 'FORE' ? 1 : -1;
        const panel = box(width, depth, half - 0.02, hatchMat);
        panel.position.set(0, depth / 2, (dir * half) / 2);
        pivot.add(panel);
        for (let k = -2; k <= 2; k++) {
          const rib = box(0.25, 0.08, half - 0.2, ribMat);
          rib.position.set((k * width) / 5.5, depth + 0.04, (dir * half) / 2);
          pivot.add(rib);
        }
        this.statics.add(pivot);
        this.batchStatic(pivot);
        return pivot;
      }) as [THREE.Group, THREE.Group];
      this.hatchPanels.push(panels);
    }
    this.buildSuperstructure();
    this.buildNameBoard();
  }

  private buildSuperstructure(): void {
    const g = this.ops.geometry;
    const z1 = g.cargoMaxZ;
    const px = g.placement.portSideX;
    const sx = px + g.beam;
    const white = mat(0xeeeeea, 0.6, 0.1);
    const windows = (() => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const x = c.getContext('2d')!;
      x.fillStyle = '#eeeeea';
      x.fillRect(0, 0, 256, 256);
      x.fillStyle = '#2a3d4f';
      for (let r = 0; r < 7; r++) for (let k = 0; k < 10; k++) x.fillRect(8 + k * 25, 12 + r * 35, 14, 14);
      const tx = new THREE.CanvasTexture(c);
      tx.colorSpace = THREE.SRGBColorSpace;
      // Lit cabins at night: most windows glow, a few stay dark.
      const e = document.createElement('canvas');
      e.width = 256;
      e.height = 256;
      const ex = e.getContext('2d')!;
      ex.fillStyle = '#000';
      ex.fillRect(0, 0, 256, 256);
      for (let r = 0; r < 7; r++) {
        for (let k = 0; k < 10; k++) {
          if ((r * 7 + k * 3) % 5 === 0) continue;
          ex.fillStyle = (r + k) % 3 ? '#ffd890' : '#fff0c8';
          ex.fillRect(8 + k * 25, 12 + r * 35, 14, 14);
        }
      }
      const em = new THREE.CanvasTexture(e);
      em.colorSpace = THREE.SRGBColorSpace;
      this.windowMat = new THREE.MeshStandardMaterial({ map: tx, roughness: 0.6, emissive: 0xffffff, emissiveMap: em, emissiveIntensity: 0 });
      return this.windowMat;
    })();
    const accommodation = box(sx - px - 4, 18, 13, windows);
    accommodation.position.set((px + sx) / 2, HULL_TOP + 9, z1 + 8.5);
    this.statics.add(accommodation);
    const bridge = box(g.beam + 2, 3.2, 7, white);
    bridge.position.set((px + sx) / 2, HULL_TOP + 19.6, z1 + 6.5);
    this.statics.add(bridge);
    const glass = box(g.beam + 2.05, 1.2, 0.2, mat(0x1d2c3a, 0.2, 0.6));
    glass.position.set((px + sx) / 2, HULL_TOP + 20, z1 + 2.95);
    this.statics.add(glass);
    // Funnel: an oval casing raked aft, company band and a black top.
    const funnelGeo = new THREE.CylinderGeometry(2.6, 3.1, 10, 20);
    funnelGeo.scale(1, 1, 1.45);
    const funnel = new THREE.Mesh(funnelGeo, white);
    funnel.castShadow = true;
    funnel.position.set((px + sx) / 2, HULL_TOP + 23, z1 + 19);
    funnel.rotation.x = 0.12;
    this.statics.add(funnel);
    const bandGeo = new THREE.CylinderGeometry(2.72, 2.85, 2, 20);
    bandGeo.scale(1, 1, 1.45);
    const band = new THREE.Mesh(bandGeo, mat(0xb5332e, 0.6, 0.2));
    band.position.set(0, 2.2, 0);
    funnel.add(band);
    const capGeo = new THREE.CylinderGeometry(2.62, 2.66, 0.9, 20);
    capGeo.scale(1, 1, 1.45);
    const cap = new THREE.Mesh(capGeo, mat(0x1a1a1a, 0.8, 0.2));
    cap.position.set(0, 4.6, 0);
    funnel.add(cap);
    // Superstructure trim: deck lines on the house, bridge wings' undersides, a radar mast.
    const trim = mat(0xd8d8d2, 0.6, 0.1);
    for (let k = 1; k < 6; k++) {
      const line = box(sx - px - 3.8, 0.18, 13.2, trim);
      line.position.set((px + sx) / 2, HULL_TOP + k * 3, z1 + 8.5);
      line.castShadow = false;
      this.statics.add(line);
    }
    for (const side of [-1, 1]) {
      const wing = box(3, 0.5, 4, white);
      wing.position.set((px + sx) / 2 + side * (g.beam / 2 - 0.5), HULL_TOP + 17.8, z1 + 5);
      this.statics.add(wing);
      // Lifeboat in its davits on each side of the house.
      const boatGeo = new THREE.CapsuleGeometry(1.15, 5.2, 6, 12);
      boatGeo.rotateX(Math.PI / 2);
      boatGeo.scale(1, 0.8, 1);
      const boat = new THREE.Mesh(boatGeo, mat(0xf26a1b, 0.55, 0.1));
      boat.castShadow = true;
      boat.position.set((px + sx) / 2 + side * (g.beam / 2 - 1.2), HULL_TOP + 7.4, z1 + 10);
      this.statics.add(boat);
      const davit = box(0.3, 2.4, 0.3, trim);
      for (const dz of [-2.4, 2.4]) {
        const d = davit.clone();
        d.position.set((px + sx) / 2 + side * (g.beam / 2 - 2.2), HULL_TOP + 7.6, z1 + 10 + dz);
        this.statics.add(d);
      }
    }
    const radarMast = box(0.5, 6, 0.5, white);
    radarMast.position.set((px + sx) / 2, HULL_TOP + 24.2, z1 + 6.5);
    this.statics.add(radarMast);
    const yard = box(5, 0.25, 0.4, white);
    yard.position.set((px + sx) / 2, HULL_TOP + 26, z1 + 6.5);
    this.statics.add(yard);
    const scanner = box(4, 0.25, 0.6, mat(0x2b2b2b, 0.5, 0.3));
    scanner.position.set((px + sx) / 2, HULL_TOP + 22.2, z1 + 4.6);
    this.statics.add(scanner);
    // Mast on the forecastle.
    const mast = box(0.4, 12, 0.4, white);
    mast.position.set(g.centreX, 13, g.cargoMinZ - 10);
    this.statics.add(mast);
    // Deck floodlights on the accommodation front and the foremast.
    for (const [x, y, z] of [
      [px + 3, HULL_TOP + 18.2, z1 + 1.6],
      [sx - 3, HULL_TOP + 18.2, z1 + 1.6],
      [g.centreX, 17.5, g.cargoMinZ - 9.6],
    ]) {
      const lamp = box(1.2, 0.5, 0.6, this.shipLamps);
      lamp.castShadow = false;
      lamp.position.set(x, y, z);
      this.statics.add(lamp);
    }
    // Navigation lights: masthead white, port red, starboard green.
    const nav = (color: number, x: number, y: number, z: number) => {
      const m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0 });
      this.navLights.push(m);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), m);
      bulb.position.set(x, y, z);
      this.statics.add(bulb);
    };
    nav(0xffffff, g.centreX, 19.3, g.cargoMinZ - 10);
    nav(0xff2a1a, px - 1, HULL_TOP + 20, z1 + 4);
    nav(0x22ff66, sx + 1, HULL_TOP + 20, z1 + 4);
  }

  private buildNameBoard(): void {
    const g = this.ops.geometry;
    const name = this.ops.plan.identity.name.replace(/^MV /, '');
    const label = (text: string, w: number, h: number, size: number) => {
      const c = document.createElement('canvas');
      c.width = 1024;
      c.height = 128;
      const x = c.getContext('2d')!;
      x.fillStyle = '#f4f4ee';
      x.font = `bold ${size}px sans-serif`;
      x.textAlign = 'center';
      x.fillText(text, 512, 100);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.6, depthWrite: false }));
    };
    // On the port bow, where the side is still flat, facing the quay.
    const board = label(name, 24, 3, 96);
    board.position.set(g.placement.portSideX - 0.08, 0.6, g.cargoMinZ + 10);
    board.rotation.y = -Math.PI / 2;
    this.statics.add(board);
    // Across the transom, with the port of registry.
    // The transom rakes 1.4 m aft from its bottom (just above the water) to the poop deck.
    const top = MAIN_DECK_Y + 2.4;
    const bottom = WATER_Y + 0.5;
    const transomZ = (y: number) => g.sternZ - 1.4 * (1 - (y - bottom) / (top - bottom)) + 0.06;
    const rake = Math.atan(1.4 / (top - bottom));
    const transom = label(name, 14, 1.75, 96);
    transom.position.set(g.centreX, MAIN_DECK_Y + 0.6, transomZ(MAIN_DECK_Y + 0.6));
    transom.rotation.x = rake;
    this.statics.add(transom);
    const port = label('NASSAU', 8, 1, 80);
    port.position.set(g.centreX, MAIN_DECK_Y - 0.9, transomZ(MAIN_DECK_Y - 0.9));
    port.rotation.x = rake;
    this.statics.add(port);
  }

  // ---------------------------------------------------------------------------
  // Containers
  // ---------------------------------------------------------------------------

  private buildContainerInstances(): void {
    // Room for every box of the port call: exports join the world on their trucks.
    const counts = new Map<ContainerKind, number>();
    for (const g of this.ops.plan.containers) counts.set(g.instance.type.kind, (counts.get(g.instance.type.kind) ?? 0) + 1);
    const parts = containerParts();
    for (const [kind, n] of counts) {
      for (const p of parts[kind]) {
        const mesh = new THREE.InstancedMesh(p.geometry, p.material, n);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        this.instanced.set(p.key, mesh);
        this.scene.add(mesh);
      }
    }
  }

  /** Re-place every resting container (only when the cargo world changed). */
  private syncContainers(): void {
    const parts = containerParts();
    const index = new Map<string, number>();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const off = new THREE.Vector3();
    const color = new THREE.Color();
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    this.slots.clear();
    for (const c of this.ops.world.containers.values()) {
      const kind = c.instance.type.kind;
      color.set(lineColor(c.instance));
      q.setFromAxisAngle(up, c.yaw);
      const mine: Array<[THREE.InstancedMesh, number]> = [];
      this.slots.set(c.instance.containerId, mine);
      for (const p of parts[kind]) {
        const mesh = this.instanced.get(p.key)!;
        const i = index.get(p.key) ?? 0;
        index.set(p.key, i + 1);
        mine.push([mesh, i]);
        if (c.attached) {
          mesh.setMatrixAt(i, hidden);
          continue;
        }
        const tr = p.transform(c.instance.type.dimensions);
        off.set(tr.ox, tr.oy, tr.oz).applyQuaternion(q);
        pos.set(c.position.x + off.x, c.position.y + off.y, c.position.z + off.z);
        scl.set(tr.sx, tr.sy, tr.sz);
        m.compose(pos, q, scl);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, p.livery ? color : WHITE);
      }
    }
    for (const [key, mesh] of this.instanced) {
      mesh.count = index.get(key) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Re-place one resting container in its instance slots (a box riding on a truck). */
  private placeContainer(c: WorldContainer): void {
    const mine = this.slots.get(c.instance.containerId);
    if (!mine || c.attached) return;
    const parts = containerParts()[c.instance.type.kind];
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.yaw);
    const m = new THREE.Matrix4();
    const off = new THREE.Vector3();
    parts.forEach((p, k) => {
      const [mesh, i] = mine[k];
      const tr = p.transform(c.instance.type.dimensions);
      off.set(tr.ox, tr.oy, tr.oz).applyQuaternion(q);
      m.compose(new THREE.Vector3(c.position.x + off.x, c.position.y + off.y, c.position.z + off.z), q, new THREE.Vector3(tr.sx, tr.sy, tr.sz));
      mesh.setMatrixAt(i, m);
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  /** Trucks: create figures as they are dispatched, pose them, and carry their boxes. */
  private updateTrucks(dt: number): void {
    const ts = this.ops.trucks;
    for (const t of ts.trucks) {
      let f = this.truckFigures.get(t.id);
      if (t.state === 'GONE') {
        if (f) {
          this.scene.remove(f.group);
          f.dispose();
          this.truckFigures.delete(t.id);
        }
        continue;
      }
      if (!f) {
        f = new TruckFigure(t.id, Number(t.id.split('-')[1]) || 0, this.ops.truckConfig);
        this.truckFigures.set(t.id, f);
        this.scene.add(f.group);
      }
      f.update(t, ts, dt);
      if (t.cargoId && t.speed > 0) {
        const c = this.ops.world.get(t.cargoId);
        if (c) this.placeContainer(c);
      }
    }
  }

  protected override buildContainerMesh(c: ContainerInstance, color: string): THREE.Object3D {
    if (!this.ops) return super.buildContainerMesh(c, color);
    return buildContainerGroup(c, containerTexture(c.containerId, lineColor(c)));
  }

  private buildBeacon(): THREE.Group {
    const g = new THREE.Group();
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.7, 1.6, 4), new THREE.MeshStandardMaterial({ color: 0x3cff8a, emissive: 0x2bd36b, emissiveIntensity: 1.2 }));
    cone.rotation.x = Math.PI;
    g.add(cone);
    g.visible = false;
    return g;
  }

  override attachEnvironment(env: EnvironmentSystem): void {
    super.attachEnvironment(env);
    const view = this.envView!;
    view.setWater(this.waterMat);
    const g = this.ops.geometry;
    const px = g.placement.portSideX;
    const sx = px + g.beam;
    const cd = env.config.fixtures.shipDeck.intensityCd;
    const fixtures: Fixture[] = [
      { id: 'ship-bridge-p', group: 'SHIP', position: { x: px + 3, y: HULL_TOP + env.config.fixtures.shipDeck.height, z: g.cargoMaxZ + 1.6 }, intensityCd: cd },
      { id: 'ship-bridge-s', group: 'SHIP', position: { x: sx - 3, y: HULL_TOP + env.config.fixtures.shipDeck.height, z: g.cargoMaxZ + 1.6 }, intensityCd: cd },
      { id: 'ship-foremast', group: 'SHIP', position: { x: g.centreX, y: 17.5, z: g.cargoMinZ - 9.6 }, intensityCd: cd * 0.7 },
    ];
    env.lighting.add(...fixtures);
    view.addShipFixtures(fixtures);
  }

  override updateEnvironment(camera: THREE.Camera, windVelocity: { x: number; z: number }, dt: number): void {
    super.updateEnvironment(camera, windVelocity, dt);
    const env = this.environment;
    const view = this.envView;
    if (!env || !view) return;
    const s = env.state;
    const d = view.darkness;
    this.windowMat.emissiveIntensity = d * 1.1;
    this.shipLamps.emissiveIntensity = s.light.floodlights.SHIP ? 1.5 + 2 * d : 0;
    for (const m of this.navLights) m.emissiveIntensity = 0.4 + 2.5 * d;
    setTruckLights(s.light.headlights, d);
  }

  // ---------------------------------------------------------------------------

  override update(state: CraneRenderState, input: CraneInput, windVelocity: { x: number; z: number }, cab: Omit<CabControlsState, 'hoist' | 'trolleyX' | 'trolleyY'>, dt: number): void {
    this.time += dt;
    if (this.ops.world.version !== this.worldVersion) {
      this.worldVersion = this.ops.world.version;
      this.syncContainers();
    }
    const attached = state.attachedContainerId;
    if (attached !== this.attachedShown) {
      this.attachedShown = attached;
      const c = attached ? this.ops.world.get(attached) : undefined;
      if (c) this.setContainer(c.instance);
    }
    super.update(state, input, windVelocity, cab, dt);
    this.container.visible = attached !== null;

    // Hatch covers fold up on their hinges as the hydraulics move them.
    this.hatchPanels.forEach(([fore, aft], b) => {
      const a = this.ops.hatchOpenness(b) * this.ops.crewConfig.hatch.openAngle;
      fore.rotation.x = -a;
      aft.rotation.x = a;
    });

    this.updateTrucks(dt);
    for (const animate of this.sceneryAnimators) animate(this.time);

    // Lashing gear and the crew.
    this.gear.update();
    const cabEye = this.cameras.cab.getWorldPosition(new THREE.Vector3());
    for (const m of this.ops.crew.members) {
      const f = this.crewFigures.get(m.id)!;
      f.update(m, dt, Math.atan2(cabEye.x - m.position.x, cabEye.z - m.position.z));
    }
  }

  /** Show the current job: a beacon over the box to pick up, and a ghost where it must go. */
  setJobMarkers(pickupId: string | null, target: { slot?: SlotRef; centre: { x: number; y: number; z: number }; dims: { length: number; width: number; height: number } } | null): void {
    const c = pickupId ? this.ops.world.get(pickupId) : undefined;
    this.beacon.visible = !!c && !c.attached;
    if (c) {
      const top = c.position.y + c.instance.type.dimensions.height / 2;
      this.beacon.position.set(c.position.x, top + 3.2 + Math.sin(this.time * 3) * 0.4, c.position.z);
    }
    this.ghost.visible = !!target;
    if (target) {
      this.ghost.scale.set(target.dims.width, target.dims.height, target.dims.length);
      this.ghost.position.set(target.centre.x, target.centre.y, target.centre.z);
      (this.ghost.material as THREE.MeshStandardMaterial).opacity = 0.22 + 0.1 * Math.sin(this.time * 4);
    }
  }
}

export type { StaticBox };
