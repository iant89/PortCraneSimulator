import * as THREE from 'three/webgpu';
import type { CraneRenderState } from '../../gameplay/simulation/CraneSimulation';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import type { CraneInput } from '../../gameplay/input/CraneInput';

/**
 * Visual representation of the sandbox. It only reads interpolated render
 * state; nothing here is ever fed back into the simulation (spec §2, §21).
 */

const LANDSIDE_LEG_X = -15;
const WATERSIDE_LEG_X = 15;
const LEG_Z = 9;
const PORTAL_Y = 40;
const BOOM_BACK_X = -27;
const BOOM_TIP_X = 58;
const GIRDER_Z = 2.4;

const mat = (color: number, roughness = 0.7, metalness = 0.2) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

const box = (w: number, h: number, d: number, material: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
};

const UP = new THREE.Vector3(0, 1, 0);

/** Position and orient a unit-height cylinder so it spans a → b. */
const spanBetween = (mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3) => {
  const dir = new THREE.Vector3().subVectors(b, a);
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

const containerTexture = (label: string, color: string) => {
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

export type CameraMode = 'cab' | 'orbit' | 'side';

export class SandboxScene {
  readonly scene = new THREE.Scene();
  readonly cameras: Record<CameraMode, THREE.PerspectiveCamera>;
  private readonly crane = new THREE.Group();
  private readonly trolley = new THREE.Group();
  private readonly cab = new THREE.Group();
  private readonly spreader = new THREE.Group();
  private readonly container = new THREE.Group();
  private containerMesh?: THREE.Mesh;
  private spreaderBeam?: THREE.Mesh;
  private readonly ropes: THREE.Mesh[] = [];
  private readonly sheaveOffsets: THREE.Vector3[] = [];
  private readonly ropeAttach: THREE.Vector3[] = [];
  private readonly hoistStick: THREE.Object3D;
  private readonly trolleyStick: THREE.Object3D;
  private readonly windsock: THREE.Group;
  private readonly sun: THREE.DirectionalLight;
  private suspensionHeight: number;
  /** Cab-camera look offsets controlled by the inspection drag (radians). */
  cabYaw = 0.3;
  cabPitch = -1.32;

  constructor(config: CraneConfig, containerInstance: ContainerInstance) {
    this.suspensionHeight = config.structure.suspensionHeight;

    this.scene.background = new THREE.Color(0x9fb8cc);
    this.scene.fog = new THREE.Fog(0x9fb8cc, 180, 650);

    const hemi = new THREE.HemisphereLight(0xdfe9f3, 0x4a4a44, 1.4);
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

    this.buildGround();
    this.buildCrane();
    this.windsock = this.buildWindsock();
    this.crane.add(this.windsock);
    this.scene.add(this.crane);

    const cabParts = this.buildCab();
    this.hoistStick = cabParts.hoistStick;
    this.trolleyStick = cabParts.trolleyStick;

    this.buildSpreaderAndRopes(config);
    this.setContainer(containerInstance);
    this.scene.add(this.spreader, this.container);

    const aspect = 16 / 9;
    this.cameras = {
      cab: new THREE.PerspectiveCamera(78, aspect, 0.05, 1500),
      orbit: new THREE.PerspectiveCamera(50, aspect, 0.5, 2000),
      side: new THREE.PerspectiveCamera(40, aspect, 0.5, 2000),
    };
    this.cameras.orbit.position.set(-55, 45, 75);
    this.cab.add(this.cameras.cab);
    this.cameras.cab.position.set(-0.4, 0.45, 0);
    this.cameras.cab.rotation.order = 'YXZ';
  }

  private buildGround(): void {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), mat(0x7a7b78, 0.95, 0));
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
    const steel = mat(0xd9dde0, 0.55, 0.35);
    const red = mat(0xc23b2a, 0.6, 0.3);
    const dark = mat(0x3a3f44, 0.6, 0.4);

    // Legs and sill beams.
    for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
      for (const z of [-LEG_Z, LEG_Z]) {
        const leg = box(1.6, PORTAL_Y, 1.6, steel);
        leg.position.set(x, PORTAL_Y / 2, z);
        this.crane.add(leg);
        const bogie = box(2.2, 1.4, 6, dark);
        bogie.position.set(x, 0.7, z);
        this.crane.add(bogie);
      }
      const portal = box(1.8, 2.4, LEG_Z * 2 + 1.6, steel);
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
    // Boom girders (trolley runs on these).
    const girderY = this.suspensionHeight + 1.6;
    for (const z of [-GIRDER_Z, GIRDER_Z]) {
      const g = box(BOOM_TIP_X - BOOM_BACK_X, 2.2, 1.0, steel);
      g.position.set((BOOM_TIP_X + BOOM_BACK_X) / 2, girderY, z);
      this.crane.add(g);
    }
    // Boom supports from portal to girders.
    for (const x of [LANDSIDE_LEG_X, WATERSIDE_LEG_X]) {
      for (const z of [-LEG_Z, LEG_Z]) {
        this.crane.add(strut(new THREE.Vector3(x, PORTAL_Y + 1, z), new THREE.Vector3(x, girderY, Math.sign(z) * GIRDER_Z), 0.45, steel));
      }
    }
    // A-frame apex, forestays and backstays.
    const apex = new THREE.Vector3(LANDSIDE_LEG_X + 2, 72, 0);
    for (const z of [-LEG_Z, LEG_Z]) {
      this.crane.add(strut(new THREE.Vector3(LANDSIDE_LEG_X, PORTAL_Y + 1, z), apex, 0.7, steel));
      this.crane.add(strut(new THREE.Vector3(WATERSIDE_LEG_X, PORTAL_Y + 1, z), apex, 0.6, steel));
    }
    for (const z of [-GIRDER_Z, GIRDER_Z]) {
      this.crane.add(strut(apex, new THREE.Vector3(BOOM_TIP_X - 2, girderY + 1, z), 0.25, red));
      this.crane.add(strut(apex, new THREE.Vector3(30, girderY + 1, z), 0.22, red));
      this.crane.add(strut(apex, new THREE.Vector3(BOOM_BACK_X + 1, girderY + 1, z), 0.3, steel));
    }
    // Machinery house at the back of the boom.
    const house = box(10, 4.5, 8, mat(0xe4e2da, 0.7, 0.1));
    house.position.set(BOOM_BACK_X + 5, girderY + 3.3, 0);
    this.crane.add(house);
    const stripe = box(10.05, 0.6, 8.05, red);
    stripe.position.set(BOOM_BACK_X + 5, girderY + 4.5, 0);
    this.crane.add(stripe);

    // Trolley (rides on top of girders; sheaves at suspension height).
    const frame = box(6.5, 1.6, GIRDER_Z * 2 + 1.6, mat(0x3d5f86, 0.55, 0.35));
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
    g.position.set(BOOM_TIP_X - 4, this.suspensionHeight + 2.8, 0);
    return g;
  }

  private buildCab(): { hoistStick: THREE.Object3D; trolleyStick: THREE.Object3D } {
    const frameMat = mat(0x2d3135, 0.5, 0.5);
    const glass = new THREE.MeshStandardMaterial({ color: 0x9fc4d8, transparent: true, opacity: 0.14, roughness: 0.05, metalness: 0.1, depthWrite: false });
    const w = 3.2; // along x (facing direction)
    const h = 2.6;
    const d = 2.6;
    // Roof and rear wall (solid), floor: rear half solid, front half glass.
    const roof = box(w, 0.12, d, mat(0xe1e1dc, 0.6, 0.2));
    roof.position.y = h / 2;
    const rear = box(0.12, h, d, mat(0xe1e1dc, 0.6, 0.2));
    rear.position.x = -w / 2;
    // STS cabs have a glass floor so the operator can look straight down at the spreader.
    const solidDepth = 0.5;
    const floorSolid = box(solidDepth, 0.1, d, mat(0x4b4f54));
    floorSolid.position.set(-w / 2 + solidDepth / 2, -h / 2, 0);
    const floorGlass = new THREE.Mesh(new THREE.BoxGeometry(w - solidDepth, 0.04, d), glass);
    floorGlass.position.set(solidDepth / 2, -h / 2, 0);
    const floorFrame = box(0.08, 0.08, d, frameMat);
    floorFrame.position.set(0.2, -h / 2, 0);
    this.cab.add(floorFrame);
    this.cab.add(roof, rear, floorSolid, floorGlass);
    for (const [x, z] of [
      [w / 2, d / 2],
      [w / 2, -d / 2],
      [-w / 2, d / 2],
      [-w / 2, -d / 2],
    ]) {
      const post = box(0.1, h, 0.1, frameMat);
      post.position.set(x, 0, z);
      this.cab.add(post);
    }
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.03, h, d), glass);
    front.position.x = w / 2;
    const sideA = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), glass);
    sideA.position.z = d / 2;
    const sideB = sideA.clone();
    sideB.position.z = -d / 2;
    this.cab.add(front, sideA, sideB);
    // Seat and consoles with the two joysticks.
    const seat = box(0.6, 0.5, 0.6, mat(0x222222));
    seat.position.set(-1.15, -h / 2 + 0.35, 0);
    this.cab.add(seat);
    const makeConsole = (z: number) => {
      const c = box(0.7, 0.6, 0.32, mat(0x50565c));
      c.position.set(-0.45, -h / 2 + 0.35, z);
      this.cab.add(c);
      const stickPivot = new THREE.Group();
      stickPivot.position.set(-0.3, -h / 2 + 0.66, z);
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.28, 10), mat(0x111111, 0.4, 0.3));
      stick.position.y = 0.14;
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), mat(0xd23a1e, 0.4, 0.1));
      knob.position.y = 0.3;
      stickPivot.add(stick, knob);
      this.cab.add(stickPivot);
      return stickPivot;
    };
    // Joystick one (hoist) on the left hand, joystick two (trolley) on the right.
    const hoistStick = makeConsole(-0.85);
    const trolleyStick = makeConsole(0.85);
    // Instrument panel under the front window.
    const panel = box(0.5, 0.25, 0.45, mat(0x1b1e21, 0.4, 0.2));
    panel.position.set(w / 2 - 0.35, -h / 2 + 0.2, -d / 2 + 0.3);
    this.cab.add(panel);
    // Cab hangs off the trolley on the +z side.
    this.cab.position.set(1.0, this.suspensionHeight - 2.2, GIRDER_Z + 1.0);
    this.trolley.add(this.cab);
    return { hoistStick, trolleyStick };
  }

  private buildSpreaderAndRopes(config: CraneConfig): void {
    const yellow = mat(0xf0b416, 0.55, 0.35);
    const beam = box(2.4, config.structure.spreaderHeight, 12.2, yellow);
    this.spreaderBeam = beam;
    this.spreader.add(beam);
    const head = box(2.0, 0.9, 3.2, mat(0x30353a, 0.5, 0.5));
    head.position.y = config.structure.spreaderHeight / 2 + 0.45;
    this.spreader.add(head);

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
  }

  setContainer(c: ContainerInstance): void {
    if (this.containerMesh) {
      this.container.remove(this.containerMesh);
      this.containerMesh.geometry.dispose();
    }
    const { length, width, height } = c.type.dimensions;
    const tex = containerTexture(c.containerId, '#1f5d8c');
    const side = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.3 });
    const plain = new THREE.MeshStandardMaterial({ color: 0x1a4f78, roughness: 0.6, metalness: 0.3 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), [side, side, plain, plain, plain, plain]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.containerMesh = mesh;
    this.container.add(mesh);
    if (this.spreaderBeam) this.spreaderBeam.scale.z = length / 12.2;
  }

  resize(width: number, height: number): void {
    for (const cam of Object.values(this.cameras)) {
      cam.aspect = width / Math.max(height, 1);
      cam.updateProjectionMatrix();
    }
  }

  /** Apply an interpolated render state. Read-only with respect to the simulation. */
  update(state: CraneRenderState, input: CraneInput, windVelocity: { x: number; z: number }): void {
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
    const top = new THREE.Vector3();
    const bottom = new THREE.Vector3();
    this.ropes.forEach((rope, i) => {
      top.set(s.x, s.y, s.z).add(this.sheaveOffsets[i]);
      bottom.copy(this.ropeAttach[i]).applyMatrix4(this.spreader.matrixWorld);
      spanBetween(rope, top, bottom);
    });

    // Joystick handles mirror the operator's (filtered) command.
    this.hoistStick.rotation.z = -input.hoist * 0.35;
    this.trolleyStick.rotation.z = -input.trolleyVertical * 0.35;
    this.trolleyStick.rotation.x = input.trolleyHorizontal * 0.35;

    // Windsock points downwind and fills with speed.
    const sock = this.windsock.getObjectByName('sock')!;
    const speed = Math.hypot(windVelocity.x, windVelocity.z);
    sock.rotation.y = Math.atan2(-windVelocity.z, windVelocity.x);
    sock.rotation.z = -(1 - Math.min(speed / 12, 1)) * 1.1;

    this.cameras.cab.rotation.set(this.cabPitch, -Math.PI / 2 + this.cabYaw, 0);

    const side = this.cameras.side;
    side.position.set(state.trolleyPosition - 4, 24, state.gantryPosition + 75);
    side.lookAt(state.trolleyPosition, 24, state.gantryPosition);
  }

  /** Where the orbit camera should look. */
  focusPoint(state: CraneRenderState): THREE.Vector3 {
    return new THREE.Vector3(state.containerPosition.x, state.containerPosition.y + 6, state.containerPosition.z);
  }
}
