import * as THREE from 'three/webgpu';
import type { CraneRenderState } from '../../gameplay/simulation/CraneSimulation';
import { appearanceOf, cabOf, designOf, type CraneAppearance, type CraneConfig, type CraneDesign } from '../../gameplay/crane/CraneConfig';
import type { ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import type { CraneInput } from '../../gameplay/input/CraneInput';
import { CAB_EYE, CAB_EYE_LEANING, OperatorCab, type CabControlsState } from './OperatorCab';
import { LaserGuides, type LaserFrame } from './LaserGuides';
import { applyCabLook } from './cabLook';
import type { InstrumentData } from './CabDisplays';
import { EnvironmentView } from './EnvironmentView';
import { addCraneDetails } from './craneDetails';
import type { EnvironmentSystem } from '../../gameplay/environment/EnvironmentSystem';
import { mergeStaticChildren } from '../../engine/rendering/staticBatching';
import { lampColor, type AccessibilitySettings } from '../../engine/accessibility/accessibility';

/**
 * Shared crane scene: sky, sun, the quay crane with its trolley, operator
 * cab, ropes, spreader and the hoisted container. Environments extend it
 * with their own surroundings. It only reads interpolated render state;
 * nothing here is ever fed back into the simulation (spec §2, §21).
 */

const LANDSIDE_LEG_X = -15;
const WATERSIDE_LEG_X = 15;
const LEG_Z = 9;
const GIRDER_Z = 2.4;

export const mat = (color: number, roughness = 0.7, metalness = 0.2) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

export const box = (w: number, h: number, d: number, material: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
};

const UP = new THREE.Vector3(0, 1, 0);
const TMP_TOP = new THREE.Vector3();
const TMP_BOTTOM = new THREE.Vector3();
const TMP_DIR = new THREE.Vector3();

/** Position and orient a unit-height cylinder so it spans a → b. */
const spanBetween = (mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) => {
  const dir = TMP_DIR.subVectors(b, a);
  const len = dir.length();
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
  mesh.scale.set(1, Math.max(len, 1e-3), 1);
};

const strut = (a: THREE.Vector3, b: THREE.Vector3, radius: number, material: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 1, 8), material);
  m.castShadow = true;
  spanBetween(m, a, b);
  return m;
};

export const containerTexture = (label: string, color: string) => {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;
  g.fillStyle = color;
  g.fillRect(0, 0, canvas.width, canvas.height);
  for (let x = 0; x < canvas.width; x += 16) {
    g.fillStyle = x % 32 === 0 ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.07)';
    g.fillRect(x, 8, 8, canvas.height - 16);
  }
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(0, 0, canvas.width, 8);
  g.fillRect(0, canvas.height - 8, canvas.width, 8);
  g.fillStyle = '#f4f4f0';
  g.font = 'bold 44px monospace';
  g.fillText(label, 40, 70);
  g.font = 'bold 30px monospace';
  g.fillText('MAX GROSS 30480 KG', 40, 120);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
};

/**
 * cab: the operator's seat. floor: straight down from under the cab's floor window.
 * spreader: two container heights above the spreader, looking straight down.
 * cctv: the trolley camera looking down the ropes (only on cranes fitted with one).
 */
export type CameraMode = 'cab' | 'floor' | 'spreader' | 'orbit' | 'side' | 'cctv';

export const CAMERA_LABELS: Record<CameraMode, string> = { cab: 'Cab', floor: 'Floor', spreader: 'Spreader', orbit: 'Orbit', side: 'Side', cctv: 'CCTV' };

/** Spreader camera height above the spreader: two standard container heights, m. */
export const SPREADER_CAM_HEIGHT = 2 * 2.591;


export abstract class CraneScene {
  readonly scene = new THREE.Scene();
  readonly cameras: Record<CameraMode, THREE.PerspectiveCamera>;
  private readonly crane = new THREE.Group();
  private readonly trolley = new THREE.Group();
  readonly cab: OperatorCab;
  /** The crane has a trolley CCTV camera (cab upgrade). */
  readonly hasCctv: boolean;
  readonly look: CraneAppearance;
  private readonly spreader = new THREE.Group();
  /** The handled container (the focused one in the sandbox; only a hoisted one at the berth). */
  protected readonly container = new THREE.Group();
  private containerMesh?: THREE.Object3D;
  private spreaderParts?: SpreaderParts;
  private readonly workLights: THREE.SpotLight[] = [];
  private readonly ropes: THREE.Mesh[] = [];
  private readonly sheaveOffsets: THREE.Vector3[] = [];
  private readonly ropeAttach: THREE.Vector3[] = [];
  private readonly windsock: THREE.Group;
  protected readonly sun: THREE.DirectionalLight;
  protected readonly hemi: THREE.HemisphereLight;
  /** Sky, weather and lighting view; created once the simulation's environment is attached. */
  envView?: EnvironmentView;
  protected environment?: EnvironmentSystem;
  /** Materials that get wet in rain (registered with the environment view). */
  protected readonly wetSurfaces: THREE.MeshStandardMaterial[] = [];
  /** Fog distance in clear air for this scene. */
  protected clearFogFar = 650;
  /** Extra unlit-by-the-model dock masts (scenery further along the quay): x, z. */
  protected readonly scenicMasts: Array<[number, number]> = [];
  private workLightsOn = false;
  private suspensionHeight: number;
  /** Boom configuration and size class: shapes the steelwork. */
  readonly design: CraneDesign;
  /** Portal beam height, boom back end and tip (from lift height and trolley travel). */
  private readonly portalY: number;
  private readonly boomBackX: number;
  private readonly boomTipX: number;
  /** Cab-camera look offsets controlled by the inspection drag (radians). */
  cabYaw = 0.1;
  cabPitch = -1.45;
  /** How far the operator leans forward over the glass floor, 0 (seated) to 1. */
  cabLean = 0;
  /** Laser guide lines projected from the spreader / container corners. */
  readonly lasers = new LaserGuides();
  private spreaderHalfHeight = 0.5;
  private readonly spreaderEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  /** Cab sway on its hangers and drive vibration (off with reduced motion). */
  private motion = true;
  private readonly sway = { lastTrolley: NaN, lastGantry: NaN, vt: 0, vg: 0, at: 0, ag: 0, roll: 0, rollRate: 0, pitch: 0, pitchRate: 0, t: 0 };
  /** Meshes before / after static batching (performance telemetry). */
  batching = { before: 0, after: 0 };

  constructor(config: CraneConfig, containerInstance: ContainerInstance) {
    this.suspensionHeight = config.structure.suspensionHeight;
    this.look = appearanceOf(config);
    this.design = designOf(config);
    this.portalY = this.suspensionHeight - 6;
    this.boomBackX = config.trolley.travelMin - 9;
    this.boomTipX = config.trolley.travelMax + 6;
    const cabFit = cabOf(config);
    this.hasCctv = cabFit.cctv;
    this.cab = new OperatorCab({
      style: this.look.cab,
      shellColor: this.look.cab === 'classic' ? '#cfc6a8' : '#e4e3dd',
      trimColor: this.look.accent,
      instrumentation: cabFit.instrumentation,
      floorWindow: cabFit.floorWindow,
    });

    this.scene.background = new THREE.Color(0x9fb8cc);
    this.scene.fog = new THREE.Fog(0x9fb8cc, 180, 650);

    const hemi = new THREE.HemisphereLight(0xdfe9f3, 0x4a4a44, 1.4);
    this.hemi = hemi;
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
    this.sun.position.set(-60, 120, 70);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -90;
    sc.right = 90;
    sc.top = 90;
    sc.bottom = -90;
    sc.near = 10;
    sc.far = 350;
    this.scene.add(this.sun, this.sun.target);

    this.buildCrane();
    this.windsock = this.buildWindsock();
    this.crane.add(this.windsock);
    this.scene.add(this.crane);

    // Cab hangs off the trolley on the +z side, below the girders.
    this.cab.group.position.set(1.0, this.suspensionHeight - 2.6, GIRDER_Z + 1.2);
    this.trolley.add(this.cab.group);
    this.buildWorkLights();

    this.buildSpreaderAndRopes(config);
    this.setContainer(containerInstance);
    this.scene.add(this.spreader, this.container);

    const aspect = 16 / 9;
    this.cameras = {
      cab: new THREE.PerspectiveCamera(78, aspect, 0.05, 1500),
      orbit: new THREE.PerspectiveCamera(50, aspect, 0.5, 2000),
      side: new THREE.PerspectiveCamera(40, aspect, 0.5, 2000),
      cctv: new THREE.PerspectiveCamera(46, aspect, 0.2, 400),
      floor: new THREE.PerspectiveCamera(52, aspect, 0.05, 400),
      spreader: new THREE.PerspectiveCamera(74, aspect, 0.1, 400),
    };
    // Floor window: just under the glass, looking straight down with the sea at the top of the screen.
    const floor = this.cameras.floor;
    floor.rotation.order = 'YXZ';
    floor.rotation.set(-Math.PI / 2, -Math.PI / 2, 0);
    floor.position.copy(this.cab.floorViewPoint);
    this.cab.group.add(floor);
    this.cameras.spreader.rotation.order = 'YXZ';
    this.spreaderHalfHeight = config.structure.spreaderHeight / 2;
    this.scene.add(this.lasers.group);
    // Trolley CCTV: under the sheave housing, looking straight down the ropes.
    const cctv = this.cameras.cctv;
    cctv.position.set(0.4, this.suspensionHeight - 0.2, 1.9);
    cctv.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
    this.trolley.add(cctv);
    if (this.hasCctv) {
      const housing = box(0.35, 0.3, 0.45, mat(0xdedede, 0.4, 0.3));
      housing.position.set(0.4, this.suspensionHeight + 0.05, 1.9);
      this.trolley.add(housing);
    }
    this.cameras.orbit.position.set(-55, 45, 75);
    this.cab.group.add(this.cameras.cab);
    this.cameras.cab.position.copy(CAB_EYE);
    this.cameras.cab.rotation.order = 'YXZ';
  }

  /** Open practice ground with landing pads (the sandbox's surroundings). */
  protected buildGround(): void {
    const groundMat = mat(0x7a7b78, 0.95, 0);
    this.wetSurfaces.push(groundMat);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    const paint = new THREE.MeshStandardMaterial({ color: 0xf2f2ea, roughness: 0.8 });
    const yellow = new THREE.MeshStandardMaterial({ color: 0xe8b21c, roughness: 0.8 });
    const line = (x: number, z: number, w: number, d: number, m: THREE.Material) => {
      const l = new THREE.Mesh(new THREE.PlaneGeometry(w, d), m);
      l.rotation.x = -Math.PI / 2;
      l.position.set(x, 0.01, z);
      l.receiveShadow = true;
      this.scene.add(l);
    };
    // Crane rails along the quay.
    for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
      line(x, 0, 0.3, 900, new THREE.MeshStandardMaterial({ color: 0x3c3c3c, roughness: 0.4, metalness: 0.7 }));
    }
    // Target landing pads (40 ft footprint) for positioning practice.
    for (const x of [-8, 6, 24, 42]) {
      const w = 2.6;
      const d = 12.4;
      line(x - w / 2, 0, 0.15, d, yellow);
      line(x + w / 2, 0, 0.15, d, yellow);
      line(x, -d / 2, w, 0.15, yellow);
      line(x, d / 2, w, 0.15, yellow);
    }
    // Lane markings.
    for (let x = -40; x <= 60; x += 10) line(x, 30, 0.12, 30, paint);

    // Reference container stacks outside the crane's working area.
    const colors = [0x1f5d8c, 0xb5332e, 0x2f7d4a, 0xd88b1f, 0x6b6f75, 0x7a2f8c];
    const geo = new THREE.BoxGeometry(2.438, 2.591, 12.192);
    const count = 48;
    const stacks = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.3 }), count);
    stacks.castShadow = true;
    stacks.receiveShadow = true;
    const m = new THREE.Matrix4();
    let i = 0;
    for (let row = 0; row < 8; row++) {
      for (let tier = 0; tier < 3 && i < count; tier++) {
        for (const side of [-1, 1]) {
          if (i >= count) break;
          m.makeTranslation(-10 + row * 2.8, 1.3 + tier * 2.6, side * 34);
          stacks.setMatrixAt(i, m);
          stacks.setColorAt(i, new THREE.Color(colors[(row * 3 + tier + (side > 0 ? 1 : 0)) % colors.length]));
          i++;
        }
      }
    }
    this.scene.add(stacks);
  }

  private buildCrane(): void {
    const look = this.look;
    const PORTAL_Y = this.portalY;
    const BOOM_BACK_X = this.boomBackX;
    const BOOM_TIP_X = this.boomTipX;
    const design = this.design;
    const articulated = design.boomConfig === 'articulated';
    const megamax = design.sizeClass === 'megamax';
    // Bigger cranes stand on heavier legs.
    const legW = { panamax: 1.5, 'post-panamax': 1.7, 'super-post-panamax': 1.9, megamax: 2.3 }[design.sizeClass];
    const hex = (c: string) => new THREE.Color(c).getHex();
    const lattice = look.boom === 'lattice';
    const steel = mat(hex(look.paint), lattice ? 0.75 : 0.55, lattice ? 0.2 : 0.35);
    const red = mat(hex(look.accent), 0.6, 0.3);
    const dark = mat(0x3a3f44, 0.6, 0.4);

    // Legs and sill beams.
    for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
      for (const z of [-LEG_Z, LEG_Z]) {
        const leg = box(legW, PORTAL_Y, legW, steel);
        leg.position.set(x, PORTAL_Y / 2, z);
        this.crane.add(leg);
        for (const side of [-0.38, 0.38]) {
          const bogie = box(0.14, 1.1, 6.6, dark);
          bogie.position.set(x + side, 0.75, z);
          this.crane.add(bogie);
        }
      }
      const portal = box(legW + 0.2, 2.4, LEG_Z * 2 + legW, steel);
      portal.position.set(x, PORTAL_Y, 0);
      this.crane.add(portal);
      const sill = box(1.2, 1.2, LEG_Z * 2, steel);
      sill.position.set(x, 9, 0);
      this.crane.add(sill);
    }
    // Lower cross beams between landside and waterside legs.
    for (const z of [-LEG_Z, LEG_Z]) {
      const tie = box(WATERSIDE_LEG_X - LANDSIDE_LEG_X, 1.4, 1.2, steel);
      tie.position.set(0, PORTAL_Y - 0.5, z);
      this.crane.add(tie);
    }
    // Boom girders (trolley runs on these): riveted lattice trusses on old cranes, welded box girders on modern ones.
    const girderY = this.suspensionHeight + 1.6;
    for (const z of [-GIRDER_Z, GIRDER_Z]) {
      if (lattice) {
        const len = BOOM_TIP_X - BOOM_BACK_X;
        for (const dy of [-0.95, 0.95]) {
          const chord = box(len, 0.35, 0.7, steel);
          chord.position.set((BOOM_TIP_X + BOOM_BACK_X) / 2, girderY + dy, z);
          this.crane.add(chord);
        }
        const panel = 2.5;
        for (let x = BOOM_BACK_X, i = 0; x < BOOM_TIP_X - 0.1; x += panel, i++) {
          const x1 = Math.min(BOOM_TIP_X, x + panel);
          const up = i % 2 === 0;
          this.crane.add(strut(new THREE.Vector3(x, girderY + (up ? -0.8 : 0.8), z), new THREE.Vector3(x1, girderY + (up ? 0.8 : -0.8), z), 0.09, steel));
          this.crane.add(strut(new THREE.Vector3(x, girderY - 0.8, z), new THREE.Vector3(x, girderY + 0.8, z), 0.07, steel));
        }
      } else {
        const g = box(BOOM_TIP_X - BOOM_BACK_X, 2.2, 1.0, steel);
        g.position.set((BOOM_TIP_X + BOOM_BACK_X) / 2, girderY, z);
        this.crane.add(g);
      }
    }
    if (lattice) {
      // Cross-bracing between the leg pairs (old portal frames are braced, not stiff boxes).
      for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
        this.crane.add(strut(new THREE.Vector3(x, 10, -LEG_Z), new THREE.Vector3(x, PORTAL_Y - 2, LEG_Z), 0.22, steel));
        this.crane.add(strut(new THREE.Vector3(x, 10, LEG_Z), new THREE.Vector3(x, PORTAL_Y - 2, -LEG_Z), 0.22, steel));
      }
      for (const z of [-LEG_Z, LEG_Z]) {
        this.crane.add(strut(new THREE.Vector3(LANDSIDE_LEG_X, 10, z), new THREE.Vector3(WATERSIDE_LEG_X, PORTAL_Y - 2, z), 0.2, steel));
        this.crane.add(strut(new THREE.Vector3(WATERSIDE_LEG_X, 10, z), new THREE.Vector3(LANDSIDE_LEG_X, PORTAL_Y - 2, z), 0.2, steel));
      }
    }
    // Boom supports from portal to girders.
    for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
      for (const z of [-LEG_Z, LEG_Z]) {
        this.crane.add(strut(new THREE.Vector3(x, PORTAL_Y + 1, z), new THREE.Vector3(x, girderY, Math.sign(z) * GIRDER_Z), 0.45, steel));
      }
    }
    // A-frame apex, forestays and backstays.
    let apex: THREE.Vector3;
    if (articulated) {
      // Articulated boom: a short A-frame over the landside legs and a
      // knuckle (hinge) out over the water. The outer boom folds up at the
      // knuckle, lifted by its own stays from a mast at the waterside legs,
      // so the raised crane stays low.
      apex = new THREE.Vector3(LANDSIDE_LEG_X + 4, this.suspensionHeight + 16, 0);
      const mastTop = new THREE.Vector3(WATERSIDE_LEG_X + 1, this.suspensionHeight + 12, 0);
      const knuckleX = WATERSIDE_LEG_X + 12;
      for (const z of [-LEG_Z, LEG_Z]) {
        this.crane.add(strut(new THREE.Vector3(LANDSIDE_LEG_X, PORTAL_Y + 1, z), apex, 0.6, steel));
        this.crane.add(strut(new THREE.Vector3(WATERSIDE_LEG_X, PORTAL_Y + 1, z), apex, 0.5, steel));
        this.crane.add(strut(new THREE.Vector3(WATERSIDE_LEG_X, PORTAL_Y + 1, z), mastTop, 0.5, steel));
      }
      this.crane.add(strut(apex, mastTop, 0.35, steel));
      for (const z of [-GIRDER_Z, GIRDER_Z]) {
        // Outer boom stays from the mast, inner boom stays from the A-frame, backstays to the machinery deck.
        this.crane.add(strut(mastTop, new THREE.Vector3(BOOM_TIP_X - 2, girderY + 1, z), 0.24, red));
        this.crane.add(strut(mastTop, new THREE.Vector3((knuckleX + BOOM_TIP_X) / 2, girderY + 1, z), 0.2, red));
        this.crane.add(strut(mastTop, new THREE.Vector3(knuckleX - 1, girderY + 1, z), 0.2, steel));
        this.crane.add(strut(apex, new THREE.Vector3(BOOM_BACK_X + 1, girderY + 1, z), 0.3, steel));
        // Knuckle: hinge pins and cheek plates where the outer boom folds.
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12), dark);
        pin.rotation.x = Math.PI / 2;
        pin.position.set(knuckleX, girderY + 1.3, z);
        this.crane.add(pin);
        const cheek = box(2.6, 3.2, 1.25, steel);
        cheek.position.set(knuckleX, girderY + 0.3, z);
        this.crane.add(cheek);
      }
      // Luffing ropes from the mast head to the outer boom (they fold it up when the ship berths).
      const ropeMat = mat(0x2a2a2a, 0.5, 0.8);
      for (const z of [-0.6, 0.6]) this.crane.add(strut(mastTop.clone().setZ(z), new THREE.Vector3(knuckleX + 14, girderY + 1.2, z * 2), 0.06, ropeMat));
    } else {
      // Raised boom: a tall A-frame; the whole outer boom luffs up about a
      // hinge at the waterside legs. Megamax cranes carry an extra pair of
      // forestays for their longer boom.
      apex = new THREE.Vector3(LANDSIDE_LEG_X + 2, this.suspensionHeight + 26, 0);
      for (const z of [-LEG_Z, LEG_Z]) {
        this.crane.add(strut(new THREE.Vector3(LANDSIDE_LEG_X, PORTAL_Y + 1, z), apex, megamax ? 0.85 : 0.7, steel));
        this.crane.add(strut(new THREE.Vector3(WATERSIDE_LEG_X, PORTAL_Y + 1, z), apex, megamax ? 0.75 : 0.6, steel));
      }
      const stays = megamax ? [BOOM_TIP_X - 2, WATERSIDE_LEG_X + (BOOM_TIP_X - WATERSIDE_LEG_X) * 0.62, WATERSIDE_LEG_X + (BOOM_TIP_X - WATERSIDE_LEG_X) * 0.3] : [BOOM_TIP_X - 2, 30];
      for (const z of [-GIRDER_Z, GIRDER_Z]) {
        stays.forEach((x, i) => this.crane.add(strut(apex, new THREE.Vector3(x, girderY + 1, z), i === 0 ? 0.25 : 0.22, red)));
        this.crane.add(strut(apex, new THREE.Vector3(BOOM_BACK_X + 1, girderY + 1, z), 0.3, steel));
        // Boom hinge at the waterside legs.
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1.5, 12), dark);
        pin.rotation.x = Math.PI / 2;
        pin.position.set(WATERSIDE_LEG_X + 2.5, girderY + 1.2, z);
        this.crane.add(pin);
      }
      // Boom hoist rope from the apex sheaves to the boom (lifts it clear of the ship).
      const ropeMat = mat(0x2a2a2a, 0.5, 0.8);
      for (const z of [-0.5, 0.5]) this.crane.add(strut(apex.clone().setZ(z), new THREE.Vector3(BOOM_TIP_X - 6, girderY + 1.2, z * 2), 0.06, ropeMat));
    }
    addCraneDetails(this.crane, { landX: LANDSIDE_LEG_X, waterX: WATERSIDE_LEG_X, legZ: LEG_Z, portalY: PORTAL_Y, girderY, girderZ: GIRDER_Z, boomBackX: BOOM_BACK_X, boomTipX: BOOM_TIP_X, apex }, steel, dark);
    // Machinery house at the back of the boom.
    const house = box(10, 4.5, 8, mat(lattice ? 0x8a8576 : 0xe4e2da, 0.7, 0.1));
    house.position.set(BOOM_BACK_X + 5, girderY + 3.3, 0);
    this.crane.add(house);
    const stripe = box(10.05, 0.6, 8.05, red);
    stripe.position.set(BOOM_BACK_X + 5, girderY + 4.5, 0);
    this.crane.add(stripe);

    // Trolley (rides on top of girders; sheaves at suspension height).
    const frame = box(6.5, 1.6, GIRDER_Z * 2 + 1.6, mat(hex(look.trolley), 0.55, 0.35));
    frame.position.set(0, girderY + 1.9, 0);
    this.trolley.add(frame);
    const sheaveHousing = box(3, 1.8, 3.2, dark);
    sheaveHousing.position.set(0, this.suspensionHeight + 0.6, 0);
    this.trolley.add(sheaveHousing);
    this.crane.add(this.trolley);
  }

  private buildWindsock(): THREE.Group {
    const g = new THREE.Group();
    const pole = box(0.15, 4, 0.15, mat(0x888888));
    pole.position.y = 2;
    g.add(pole);
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.5, 3, 12, 1, true), new THREE.MeshStandardMaterial({ color: 0xff6a00, side: THREE.DoubleSide }));
    sock.rotation.z = -Math.PI / 2;
    sock.position.set(1.5, 3.8, 0);
    const pivot = new THREE.Group();
    pivot.add(sock);
    pivot.name = 'sock';
    g.add(pivot);
    g.position.set(this.boomTipX - 4, this.suspensionHeight + 2.8, 0);
    return g;
  }

  private buildWorkLights(): void {
    // Floodlights under the trolley lighting the working area (spec §5.5 work lights).
    for (const x of [-2, 2]) {
      const light = new THREE.SpotLight(0xfff6e0, 0, 120, 0.55, 0.5, 2);
      light.position.set(x, this.suspensionHeight - 0.4, 0);
      light.target.position.set(x * 1.5, 0, 0);
      this.trolley.add(light, light.target);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 0.4), new THREE.MeshStandardMaterial({ color: 0x333333, emissive: 0x000000 }));
      lamp.position.copy(light.position);
      lamp.name = 'lamp';
      light.userData.lamp = lamp;
      this.trolley.add(lamp);
      this.workLights.push(light);
    }
  }

  /** Attach the simulation's environment: sky, weather, floodlights (called once by the runtime). */
  attachEnvironment(env: EnvironmentSystem): void {
    this.environment = env;
    this.envView = new EnvironmentView({ scene: this.scene, sun: this.sun, hemi: this.hemi, crane: this.crane, environment: env, groundY: 0, clearFogFar: this.clearFogFar, boomLampMount: { underside: this.suspensionHeight + 0.5, z: GIRDER_Z }, scenicMasts: this.scenicMasts });
    for (const m of this.wetSurfaces) this.envView.addWetSurface(m);
    // The crane's steelwork never changes shape: one draw per material instead of one per strut.
    this.batchStatic(this.crane);
    this.batchStatic(this.trolley);
  }

  /** Merge a container's static meshes (see staticBatching) and count the saving. */
  protected batchStatic(root: THREE.Object3D): void {
    const r = mergeStaticChildren(root);
    this.batching.before += r.before;
    this.batching.after += r.after;
  }

  /** Sun shadow map resolution (Graphics settings, applied live; on/off needs a restart). */
  setShadowQuality(mapSize: number): void {
    const shadow = this.sun.shadow;
    if (shadow.mapSize.x !== mapSize) {
      shadow.mapSize.set(mapSize, mapSize);
      shadow.needsUpdate = true;
    }
  }

  /** Accessibility: lamp colours, and whether the cab sways and the sky flashes. */
  setAccessibility(a: AccessibilitySettings): void {
    this.motion = !a.reducedMotion;
    if (!this.motion) this.cab.group.rotation.set(0, 0, 0);
    this.cab.setLampPalette(a.colorBlindSafe);
    this.spreaderParts?.setPalette(a.colorBlindSafe);
    if (this.envView) this.envView.flashScale = a.reducedMotion ? 0.12 : 1;
  }

  /**
   * The cab hangs off the trolley on short hangers, so it leans a little
   * against trolley and gantry acceleration and settles with a slow
   * oscillation; the drives add a faint buzz. Purely visual: the simulation
   * and its sensors never see it.
   */
  private updateCabMotion(state: CraneRenderState, dt: number): void {
    const m = this.sway;
    if (!this.motion || dt <= 0 || dt > 0.25) {
      m.lastTrolley = state.trolleyPosition;
      m.lastGantry = state.gantryPosition;
      return;
    }
    if (Number.isNaN(m.lastTrolley)) {
      m.lastTrolley = state.trolleyPosition;
      m.lastGantry = state.gantryPosition;
    }
    const vt = (state.trolleyPosition - m.lastTrolley) / dt;
    const vg = (state.gantryPosition - m.lastGantry) / dt;
    m.lastTrolley = state.trolleyPosition;
    m.lastGantry = state.gantryPosition;
    const k = 1 - Math.exp(-dt / 0.12);
    const at = (vt - m.vt) / dt;
    const ag = (vg - m.vg) / dt;
    m.vt += (vt - m.vt) * k;
    m.vg += (vg - m.vg) * k;
    m.at += (at - m.at) * k;
    m.ag += (ag - m.ag) * k;
    // Damped hanger pendulum, ~0.7 Hz, driven by acceleration (rad per m/s²).
    const w = 2 * Math.PI * 0.7;
    const zeta = 0.3;
    const gain = 0.012;
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      m.rollRate += (-w * w * m.roll - 2 * zeta * w * m.rollRate - gain * w * w * Math.max(-1.5, Math.min(1.5, m.at))) * h;
      m.roll += m.rollRate * h;
      m.pitchRate += (-w * w * m.pitch - 2 * zeta * w * m.pitchRate + gain * w * w * Math.max(-1.5, Math.min(1.5, m.ag))) * h;
      m.pitch += m.pitchRate * h;
    }
    m.t += dt;
    const buzz = Math.min(1, Math.abs(m.vt) / 2 + Math.abs(m.vg) / 2) * 0.0012;
    this.cab.group.rotation.z = m.roll + buzz * Math.sin(m.t * 61);
    this.cab.group.rotation.x = m.pitch + buzz * Math.sin(m.t * 47 + 1);
  }

  /** Advance the sky, weather and lights for this frame (after update, before rendering). */
  updateEnvironment(camera: THREE.Camera, windVelocity: { x: number; z: number }, dt: number): void {
    if (!this.envView || !this.environment) return;
    this.envView.update(this.environment, camera, windVelocity, dt);
    const s = this.environment.state;
    // Work lights: real candela, exposed like everything else (barely visible by day, dominant at night).
    const cd = this.environment.lighting.workLightCd;
    for (const l of this.workLights) l.intensity = this.workLightsOn ? this.envView.candela(cd) : 0;
    this.cab.setEnvironment(this.envView.darkness, s.weather.rain, dt);
  }

  setWorkLights(on: boolean): void {
    this.workLightsOn = on;
    for (const l of this.workLights) {
      if (!this.envView) l.intensity = on ? 900 : 0;
      const lamp = l.userData.lamp as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      lamp.material.emissive.setHex(on ? 0xfff2c8 : 0x000000);
      lamp.material.emissiveIntensity = on ? 2 : 0;
    }
  }

  private buildSpreaderAndRopes(config: CraneConfig): void {
    this.spreaderParts = buildSpreader(config.structure.spreaderHeight, config.spreader.alignmentAssist);
    this.spreader.add(this.spreaderParts.group);

    const ropeMat = mat(0x2a2a2a, 0.5, 0.8);
    this.sheaveOffsets.length = 0;
    this.ropeAttach.length = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.sheaveOffsets.push(new THREE.Vector3(sx * 1.1, 0, sz * 1.3));
        this.ropeAttach.push(new THREE.Vector3(sx * 0.9, config.structure.spreaderHeight / 2 + 0.9, sz * 1.4));
        const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1, 6), ropeMat);
        rope.castShadow = true;
        this.ropes.push(rope);
        this.scene.add(rope);
      }
    }
  }

  setCraneConfig(config: CraneConfig): void {
    this.suspensionHeight = config.structure.suspensionHeight;
    this.spreaderHalfHeight = config.structure.spreaderHeight / 2;
    if (this.spreaderParts) this.spreaderParts.setFlippers(config.spreader.alignmentAssist);
  }

  setContainer(c: ContainerInstance, color = '#1f5d8c'): void {
    if (this.containerMesh) {
      this.container.remove(this.containerMesh);
      this.containerMesh.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
    this.containerMesh = this.buildContainerMesh(c, color);
    this.container.add(this.containerMesh);
  }

  protected buildContainerMesh(c: ContainerInstance, color: string): THREE.Object3D {
    const { length, width, height } = c.type.dimensions;
    const tex = containerTexture(c.containerId, color);
    const side = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.3 });
    const plain = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.85), roughness: 0.6, metalness: 0.3 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), [side, side, plain, plain, plain, plain]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  resize(width: number, height: number): void {
    for (const cam of Object.values(this.cameras)) {
      cam.aspect = width / Math.max(height, 1);
      cam.updateProjectionMatrix();
    }
  }

  /** Apply an interpolated render state. Read-only with respect to the simulation. */
  update(state: CraneRenderState, input: CraneInput, windVelocity: { x: number; z: number }, cab: Omit<CabControlsState, 'hoist' | 'trolleyX' | 'trolleyY'>, dt: number): void {
    this.crane.position.z = state.gantryPosition;
    this.trolley.position.x = state.trolleyPosition;

    const c = state.containerPosition;
    const q = state.containerRotation;
    this.container.position.set(c.x, c.y, c.z);
    this.container.quaternion.set(q.x, q.y, q.z, q.w);
    const sp = state.spreaderPosition;
    const sq = state.spreaderRotation;
    this.spreader.position.set(sp.x, sp.y, sp.z);
    this.spreader.quaternion.set(sq.x, sq.y, sq.z, sq.w);
    this.spreader.updateMatrixWorld();

    const s = state.suspensionPosition;
    const top = TMP_TOP;
    const bottom = TMP_BOTTOM;
    this.ropes.forEach((rope, i) => {
      top.set(s.x, s.y, s.z).add(this.sheaveOffsets[i]);
      bottom.copy(this.ropeAttach[i]).applyMatrix4(this.spreader.matrixWorld);
      spanBetween(rope, top, bottom);
    });

    // Telescope and twistlocks; spreader status lights.
    this.spreaderParts?.update(state.spreaderLength, state.twistlockProgress, cab.lamps);

    // Joystick handles and console lamps mirror the operator's (filtered) command and the spreader.
    this.cab.updateControls({ hoist: input.hoist, trolleyX: input.trolleyHorizontal, trolleyY: input.trolleyVertical, lamps: cab.lamps }, dt);
    this.setWorkLights(cab.lamps.lights);

    // Windsock points downwind and fills with speed.
    const sock = this.windsock.getObjectByName('sock')!;
    const speed = Math.hypot(windVelocity.x, windVelocity.z);
    sock.rotation.y = Math.atan2(-windVelocity.z, windVelocity.x);
    sock.rotation.z = -(1 - Math.min(speed / 12, 1)) * 1.1;

    this.cameras.cab.rotation.set(this.cabPitch, -Math.PI / 2 + this.cabYaw, 0);
    const lean = this.cabLean * this.cabLean * (3 - 2 * this.cabLean);
    this.cameras.cab.position.lerpVectors(CAB_EYE, CAB_EYE_LEANING, lean);

    // Spreader camera: follows the spreader's position and heading, never its roll, so the view stays plumb.
    this.spreaderEuler.setFromQuaternion(this.spreader.quaternion, 'YXZ');
    const spc = this.cameras.spreader;
    spc.position.set(sp.x, sp.y + this.spreaderHalfHeight + SPREADER_CAM_HEIGHT, sp.z);
    spc.rotation.set(-Math.PI / 2, this.spreaderEuler.y - Math.PI / 2, 0);
    this.updateCabMotion(state, dt);

    const side = this.cameras.side;
    side.position.set(state.trolleyPosition - 4, 24, state.gantryPosition + 75);
    side.lookAt(state.trolleyPosition, 24, state.gantryPosition);
  }

  /**
   * Cab inspection look (drag). Past the steepest seated angle, looking
   * further down leans the operator forward over the glass floor; looking
   * back up sits them back before the view tilts up again.
   */
  lookAround(dYaw: number, dPitch: number): void {
    const v = applyCabLook({ yaw: this.cabYaw, pitch: this.cabPitch, lean: this.cabLean }, dYaw, dPitch);
    this.cabYaw = v.yaw;
    this.cabPitch = v.pitch;
    this.cabLean = v.lean;
  }

  /** Show or hide the laser guides, with this frame's beams (see LaserGuides). */
  setLasers(frame: LaserFrame | null): void {
    this.lasers.update(frame);
  }

  updateInstruments(data: InstrumentData): void {
    this.cab.updateInstruments(data);
  }

  /** Where the orbit camera should look. */
  focusPoint(state: CraneRenderState): THREE.Vector3 {
    return this.focus.set(state.containerPosition.x, state.containerPosition.y + 6, state.containerPosition.z);
  }
  private readonly focus = new THREE.Vector3();
}

interface SpreaderParts {
  group: THREE.Group;
  update(length: number, lockProgress: number, lamps: CabControlsState['lamps']): void;
  setFlippers(fitted: boolean): void;
  setPalette(safe: boolean): void;
}

/**
 * Telescopic container spreader: fixed centre section, telescoping end
 * beams, four twistlocks that visibly turn, landing-guide flippers and
 * status lights (green locked, amber landed, red unlocked).
 */
const buildSpreader = (height: number, flippersFitted: boolean): SpreaderParts => {
  const group = new THREE.Group();
  const yellow = mat(0xf0b416, 0.55, 0.35);
  const dark = mat(0x30353a, 0.5, 0.5);
  const steel = mat(0x8a9096, 0.4, 0.8);
  const halfWidth = 1.219;

  const centre = box(2.3, height, 5.2, yellow);
  group.add(centre);
  const head = box(2.0, 0.9, 3.2, dark);
  head.position.y = height / 2 + 0.45;
  group.add(head);
  // Telescopic side beams (scaled to length) and end beams carrying the twistlocks.
  const rails = [-0.95, 0.95].map((x) => {
    const r = box(0.3, height * 0.7, 1, yellow);
    r.position.x = x;
    group.add(r);
    return r;
  });
  const ends = [-1, 1].map((sz) => {
    const e = new THREE.Group();
    e.add(box(halfWidth * 2, height, 0.35, yellow));
    e.userData.side = sz;
    group.add(e);
    return e;
  });
  const locks: THREE.Object3D[] = [];
  const flippers: THREE.Object3D[] = [];
  for (const e of ends) {
    for (const sx of [-1, 1]) {
      const housing = box(0.3, height + 0.05, 0.3, dark);
      housing.position.x = sx * (halfWidth - 0.15);
      e.add(housing);
      // Twistlock head: an oblong key under the frame that turns 90° to lock.
      const lock = new THREE.Group();
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.12, 4), steel);
      cone.rotation.x = Math.PI;
      cone.position.y = -0.06;
      const key = box(0.08, 0.05, 0.18, steel);
      key.position.y = -0.03;
      lock.add(cone, key);
      lock.position.set(sx * (halfWidth - 0.13), -height / 2, e.userData.side * 0.0);
      locks.push(lock);
      e.add(lock);
      // Landing-guide flipper outside each corner.
      const pivot = new THREE.Group();
      const plate = box(0.04, 0.6, 0.4, dark);
      plate.position.y = -0.3;
      pivot.add(plate);
      pivot.position.set(sx * (halfWidth + 0.04), -height / 2 + 0.1, e.userData.side * 0.1);
      pivot.userData.sx = sx;
      flippers.push(pivot);
      e.add(pivot);
    }
  }
  // Status lights on the headblock.
  const lightMat = (c: number) => new THREE.MeshStandardMaterial({ color: c, emissive: 0x000000, roughness: 0.3 });
  const colors = { locked: lampColor('locked', false), landed: lampColor('landed', false), unlocked: lampColor('unlocked', false) };
  const lights = { locked: lightMat(colors.locked), landed: lightMat(colors.landed), unlocked: lightMat(colors.unlocked) };
  (['locked', 'landed', 'unlocked'] as const).forEach((k, i) => {
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), lights[k]);
    bulb.position.set(1.02, height / 2 + 0.6, -0.5 + i * 0.5);
    group.add(bulb);
  });

  let fitted = flippersFitted;
  const setFlippers = (f: boolean) => {
    fitted = f;
    flippers.forEach((p) => (p.visible = f));
  };
  setFlippers(flippersFitted);

  return {
    group,
    setFlippers,
    setPalette(safe) {
      for (const k of ['locked', 'landed', 'unlocked'] as const) {
        colors[k] = lampColor(k, safe);
        lights[k].color.setHex(colors[k]);
      }
    },
    update(length, lockProgress, lamps) {
      const half = length / 2;
      for (const r of rails) {
        r.scale.z = Math.max(length - 0.6, 0.1);
      }
      for (const e of ends) e.position.z = e.userData.side * (half - 0.175);
      const turn = lockProgress * (Math.PI / 2);
      for (const l of locks) l.rotation.y = turn;
      // Flippers swing down while seeking a container and stow once locked on.
      if (fitted) for (const p of flippers) p.rotation.z = (p.userData.sx as number) * (lamps.locked ? 1.4 : 0.15);
      for (const k of ['locked', 'landed', 'unlocked'] as const) {
        const on = lamps[k];
        lights[k].emissive.setHex(on ? colors[k] : 0x000000);
        lights[k].emissiveIntensity = on ? 2.5 : 0;
      }
    },
  };
};
