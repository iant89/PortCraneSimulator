import * as THREE from 'three/webgpu';
import { lampColor } from '../../engine/accessibility/accessibility';
import { CabDisplays, type InstrumentData } from './CabDisplays';

/**
 * Ship-to-shore crane operator cab (spec §4): raked front glazing, side
 * windows, glass floor for looking straight down at the spreader, operator
 * chair with armrest consoles carrying the two joysticks, physical buttons,
 * switches and status lamps, overhead instrument displays fed by live
 * simulation data, radio, interior lighting and windshield wipers.
 *
 * Local frame: +x is the direction the operator faces (toward the ship),
 * +y up, origin at the centre of the cab box. Visual only: nothing here
 * feeds back into the simulation.
 */

export const CAB_SIZE = { length: 3.4, height: 2.7, width: 2.8 } as const;

/** Operator eye position in cab coordinates (seated). */
export const CAB_EYE = new THREE.Vector3(-0.5, -0.08, 0);
/** Eye position leaning fully forward over the glass floor, a little off the centre floor beam (cab coordinates). */
export const CAB_EYE_LEANING = new THREE.Vector3(0.15, -0.6, 0.38);

const std = (color: number, roughness = 0.6, metalness = 0.2) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, shadows = false) => {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = shadows;
  m.receiveShadow = shadows;
  return m;
};

const boxAt = (parent: THREE.Object3D, size: [number, number, number], pos: [number, number, number], material: THREE.Material) => {
  const m = mesh(new THREE.BoxGeometry(...size), material);
  m.position.set(...pos);
  parent.add(m);
  return m;
};

const UP = new THREE.Vector3(0, 1, 0);
const barBetween = (parent: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, size: number, material: THREE.Material) => {
  const dir = new THREE.Vector3().subVectors(b, a);
  const m = mesh(new THREE.BoxGeometry(size, dir.length(), size), material);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(UP, dir.normalize());
  parent.add(m);
  return m;
};

/** A soft sky gradient used as the glass's reflection environment (cheap on both backends). */
const skyReflection = () => {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#e9f2fa');
  grad.addColorStop(0.45, '#a9c4da');
  grad.addColorStop(0.52, '#6f777c');
  grad.addColorStop(1, '#3d4246');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
};

/** How the cab is built (spec §19.4: each crane model has a different operator cab). */
export interface CabOptions {
  /** classic: heavy frames, small panes, steel floor; modern: raked glazing and glass floor; panoramic: thin frames, more glass. */
  style?: 'classic' | 'modern' | 'panoramic';
  shellColor?: string;
  trimColor?: string;
  instrumentation?: 0 | 1 | 2 | 3;
  /** Glass floor panel to look straight down at the spreader. */
  floorWindow?: boolean;
}

export type LampId = 'landed' | 'locked' | 'unlocked' | 'aligned' | 'estop' | 'lights' | 'wipers' | 'horn';

export interface CabControlsState {
  hoist: number;
  trolleyX: number;
  trolleyY: number;
  lamps: Record<LampId, boolean>;
}

export class OperatorCab {
  readonly group = new THREE.Group();
  readonly displays: CabDisplays;
  readonly style: NonNullable<CabOptions['style']>;
  private readonly hoistStick = new THREE.Group();
  private readonly trolleyStick = new THREE.Group();
  private readonly wipers: THREE.Object3D[] = [];
  private readonly lamps = new Map<LampId, { material: THREE.MeshStandardMaterial; on: THREE.Color }>();
  private readonly interiorLight: THREE.PointLight;
  private readonly ceilingPanel: THREE.MeshStandardMaterial;
  private wiperPhase = 0;
  private readonly rainCanvas: HTMLCanvasElement;
  private readonly rainTexture: THREE.CanvasTexture;
  private readonly rainMesh: THREE.Mesh;
  private readonly glass: THREE.MeshStandardMaterial;
  private readonly glassLen: number;
  /** Floor-window camera mount, just under the glass at its centre (cab coordinates). */
  readonly floorViewPoint: THREE.Vector3;
  private readonly glassWidth: number;
  /** Drops on the windscreen, in texture space (0..1). */
  private drops: Array<{ u: number; v: number; r: number }> = [];
  private dropSpawn = 0;
  private dropRedraw = 0;
  private dropsDirty = false;
  private lastBlade = 1.25;
  private seed = 17;
  wipersOn = false;
  lightsOn = true;

  constructor(options: CabOptions = {}) {
    const style = options.style ?? 'modern';
    this.style = style;
    this.displays = new CabDisplays(options.instrumentation ?? 2);
    const floorWindow = options.floorWindow ?? true;
    const post = style === 'classic' ? 0.14 : style === 'panoramic' ? 0.06 : 0.09;
    const { length: w, height: h, width: d } = CAB_SIZE;
    const frame = std(style === 'classic' ? 0x3b3a34 : 0x2b2f33, 0.45, 0.6);
    const shell = std(new THREE.Color(options.shellColor ?? '#e4e3dd').getHex(), 0.65, 0.15);
    const lining = std(0xc9ccce, 0.85, 0);
    const floorMat = std(0x3d4246, 0.8, 0.3);
    const glass = new THREE.MeshStandardMaterial({
      color: 0xbfd8e6,
      transparent: true,
      opacity: 0.12,
      roughness: 0.04,
      metalness: 0.9,
      envMap: skyReflection(),
      envMapIntensity: 0.6,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const floorY = -h / 2;
    const roofY = h / 2;
    // Front glazing rakes outward at the top so the operator can look forward and down.
    const frontBottomX = w / 2 - 0.15;
    const frontTopX = w / 2 + 0.25;
    const rearX = -w / 2;

    // --- Shell -----------------------------------------------------------
    const roof = boxAt(this.group, [frontTopX - rearX + 0.1, 0.14, d + 0.1], [(frontTopX + rearX) / 2, roofY + 0.07, 0], shell);
    roof.castShadow = true;
    boxAt(this.group, [frontTopX - rearX - 0.1, 0.03, d - 0.1], [(frontTopX + rearX) / 2, roofY - 0.02, 0], lining);
    boxAt(this.group, [0.12, h, d], [rearX, 0, 0], shell);
    // Exterior trim stripe.
    boxAt(this.group, [frontTopX - rearX + 0.12, 0.12, d + 0.12], [(frontTopX + rearX) / 2, roofY - 0.05, 0], std(new THREE.Color(options.trimColor ?? '#c23b2a').getHex(), 0.6, 0.3));

    // Floor: solid steel deck at the back, glass floor at the front.
    const solidDepth = style === 'panoramic' ? 0.75 : 1.05;
    boxAt(this.group, [solidDepth, 0.08, d], [rearX + solidDepth / 2, floorY, 0], floorMat);
    const glassLen = frontBottomX - (rearX + solidDepth);
    if (floorWindow) {
      const glassFloor = mesh(new THREE.BoxGeometry(glassLen, 0.03, d - 0.1), glass);
      glassFloor.position.set(rearX + solidDepth + glassLen / 2, floorY, 0);
      this.group.add(glassFloor);
    } else {
      // Old cab: chequer-plate floor with one small inspection pane by the operator's feet.
      const pane = 0.55;
      const fx = rearX + solidDepth + glassLen / 2;
      boxAt(this.group, [glassLen, 0.08, (d - pane) / 2], [fx, floorY, -(d + pane) / 4], floorMat);
      boxAt(this.group, [glassLen, 0.08, (d - pane) / 2], [fx, floorY, (d + pane) / 4], floorMat);
      boxAt(this.group, [glassLen - pane, 0.08, pane], [fx + pane / 2, floorY, 0], floorMat);
      const small = mesh(new THREE.BoxGeometry(pane, 0.03, pane), glass);
      small.position.set(rearX + solidDepth + pane / 2, floorY, 0);
      this.group.add(small);
    }
    this.floorViewPoint = new THREE.Vector3(floorWindow ? rearX + solidDepth + glassLen / 2 : rearX + solidDepth + 0.275, floorY - 0.08, 0);
    // Floor frame and kick rail around the glass floor.
    for (const z of [-d / 2 + 0.05, 0, d / 2 - 0.05]) boxAt(this.group, [glassLen, 0.07, 0.06], [rearX + solidDepth + glassLen / 2, floorY, z], frame);
    boxAt(this.group, [0.06, 0.07, d], [rearX + solidDepth, floorY, 0], frame);
    boxAt(this.group, [0.04, 0.04, d - 0.3], [rearX + solidDepth + 0.05, floorY + 0.12, 0], std(0xf2c400, 0.5, 0.3));

    // Corner posts and window frames.
    const corners = [-d / 2, d / 2];
    for (const z of corners) {
      barBetween(this.group, new THREE.Vector3(frontBottomX, floorY, z), new THREE.Vector3(frontTopX, roofY, z), post, frame);
      barBetween(this.group, new THREE.Vector3(rearX, floorY, z), new THREE.Vector3(rearX, roofY, z), post, frame);
      if (style === 'classic') {
        // Small-pane glazing: an extra transom and a mid post on each side.
        barBetween(this.group, new THREE.Vector3(rearX, floorY + 1.65, z), new THREE.Vector3(frontBottomX + 0.2, floorY + 1.65, z), 0.06, frame);
        barBetween(this.group, new THREE.Vector3((rearX + frontBottomX) / 2, floorY, z), new THREE.Vector3((rearX + frontBottomX) / 2, roofY, z), 0.08, frame);
      }
      // Sill and header rails along each side.
      barBetween(this.group, new THREE.Vector3(rearX, floorY + 0.02, z), new THREE.Vector3(frontBottomX, floorY + 0.02, z), 0.08, frame);
      barBetween(this.group, new THREE.Vector3(rearX, roofY - 0.05, z), new THREE.Vector3(frontTopX, roofY - 0.05, z), 0.08, frame);
      // Side window mid rail.
      barBetween(this.group, new THREE.Vector3(rearX, floorY + 0.95, z), new THREE.Vector3(frontBottomX + 0.15, floorY + 0.95, z), 0.05, frame);
    }
    if (style === 'classic') {
      // Divided windscreen: two more mullions and a transom.
      for (const z of [-d / 4, d / 4]) barBetween(this.group, new THREE.Vector3(frontBottomX, floorY, z), new THREE.Vector3(frontTopX, roofY, z), 0.06, frame);
      barBetween(this.group, new THREE.Vector3(frontBottomX + 0.16, floorY + 1.45, -d / 2), new THREE.Vector3(frontBottomX + 0.16, floorY + 1.45, d / 2), 0.06, frame);
    }
    // Front mullion and lower rail.
    barBetween(this.group, new THREE.Vector3(frontBottomX, floorY, 0), new THREE.Vector3(frontTopX, roofY, 0), 0.06, frame);
    barBetween(this.group, new THREE.Vector3(frontBottomX + 0.06, floorY + 0.55, -d / 2), new THREE.Vector3(frontBottomX + 0.06, floorY + 0.55, d / 2), 0.05, frame);

    // Glazing: raked front, trapezoidal sides.
    const frontGlassLen = Math.hypot(frontTopX - frontBottomX, h);
    const front = mesh(new THREE.PlaneGeometry(d, frontGlassLen), glass);
    front.position.set((frontTopX + frontBottomX) / 2, 0, 0);
    front.rotation.set(0, -Math.PI / 2, 0);
    front.rotateX(-Math.atan2(frontTopX - frontBottomX, h));
    this.group.add(front);
    // Raindrops on the outside of the windscreen (cleared by the wipers).
    this.rainCanvas = document.createElement('canvas');
    this.rainCanvas.width = 256;
    this.rainCanvas.height = 256;
    this.rainTexture = new THREE.CanvasTexture(this.rainCanvas);
    this.rainTexture.colorSpace = THREE.SRGBColorSpace;
    const drops = new THREE.Mesh(
      new THREE.PlaneGeometry(d, frontGlassLen),
      new THREE.MeshStandardMaterial({ map: this.rainTexture, transparent: true, depthWrite: false, roughness: 0.1, metalness: 0, side: THREE.DoubleSide }),
    );
    drops.quaternion.copy(front.quaternion);
    drops.position.copy(front.position).add(new THREE.Vector3(0, 0, 1).applyQuaternion(front.quaternion).multiplyScalar(-0.012));
    drops.renderOrder = 5;
    drops.visible = false;
    this.rainMesh = drops;
    this.group.add(drops);
    this.glass = glass;
    this.glassLen = frontGlassLen;
    this.glassWidth = d;
    const sideShape = new THREE.Shape();
    sideShape.moveTo(rearX, floorY);
    sideShape.lineTo(frontBottomX, floorY);
    sideShape.lineTo(frontTopX, roofY);
    sideShape.lineTo(rearX, roofY);
    sideShape.closePath();
    for (const z of corners) {
      const side = mesh(new THREE.ShapeGeometry(sideShape), glass);
      side.position.z = z;
      this.group.add(side);
    }

    // --- Rear wall equipment ----------------------------------------------
    // Door with window and handle.
    boxAt(this.group, [0.03, 2.0, 0.85], [rearX + 0.07, floorY + 1.02, -0.85], std(0xd5d4ce, 0.6, 0.2));
    boxAt(this.group, [0.035, 0.5, 0.5], [rearX + 0.075, floorY + 1.55, -0.85], glass);
    boxAt(this.group, [0.06, 0.03, 0.14], [rearX + 0.11, floorY + 1.0, -0.55], std(0x999999, 0.3, 0.9));
    // Air conditioning unit.
    boxAt(this.group, [0.3, 0.45, 0.8], [rearX + 0.2, roofY - 0.35, 0.75], std(0xf0f0ec, 0.7, 0.1));
    for (let i = 0; i < 5; i++) boxAt(this.group, [0.01, 0.02, 0.7], [rearX + 0.355, roofY - 0.5 + i * 0.06, 0.75], std(0x777777));
    // Radio set with handset.
    const radio = new THREE.Group();
    boxAt(radio, [0.16, 0.22, 0.34], [0, 0, 0], std(0x1c1f22, 0.5, 0.4));
    const radioScreen = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, emissive: 0x3cff8a, emissiveIntensity: 0.6 });
    boxAt(radio, [0.01, 0.05, 0.18], [0.085, 0.05, -0.04], radioScreen);
    for (let i = 0; i < 3; i++) {
      const knob = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.025, 12), std(0x555555, 0.4, 0.6));
      knob.rotation.z = Math.PI / 2;
      knob.position.set(0.09, -0.05, -0.1 + i * 0.07);
      radio.add(knob);
    }
    const handset = mesh(new THREE.CapsuleGeometry(0.025, 0.14, 4, 8), std(0x111111, 0.5, 0.2));
    handset.position.set(0.05, -0.02, 0.24);
    radio.add(handset);
    const antenna = mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.25, 6), std(0x222222));
    antenna.position.set(0, 0.23, 0.12);
    radio.add(antenna);
    radio.position.set(rearX + 0.16, floorY + 1.25, 0.85);
    this.group.add(radio);
    // Fire extinguisher.
    const ext = mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.45, 12), std(0xc0221a, 0.4, 0.3));
    ext.position.set(rearX + 0.15, floorY + 0.3, 1.15);
    this.group.add(ext);

    // --- Operator chair ---------------------------------------------------
    const chairX = -0.95;
    const chair = new THREE.Group();
    const upholstery = std(0x26292c, 0.9, 0.05);
    const pedestal = mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.38, 14), std(0x4a4f54, 0.4, 0.7));
    pedestal.position.y = floorY + 0.23;
    chair.add(pedestal);
    boxAt(chair, [0.6, 0.06, 0.6], [0, floorY + 0.05, 0], std(0x4a4f54, 0.4, 0.7));
    const seat = boxAt(chair, [0.55, 0.12, 0.52], [0, floorY + 0.47, 0], upholstery);
    seat.castShadow = false;
    const back = boxAt(chair, [0.12, 0.72, 0.5], [-0.27, floorY + 0.88, 0], upholstery);
    back.rotation.z = 0.12;
    const headrest = boxAt(chair, [0.1, 0.2, 0.3], [-0.33, floorY + 1.34, 0], upholstery);
    headrest.rotation.z = 0.12;
    this.group.add(chair);
    chair.position.x = chairX;

    // Armrest consoles: joystick one (hoist) left, joystick two (trolley) right.
    const consoleMat = std(0x3f454b, 0.55, 0.35);
    const faceMat = std(0x1d2124, 0.5, 0.3);
    const buildConsole = (z: number, stick: THREE.Group, buttons: Array<{ id?: LampId; color: number; x: number; zOff: number; kind?: 'mushroom' | 'switch' }>) => {
      const c = new THREE.Group();
      boxAt(c, [0.62, 0.42, 0.2], [0, -0.21, 0], consoleMat);
      const top = boxAt(c, [0.6, 0.04, 0.22], [0.02, 0.0, 0], faceMat);
      top.rotation.z = -0.08;
      boxAt(c, [0.3, 0.06, 0.16], [-0.18, 0.04, 0], std(0x2a2d30, 0.9, 0)); // arm pad
      stick.position.set(0.12, 0.03, 0);
      const gaiter = mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.04, 12), std(0x111111, 0.9, 0));
      gaiter.position.y = 0.02;
      const shaft = mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.13, 10), std(0x222222, 0.4, 0.5));
      shaft.position.y = 0.08;
      const grip = mesh(new THREE.CapsuleGeometry(0.028, 0.08, 4, 10), std(0x151515, 0.7, 0.1));
      grip.position.y = 0.18;
      const thumb = mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.012, 8), std(0xd23a1e, 0.4, 0.1));
      thumb.position.set(0.0, 0.245, 0);
      stick.add(gaiter, shaft, grip, thumb);
      c.add(stick);
      for (const b of buttons) {
        const lampMat = new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.35, metalness: 0.1, emissive: 0x000000 });
        if (b.kind === 'switch') {
          const base = boxAt(c, [0.04, 0.012, 0.03], [b.x, 0.03, b.zOff], std(0x777777, 0.4, 0.8));
          base.castShadow = false;
          const lever = mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.04, 6), std(0xcccccc, 0.3, 0.9));
          lever.position.set(b.x, 0.05, b.zOff);
          lever.rotation.z = -0.4;
          c.add(lever);
        } else {
          const r = b.kind === 'mushroom' ? 0.026 : 0.013;
          const btn = mesh(new THREE.CylinderGeometry(r, r, b.kind === 'mushroom' ? 0.02 : 0.012, 16), lampMat);
          btn.position.set(b.x, 0.032, b.zOff);
          c.add(btn);
        }
        if (b.id) this.lamps.set(b.id, { material: lampMat, on: new THREE.Color(b.color) });
      }
      c.position.set(chairX + 0.08, floorY + 0.68, z);
      this.group.add(c);
    };
    buildConsole(-0.52, this.hoistStick, [
      { id: 'locked', color: 0x2ee86b, x: -0.08, zOff: -0.05 },
      { id: 'unlocked', color: 0xff3b2a, x: -0.08, zOff: 0.0 },
      { id: 'landed', color: 0xffb020, x: -0.08, zOff: 0.05 },
      { id: 'aligned', color: 0x3aa0ff, x: -0.02, zOff: 0.05 },
      { color: 0x888888, x: -0.02, zOff: -0.05, kind: 'switch' },
      { color: 0x888888, x: -0.02, zOff: 0.0, kind: 'switch' },
    ]);
    buildConsole(0.52, this.trolleyStick, [
      { id: 'estop', color: 0xe0201a, x: -0.08, zOff: 0.0, kind: 'mushroom' },
      { id: 'horn', color: 0xf2f2f2, x: -0.02, zOff: -0.05 },
      { id: 'lights', color: 0xfff1b0, x: -0.02, zOff: 0.0 },
      { id: 'wipers', color: 0x8fd0ff, x: -0.02, zOff: 0.05 },
    ]);

    // Front desk under the windscreen with switch bank.
    const desk = new THREE.Group();
    boxAt(desk, [0.35, 0.12, d - 0.4], [0, 0, 0], consoleMat);
    const deskFace = boxAt(desk, [0.36, 0.02, d - 0.42], [0.0, 0.07, 0], faceMat);
    deskFace.rotation.z = 0.25;
    for (let i = 0; i < 10; i++) {
      const lever = mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.05, 6), std(0xd0d0d0, 0.3, 0.9));
      lever.position.set(-0.03, 0.1, -0.9 + i * 0.2);
      lever.rotation.z = i % 3 === 0 ? 0.5 : -0.5;
      desk.add(lever);
    }
    desk.position.set(frontBottomX - 0.25, floorY + 0.5, 0);
    this.group.add(desk);

    // --- Instrument displays (live simulation data) ------------------------
    const screenFrame = std(0x111315, 0.5, 0.4);
    const addScreen = (texture: THREE.Texture, pos: THREE.Vector3, yaw: number, pitch: number, wPx: number, hPx: number, scale: number) => {
      const g = new THREE.Group();
      const sw = wPx * scale;
      const sh = hPx * scale;
      boxAt(g, [0.04, sh + 0.04, sw + 0.04], [0.022, 0, 0], screenFrame);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
      // The plane faces +z; turn it to face −x, toward the seated operator.
      screen.rotation.y = -Math.PI / 2;
      g.add(screen);
      g.position.copy(pos);
      g.rotation.order = 'YZX';
      g.rotation.y = yaw;
      g.rotation.z = pitch;
      this.group.add(g);
      // Mounting arm to the roof.
      barBetween(this.group, pos.clone().add(new THREE.Vector3(0.05, sh / 2, 0)), new THREE.Vector3(pos.x + 0.05, roofY, pos.z), 0.03, screenFrame);
    };
    const t = this.displays.textures;
    addScreen(t.main, new THREE.Vector3(frontBottomX - 0.05, roofY - 0.55, -0.72), 0.35, 0.3, 512, 320, 0.0011);
    addScreen(t.spreader, new THREE.Vector3(frontBottomX - 0.05, roofY - 0.55, 0.72), -0.35, 0.3, 512, 320, 0.0011);

    // --- Windshield wipers --------------------------------------------------
    const wiperMat = std(0x141414, 0.6, 0.3);
    for (const z of [-0.7, 0.7]) {
      const pivot = new THREE.Group();
      const arm = mesh(new THREE.BoxGeometry(0.012, 1.0, 0.02), wiperMat);
      arm.position.y = 0.5;
      const blade = mesh(new THREE.BoxGeometry(0.015, 0.9, 0.035), wiperMat);
      blade.position.set(0.01, 0.55, 0);
      pivot.add(arm, blade);
      // Sit just outside the raked front glass, pivoting at the bottom.
      pivot.position.set(frontBottomX + 0.06, floorY + 0.6, z);
      pivot.rotation.order = 'ZXY';
      pivot.rotation.z = -Math.atan2(frontTopX - frontBottomX, h);
      pivot.userData.restAngle = 1.25;
      pivot.rotation.x = 1.25;
      this.wipers.push(pivot);
      this.group.add(pivot);
    }

    // --- Interior lighting --------------------------------------------------
    this.ceilingPanel = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4e0, emissiveIntensity: 0.8 });
    boxAt(this.group, [0.8, 0.02, 0.4], [-0.6, roofY - 0.04, 0], this.ceilingPanel);
    this.interiorLight = new THREE.PointLight(0xfff1dc, 1.4, 4.5, 2);
    this.interiorLight.position.set(-0.6, roofY - 0.2, 0);
    this.group.add(this.interiorLight);
  }

  /** Colour-blind-safe lamp colours (accessibility setting); the console's layout and labels are unchanged. */
  setLampPalette(safe: boolean): void {
    for (const role of ['locked', 'unlocked', 'landed', 'aligned'] as const) {
      const lamp = this.lamps.get(role);
      if (!lamp) continue;
      lamp.on.setHex(lampColor(role, safe));
      lamp.material.color.setHex(lampColor(role, safe));
    }
  }

  /** Mirror the operator's filtered commands on the physical joysticks and lamps. */
  updateControls(c: CabControlsState, dt: number): void {
    this.hoistStick.rotation.z = -c.hoist * 0.35;
    this.trolleyStick.rotation.z = -c.trolleyY * 0.35;
    this.trolleyStick.rotation.x = c.trolleyX * 0.35;
    for (const [id, lamp] of this.lamps) {
      const on = c.lamps[id];
      if (on) lamp.material.emissive.copy(lamp.on);
      else lamp.material.emissive.setRGB(0, 0, 0);
      lamp.material.emissiveIntensity = on ? 1.6 : 0;
    }
    this.setLights(c.lamps.lights);
    this.wipersOn = c.lamps.wipers;

    // Wipers sweep while switched on and park when switched off.
    const rate = 3.2;
    if (this.wipersOn) this.wiperPhase += dt * rate;
    else if (this.wiperPhase > 0) {
      const next = this.wiperPhase + dt * rate;
      const cycle = Math.PI * 2;
      this.wiperPhase = Math.floor(next / cycle) > Math.floor(this.wiperPhase / cycle) ? 0 : next;
    }
    const sweep = (1 - Math.cos(this.wiperPhase)) / 2; // 0 parked … 1 fully swept
    this.wipers.forEach((w) => {
      const rest = w.userData.restAngle as number;
      w.rotation.x = rest - sweep * 2.5;
    });
  }

  /**
   * Weather on the glass: raindrops gather on the windscreen in rain and the
   * wipers sweep them off; the sky reflection fades at night.
   */
  setEnvironment(darkness: number, rain: number, dt: number): void {
    this.glass.envMapIntensity = 0.6 * (1 - 0.92 * darkness);
    // Night: dimmed console and ceiling lighting even with the main cab light off.
    if (!this.lightsOn) {
      this.interiorLight.intensity = 0.5 * darkness;
      this.ceilingPanel.emissiveIntensity = 0.2 * darkness;
    }
    const rnd = () => ((this.seed = (this.seed * 16807) % 2147483647) / 2147483647);
    if (rain > 0.02) {
      this.dropSpawn += dt * rain * 70;
      while (this.dropSpawn >= 1) {
        this.dropSpawn--;
        if (this.drops.length >= 260) this.drops.splice(Math.floor(rnd() * this.drops.length), 1);
        this.drops.push({ u: rnd(), v: rnd(), r: 1.2 + rnd() * rnd() * 4.5 });
        this.dropsDirty = true;
      }
    }
    // Wiper blades clear the arc they sweep through since the last frame.
    const blade = this.wipers[0]?.rotation.x ?? 1.25;
    if (Math.abs(blade - this.lastBlade) > 1e-4 && this.drops.length) {
      const lo = Math.min(blade, this.lastBlade);
      const hi = Math.max(blade, this.lastBlade);
      const pv = 1 - 0.6 / this.glassLen;
      const reachV = 1.05 / this.glassLen;
      const before = this.drops.length;
      this.drops = this.drops.filter((d) => {
        for (const z of [-0.7, 0.7]) {
          const pu = 0.5 + z / this.glassWidth;
          const du = ((d.u - pu) * this.glassWidth) / this.glassLen;
          const dv = pv - d.v;
          if (Math.hypot(du, dv) > reachV * 1.02 || dv < -0.02) continue;
          const a = Math.atan2(du, dv);
          if ((a >= lo - 0.08 && a <= hi + 0.08) || (-a >= lo - 0.08 && -a <= hi + 0.08)) return false;
        }
        return true;
      });
      if (this.drops.length !== before) this.dropsDirty = true;
    }
    this.lastBlade = blade;
    // Slowly run off and evaporate when it stops raining.
    if (rain <= 0.02 && this.drops.length && rnd() < dt * 2) {
      this.drops.shift();
      this.dropsDirty = true;
    }
    this.dropRedraw += dt;
    if (this.dropsDirty && this.dropRedraw > 0.1) {
      this.dropRedraw = 0;
      this.dropsDirty = false;
      const g = this.rainCanvas.getContext('2d')!;
      g.clearRect(0, 0, 256, 256);
      for (const d of this.drops) {
        const x = d.u * 256;
        const y = d.v * 256;
        g.fillStyle = 'rgba(210,225,235,0.32)';
        g.beginPath();
        g.ellipse(x, y, d.r, d.r * 1.25, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(255,255,255,0.55)';
        g.fillRect(x - d.r * 0.35, y - d.r * 0.5, Math.max(1, d.r * 0.35), Math.max(1, d.r * 0.35));
      }
      this.rainTexture.needsUpdate = true;
    }
    this.rainMesh.visible = this.drops.length > 0;
  }

  setLights(on: boolean): void {
    if (on === this.lightsOn) return;
    this.lightsOn = on;
    this.interiorLight.intensity = on ? 1.4 : 0;
    this.ceilingPanel.emissiveIntensity = on ? 0.8 : 0;
  }

  updateInstruments(data: InstrumentData): void {
    this.displays.draw(data);
  }

  /** Joystick handles in cab space, for camera framing. */
  get eye(): THREE.Vector3 {
    return CAB_EYE.clone();
  }
}
