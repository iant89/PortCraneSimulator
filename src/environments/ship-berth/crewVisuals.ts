import * as THREE from 'three/webgpu';
import type { CrewMember, CrewSignal } from '../../gameplay/crew/GroundCrewSystem';
import type { LashingSystem, Restraint } from '../../gameplay/lashing/LashingSystem';
import type { HatchCoverSystem } from '../../gameplay/cargo/HatchCovers';
import { mat } from '../shared/CraneScene';

/**
 * Ground crew and lashing gear as seen from the cab (Stage 4). Pure views of
 * simulation state: crew figures pose from what each crew member is doing,
 * and every restraint and hatch cleat is drawn where the lashing and hatch
 * systems say it is, in the state they say it is in.
 */

const HIVIS = 0xff7a1a;
const STRIPE = 0xe8ecef;
const TROUSERS = 0x22303d;
const SKIN = 0xc99a76;
const HELMET_LASHER = 0xf2d21b;
const HELMET_FOREMAN = 0xf5f5f0;

interface Limb {
  pivot: THREE.Group;
}

const limb = (w: number, len: number, d: number, material: THREE.Material, at: THREE.Vector3): Limb => {
  const pivot = new THREE.Group();
  pivot.position.copy(at);
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, d), material);
  m.position.y = -len / 2;
  m.castShadow = true;
  pivot.add(m);
  return { pivot };
};

/** Blended pose channels: 5 rotations × xyz, plus body position y and z. */
const POSE_SIZE = 5 * 3 + 2;

/** One crew member: hi-vis coverall, helmet, jointed arms and legs. */
export class CrewFigure {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly legL: Limb;
  private readonly legR: Limb;
  private readonly armL: Limb;
  private readonly armR: Limb;
  private readonly pole: THREE.Mesh;
  private time = Math.random() * 10;
  /** Blended pose (see blendPose) and smoothed heading. */
  private readonly pose = new Float32Array(POSE_SIZE);
  private posed = false;
  private heading = 0;

  constructor(readonly role: CrewMember['role']) {
    const vest = mat(HIVIS, 0.6, 0);
    vest.emissive = new THREE.Color(0x401800);
    const trousers = mat(TROUSERS, 0.8, 0);
    const skin = mat(SKIN, 0.7, 0);
    this.legL = limb(0.16, 0.86, 0.18, trousers, new THREE.Vector3(-0.1, 0.88, 0));
    this.legR = limb(0.16, 0.86, 0.18, trousers, new THREE.Vector3(0.1, 0.88, 0));
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.62, 0.24), vest);
    torso.position.y = 1.2;
    torso.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.06, 0.25), mat(STRIPE, 0.3, 0.4));
    stripe.position.y = 1.12;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), skin);
    head.position.y = 1.62;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(role === 'SIGNALMAN' ? HELMET_FOREMAN : HELMET_LASHER, 0.4, 0.1));
    helmet.position.y = 1.65;
    this.armL = limb(0.12, 0.66, 0.12, vest, new THREE.Vector3(-0.28, 1.48, 0));
    this.armR = limb(0.12, 0.66, 0.12, vest, new THREE.Vector3(0.28, 1.48, 0));
    // Twistlock pole / lashing bar carried in the right hand while working.
    this.pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 2.4, 6), mat(0x9aa3a8, 0.4, 0.8));
    this.pole.position.y = -0.66;
    this.pole.visible = false;
    this.armR.pivot.add(this.pole);
    this.body.add(this.legL.pivot, this.legR.pivot, torso, stripe, head, helmet, this.armL.pivot, this.armR.pivot);
    this.group.add(this.body);
    if (role === 'SIGNALMAN') {
      // Signal gloves: bright, so the hand signals read from the cab.
      for (const a of [this.armL, this.armR]) {
        const glove = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.15), new THREE.MeshStandardMaterial({ color: 0xc6ff3a, emissive: 0x4a7a00 }));
        glove.position.y = -0.7;
        a.pivot.add(glove);
      }
    }
  }

  /** Pose from the crew member's state. `towardCab` is the heading that faces the crane cab. */
  update(m: CrewMember, dt: number, towardCab: number): void {
    this.time += dt;
    const t = this.time;
    this.group.position.set(m.position.x, m.position.y, m.position.z);
    const signalling = m.role === 'SIGNALMAN' && m.signal !== 'NONE' && m.activity !== 'WALKING';
    // Turn toward the new heading over a moment instead of snapping round.
    const want = signalling ? towardCab : m.heading;
    if (!this.posed) this.heading = want;
    const turn = Math.atan2(Math.sin(want - this.heading), Math.cos(want - this.heading));
    this.heading += turn * (1 - Math.exp(-dt / 0.15));
    this.group.rotation.y = this.heading;
    const [lL, lR, aL, aR] = [this.legL.pivot, this.legR.pivot, this.armL.pivot, this.armR.pivot];
    for (const p of [lL, lR, aL, aR]) p.rotation.set(0, 0, 0);
    this.body.rotation.set(0, 0, 0);
    this.body.position.set(0, 0, 0);
    this.pole.visible = false;
    switch (m.activity) {
      case 'WALKING': {
        const s = Math.sin(m.gait);
        lL.rotation.x = 0.5 * s;
        lR.rotation.x = -0.5 * s;
        aL.rotation.x = -0.4 * s;
        aR.rotation.x = 0.4 * s;
        // Weight shifts: the body rises over each planted foot and the shoulders counter-rotate.
        this.body.position.y = 0.035 * Math.abs(Math.cos(m.gait));
        this.body.rotation.y = 0.07 * s;
        this.body.rotation.x = 0.04;
        break;
      }
      case 'CLIMBING': {
        const s = Math.sin(t * 6);
        aL.rotation.x = -2.6 + 0.3 * s;
        aR.rotation.x = -2.6 - 0.3 * s;
        lL.rotation.x = -0.6 * Math.max(0, s);
        lR.rotation.x = -0.6 * Math.max(0, -s);
        break;
      }
      case 'UNLASHING':
      case 'SECURING': {
        // Working a bar or pole up at a casting, or spinning a turnbuckle.
        const high = (m.subject ?? '').endsWith(':TL');
        const s = Math.sin(t * (high ? 3 : 7));
        this.pole.visible = high || (m.subject ?? '').endsWith(':ROD');
        aR.rotation.x = high ? -2.8 + 0.15 * s : -1.4 + 0.35 * s;
        aL.rotation.x = high ? -2.6 + 0.15 * s : -1.2 - 0.35 * s;
        this.body.rotation.x = high ? -0.08 : 0.15;
        break;
      }
      case 'RELEASING_CLEATS':
      case 'FITTING_CLEATS': {
        // Bent over the coaming with a hammer swing.
        this.body.rotation.x = 0.55;
        this.body.position.z = 0.15;
        aR.rotation.x = -1.2 + 0.9 * Math.max(0, Math.sin(t * 5));
        aL.rotation.x = -0.9;
        break;
      }
      case 'INSPECTING':
        aR.rotation.x = -1.5;
        aR.rotation.z = 0.15 * Math.sin(t * 1.5);
        this.body.rotation.x = 0.1;
        break;
      case 'CONFIRMING':
        aR.rotation.x = -1.2;
        aR.rotation.z = -0.3;
        break;
      case 'OPERATING_HATCH':
        aR.rotation.x = -1.1 + 0.05 * Math.sin(t * 2);
        aL.rotation.x = -1.0;
        break;
      case 'SIGNALLING':
        if (m.role === 'SIGNALMAN') this.poseSignal(m.signal, t);
        else {
          // Lasher's "all clear" to the signalman: arm straight up.
          aR.rotation.z = 2.9;
        }
        break;
      case 'WAITING_CLEAR':
      case 'BLOCKED':
        aL.rotation.z = -0.2;
        aR.rotation.z = 0.2;
        break;
      default:
        aL.rotation.x = 0.05 * Math.sin(t * 1.3);
        aR.rotation.x = -0.05 * Math.sin(t * 1.3);
        // Idle breathing.
        this.body.position.y = 0.008 * Math.sin(t * 1.6);
    }
    this.blendPose(dt, m.activity === 'WALKING');
  }

  /**
   * The switch above writes the target pose for the current activity. Ease
   * from the previous pose toward it, so a lasher straightens up from a
   * turnbuckle and raises an arm to signal rather than teleporting between
   * poses. The walk cycle itself blends fast so it keeps its rhythm.
   */
  private blendPose(dt: number, walking: boolean): void {
    const parts = [this.legL.pivot.rotation, this.legR.pivot.rotation, this.armL.pivot.rotation, this.armR.pivot.rotation, this.body.rotation];
    const p = this.pose;
    const k = this.posed ? 1 - Math.exp(-dt / (walking ? 0.05 : 0.18)) : 1;
    let i = 0;
    for (const r of parts) {
      for (const axis of ['x', 'y', 'z'] as const) {
        p[i] += (r[axis] - p[i]) * k;
        r[axis] = p[i];
        i++;
      }
    }
    for (const axis of ['y', 'z'] as const) {
      p[i] += (this.body.position[axis] - p[i]) * k;
      this.body.position[axis] = p[i];
      i++;
    }
    this.posed = true;
  }

  /** Standard crane hand signals (spec §8.3), right arm leading. */
  private poseSignal(s: CrewSignal, t: number): void {
    const [aL, aR] = [this.armL.pivot, this.armR.pivot];
    const wave = Math.sin(t * 6);
    switch (s) {
      case 'READY_TO_LIFT':
        // Thumb up: forearm vertical, arm held out.
        aR.rotation.z = 2.2;
        aL.rotation.z = -0.1;
        break;
      case 'RAISE':
        // Arm up, index finger circling.
        aR.rotation.z = 2.9;
        aR.rotation.x = 0.2 * Math.sin(t * 7);
        break;
      case 'LOWER_SLOWLY':
        // Arm out, palm down, small downward pats; the other hand over it (slowly).
        aR.rotation.z = 1.3 - 0.15 * Math.max(0, wave);
        aL.rotation.x = -1.2;
        break;
      case 'STOP':
        // Both arms out level, swinging: emergency stop.
        aR.rotation.z = 1.57 + 0.35 * wave;
        aL.rotation.z = -1.57 - 0.35 * wave;
        break;
      case 'MOVE_TOWARD_DOCK':
      case 'MOVE_TOWARD_SHIP':
        // One arm points the way the load should travel, beckoning.
        if (s === 'MOVE_TOWARD_DOCK') {
          aL.rotation.z = -1.57;
          aL.rotation.x = 0.3 * wave;
        } else {
          aR.rotation.z = 1.57;
          aR.rotation.x = 0.3 * wave;
        }
        break;
      case 'CONTAINER_LANDED':
        // Both palms down, arms out low.
        aR.rotation.z = 0.9;
        aL.rotation.z = -0.9;
        break;
      case 'AREA_NOT_CLEAR':
        // Arms crossed overhead.
        aR.rotation.z = 2.6;
        aL.rotation.z = -2.6;
        aR.rotation.y = 0.4;
        aL.rotation.y = -0.4;
        break;
      default:
        break;
    }
  }
}

// -----------------------------------------------------------------------------
// Lashing gear and hatch cleats
// -----------------------------------------------------------------------------

const UP = new THREE.Vector3(0, 1, 0);

/** Every restraint and cleat aboard, drawn with instanced meshes and rebuilt when the gear changes. */
export class LashingGear {
  readonly group = new THREE.Group();
  private readonly rods: THREE.InstancedMesh;
  private readonly turnbuckles: THREE.InstancedMesh;
  private readonly twistlocks: THREE.InstancedMesh;
  private readonly plates: THREE.InstancedMesh;
  private readonly cleats: THREE.InstancedMesh;
  private lashingVersion = -1;
  private hatchVersion = -1;

  constructor(
    private readonly lashing: LashingSystem,
    private readonly hatches: HatchCoverSystem,
  ) {
    const max = Math.max(64, lashing.count * 2);
    const steel = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.7 });
    this.rods = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.03, 1, 6), steel, max);
    this.turnbuckles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.07, 1, 8), steel.clone(), max);
    this.twistlocks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.12, 0.16), steel.clone(), max);
    this.plates = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.06, 0.22), mat(0x3a3f44, 0.6, 0.6), max);
    this.cleats = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.25, 0.3), mat(0xd23a1c, 0.6, 0.3), Math.max(8, hatches.covers.length * 8));
    for (const m of [this.rods, this.turnbuckles, this.twistlocks, this.plates, this.cleats]) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.count = 0;
      this.group.add(m);
    }
  }

  update(): void {
    if (this.lashing.version !== this.lashingVersion) {
      this.lashingVersion = this.lashing.version;
      this.rebuildLashing();
    }
    if (this.hatches.version !== this.hatchVersion) {
      this.hatchVersion = this.hatches.version;
      this.rebuildCleats();
    }
  }

  private rebuildLashing(): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const color = new THREE.Color();
    const counts = { rods: 0, tbs: 0, tls: 0, plates: 0 };
    const segment = (mesh: THREE.InstancedMesh, i: number, from: THREE.Vector3, to: THREE.Vector3) => {
      dir.subVectors(to, from);
      const len = dir.length();
      q.setFromUnitVectors(UP, dir.normalize());
      mid.addVectors(from, to).multiplyScalar(0.5);
      s.set(1, len, 1);
      m.compose(mid, q, s);
      mesh.setMatrixAt(i, m);
    };
    const all = [...this.lashing.all()];
    const rods = new Map<string, Restraint>();
    for (const r of all) if (r.kind === 'LASHING_ROD') rods.set(r.id.replace(':ROD', ''), r);
    for (const r of all) {
      if (r.kind === 'TWISTLOCK_SATL' || r.kind === 'TWISTLOCK_FATL') {
        const i = counts.tls++;
        m.makeTranslation(r.position.x, r.position.y, r.position.z);
        this.twistlocks.setMatrixAt(i, m);
        // Locked: amber handle; unlocked: green; automatic: grey.
        this.twistlocks.setColorAt(i, color.set(r.kind === 'TWISTLOCK_FATL' ? 0x7c8288 : r.state === 'SECURED' ? 0xf0a020 : 0x3fd16b));
        continue;
      }
      if (!r.anchorPosition) continue;
      const rod = rods.get(r.id.replace(/:(ROD|TB)$/, ''));
      // A removed rod is stowed on the bridge: nothing to draw on the container.
      if (!rod || rod.state === 'RELEASED') continue;
      a.set(r.anchorPosition.x, r.anchorPosition.y, r.anchorPosition.z);
      b.set(rod.position.x, rod.position.y, rod.position.z);
      if (r.kind === 'LASHING_ROD') {
        segment(this.rods, counts.rods, a, b);
        this.rods.setColorAt(counts.rods++, color.set(0xb9c0c4));
        const p = counts.plates++;
        m.makeTranslation(a.x, a.y - 0.08, a.z);
        this.plates.setMatrixAt(p, m);
      } else {
        const end = a.clone().lerp(b, 0.22);
        segment(this.turnbuckles, counts.tbs, a.clone().lerp(b, 0.06), end);
        // Tight: yellow; slackened: red.
        this.turnbuckles.setColorAt(counts.tbs++, color.set(r.state === 'SECURED' ? 0xe8c21c : 0xd8432a));
      }
    }
    this.rods.count = counts.rods;
    this.turnbuckles.count = counts.tbs;
    this.twistlocks.count = counts.tls;
    this.plates.count = counts.plates;
    for (const mesh of [this.rods, this.turnbuckles, this.twistlocks, this.plates]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private rebuildCleats(): void {
    const m = new THREE.Matrix4();
    let n = 0;
    for (const c of this.hatches.covers) {
      for (const k of c.cleats) {
        if (!k.fitted) continue;
        m.makeTranslation(k.position.x, k.position.y + 0.12, k.position.z);
        this.cleats.setMatrixAt(n++, m);
      }
    }
    this.cleats.count = n;
    this.cleats.instanceMatrix.needsUpdate = true;
  }
}
