import * as THREE from 'three/webgpu';
import type { Truck, TruckSystem } from '../../gameplay/trucks/TruckSystem';
import type { TruckConfig } from '../../gameplay/trucks/TruckConfig';
import { box, mat } from '../shared/CraneScene';
import { mergeStaticChildren } from '../../engine/rendering/staticBatching';

/**
 * Quay trucks as seen from the cab (Stage 5): a terminal tractor with a
 * steerable front axle and twin drive wheels, towing a 40 ft skeletal chassis
 * on the fifth wheel. A pure view of the truck simulation: the tractor and
 * trailer take their poses, steering angle and wheel roll from it, and the
 * brake lights show when the driver is braking.
 */

const CAB_COLOURS = [0xd8d8d2, 0x1f4f8a, 0xb73a2e, 0xe0a21c, 0x2f6d3c, 0x3d3f44];

const tyreGeo = new THREE.CylinderGeometry(1, 1, 1, 18).rotateZ(Math.PI / 2);
const hubGeo = new THREE.CylinderGeometry(1, 1, 1, 10).rotateZ(Math.PI / 2);

let shared: Record<string, THREE.MeshStandardMaterial> | null = null;
const materials = () =>
  (shared ??= {
    tyre: mat(0x1a1a1a, 0.9, 0),
    hub: mat(0x9aa0a6, 0.4, 0.7),
    frame: mat(0x26282b, 0.7, 0.4),
    steel: mat(0x6c7176, 0.5, 0.6),
    glass: mat(0x1d2a33, 0.1, 0.6),
    chrome: mat(0xcfd3d6, 0.2, 0.9),
    trailer: mat(0x3f454b, 0.6, 0.5),
    cone: mat(0xe2b21c, 0.5, 0.4),
    head: Object.assign(mat(0xfff6d8, 0.3, 0), { emissive: new THREE.Color(0xfff2c0), emissiveIntensity: 0.6 }),
    mudflap: mat(0x111111, 0.9, 0),
  });

let beamMat: THREE.MeshBasicMaterial | null = null;
/** Light thrown on the road ahead by the headlights (additive, shared by every truck). */
const headlightBeam = () => {
  if (beamMat) return beamMat;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 128, 4, 32, 110, 120);
  grad.addColorStop(0, 'rgba(255,250,230,1)');
  grad.addColorStop(0.5, 'rgba(255,245,220,0.35)');
  grad.addColorStop(1, 'rgba(255,240,210,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  beamMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  return beamMat;
};

let lightsOn = false;
/** Headlights and tail lights for every truck (spec §14.1): on in the dark, rain and fog. */
export const setTruckLights = (on: boolean, darkness: number): void => {
  lightsOn = on;
  const m = materials();
  m.head.emissiveIntensity = on ? 1.5 + 2.5 * darkness : 0.4;
  headlightBeam().opacity = on ? 0.45 * darkness : 0;
};

/** A wheel: a pivot that rolls about x, with tyre and hub. */
const wheel = (r: number, w: number): THREE.Group => {
  const m = materials();
  const g = new THREE.Group();
  const tyre = new THREE.Mesh(tyreGeo, m.tyre);
  tyre.scale.set(w, r, r);
  tyre.castShadow = true;
  const hub = new THREE.Mesh(hubGeo, m.hub);
  hub.scale.set(w + 0.02, r * 0.55, r * 0.55);
  // A lug mark so the roll is visible.
  const lug = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, r * 0.18, r * 0.5), m.steel);
  lug.position.y = r * 0.3;
  g.add(tyre, hub, lug);
  return g;
};

export class TruckFigure {
  readonly group = new THREE.Group();
  private readonly tractor = new THREE.Group();
  private readonly trailer = new THREE.Group();
  private readonly steered: THREE.Group[] = [];
  private readonly tractorWheels: THREE.Group[] = [];
  private readonly trailerWheels: THREE.Group[] = [];
  private readonly brakeLights: THREE.MeshStandardMaterial;
  private readonly cabin = new THREE.Group();
  private readonly ride = { speed: NaN, heading: 0, accel: 0, lateral: 0, pitch: 0, pitchRate: 0, roll: 0, rollRate: 0 };

  constructor(
    readonly truckId: string,
    serial: number,
    cfg: TruckConfig,
  ) {
    const m = materials();
    const tc = cfg.tractor;
    const tr = cfg.trailer;
    this.brakeLights = Object.assign(mat(0x7a0d0d, 0.4, 0), { emissive: new THREE.Color(0xff1a10), emissiveIntensity: 0 });

    // --- Tractor (origin: drive axle on the ground, +z forward).
    const paint = mat(CAB_COLOURS[serial % CAB_COLOURS.length], 0.45, 0.35);
    const len = tc.wheelbase + tc.frontOverhang + tc.rearOverhang;
    const mid = (tc.wheelbase + tc.frontOverhang - tc.rearOverhang) / 2;
    const rails = box(0.95, 0.32, len, m.frame);
    rails.position.set(0, 0.85, mid);
    const cabRear = tc.wheelbase - 1.3;
    const cabLen = tc.wheelbase + tc.frontOverhang - cabRear;
    const cabBottom = 1.15;
    const cab = box(tc.width - 0.05, tc.cabHeight - cabBottom - 0.1, cabLen, paint);
    cab.position.set(0, (tc.cabHeight + cabBottom - 0.1) / 2, cabRear + cabLen / 2);
    const roof = box(tc.width - 0.25, 0.12, cabLen - 0.4, paint);
    roof.position.set(0, tc.cabHeight - 0.04, cabRear + cabLen / 2 - 0.1);
    const front = cabRear + cabLen;
    const screen = box(tc.width - 0.35, 1.0, 0.05, m.glass);
    screen.position.set(0, tc.cabHeight - 0.75, front + 0.01);
    const sideL = box(0.05, 0.8, 1.2, m.glass);
    sideL.position.set(-(tc.width / 2) + 0.01, tc.cabHeight - 0.8, front - 0.8);
    const sideR = sideL.clone();
    sideR.position.x = tc.width / 2 - 0.01;
    const grille = box(1.4, 0.8, 0.06, m.chrome);
    grille.position.set(0, cabBottom + 0.55, front + 0.02);
    const bumper = box(tc.width, 0.35, 0.3, m.frame);
    bumper.position.set(0, 0.7, front + 0.1);
    const headL = box(0.36, 0.2, 0.05, m.head);
    headL.position.set(-0.85, 1.0, front + 0.26);
    const headR = headL.clone();
    headR.position.x = 0.85;
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.2, 10), m.chrome);
    stack.position.set(tc.width / 2 - 0.2, tc.cabHeight - 0.3, cabRear - 0.15);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 1.3, 14).rotateX(Math.PI / 2), m.chrome);
    tank.position.set(-(tc.width / 2) + 0.35, 0.75, cabRear + 0.2);
    const fifth = box(1.3, 0.12, 1.1, m.steel);
    fifth.position.set(0, 1.1, tc.fifthWheelAhead);
    const tail = box(1.6, 0.12, 0.1, this.brakeLights);
    tail.position.set(0, 0.85, -tc.rearOverhang + 0.02);
    const beam = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 14).rotateX(-Math.PI / 2), headlightBeam());
    beam.position.set(0, 0.06, front + 7.3);
    beam.renderOrder = 2;
    this.tractor.add(beam);
    this.tractor.add(rails, bumper, tank, fifth, tail);
    // The cab rides on its own suspension: it pitches under braking and rolls in turns.
    this.cabin.position.set(0, cabBottom, cabRear);
    for (const part of [cab, roof, screen, sideL, sideR, grille, headL, headR, stack]) {
      part.position.sub(this.cabin.position);
      this.cabin.add(part);
    }
    this.tractor.add(this.cabin);
    // Steerable front wheels; twin drive wheels.
    for (const side of [-1, 1]) {
      const steer = new THREE.Group();
      steer.position.set(side * (tc.width / 2 - 0.25), tc.wheelRadius, tc.wheelbase);
      const w = wheel(tc.wheelRadius, 0.32);
      steer.add(w);
      this.steered.push(steer);
      this.tractorWheels.push(w);
      this.tractor.add(steer);
      for (const off of [0, 0.36]) {
        const d = wheel(tc.wheelRadius, 0.3);
        d.position.set(side * (tc.width / 2 - 0.25 - off), tc.wheelRadius, 0);
        this.tractorWheels.push(d);
        this.tractor.add(d);
      }
      const fender = box(0.45, 0.06, 1.3, m.frame);
      fender.position.set(side * (tc.width / 2 - 0.35), tc.wheelRadius * 2 + 0.1, 0);
      this.tractor.add(fender);
    }

    // --- Trailer (origin: kingpin on the ground, +z forward).
    const back = tr.length / 2 - tr.kingpinFromFront;
    const deck = tr.deckHeight;
    for (const side of [-1, 1]) {
      const beam = box(0.22, 0.5, tr.length - 0.3, m.trailer);
      beam.position.set(side * 0.5, deck - 0.3, -back);
      this.trailer.add(beam);
    }
    for (let z = tr.kingpinFromFront - 0.5; z > tr.kingpinFromFront - tr.length + 0.3; z -= 1.6) {
      const cross = box(tr.width - 0.1, 0.14, 0.18, m.trailer);
      cross.position.set(0, deck - 0.12, z);
      this.trailer.add(cross);
    }
    const gooseneck = box(tr.width - 0.1, 0.3, 1.4, m.trailer);
    gooseneck.position.set(0, deck - 0.2, tr.kingpinFromFront - 0.6);
    const rearBar = box(tr.width, 0.25, 0.2, m.trailer);
    rearBar.position.set(0, deck - 0.85, tr.kingpinFromFront - tr.length + 0.1);
    const rearLights = box(tr.width - 0.3, 0.12, 0.05, this.brakeLights);
    rearLights.position.set(0, deck - 0.85, tr.kingpinFromFront - tr.length + 0.0);
    this.trailer.add(gooseneck, rearBar, rearLights);
    // Corner cones for 40 ft and 20 ft boxes.
    const centre = -back;
    for (const z of [centre - 6.0, centre - 0.1, centre + 0.1, centre + 6.0]) {
      for (const side of [-1, 1]) {
        const cone = box(0.18, 0.12, 0.18, m.cone);
        cone.position.set(side * 1.13, deck + 0.03, z);
        this.trailer.add(cone);
      }
    }
    // Landing legs behind the gooseneck.
    for (const side of [-1, 1]) {
      const leg = box(0.12, deck - 0.5, 0.12, m.steel);
      leg.position.set(side * 0.9, (deck - 0.5) / 2 + 0.25, tr.kingpinFromFront - 2.4);
      this.trailer.add(leg);
    }
    // Tri-axle bogie with twin tyres.
    for (const k of [-1, 0, 1]) {
      const z = -tr.kingpinToAxle + k * 1.31;
      const axle = box(tr.width - 0.4, 0.12, 0.12, m.steel);
      axle.position.set(0, tr.wheelRadius, z);
      this.trailer.add(axle);
      for (const side of [-1, 1]) {
        for (const off of [0, 0.34]) {
          const w = wheel(tr.wheelRadius, 0.28);
          w.position.set(side * (tr.width / 2 - 0.2 - off), tr.wheelRadius, z);
          this.trailerWheels.push(w);
          this.trailer.add(w);
        }
      }
    }
    for (const side of [-1, 1]) {
      const flap = box(0.6, 0.55, 0.03, m.mudflap);
      flap.position.set(side * (tr.width / 2 - 0.35), 0.45, -tr.kingpinToAxle - 1.31 - tr.wheelRadius - 0.15);
      this.trailer.add(flap);
    }
    this.group.add(this.tractor, this.trailer);
    // Body panels, frame rails and trailer beams never move relative to their parent: one draw per material.
    for (const g of [this.tractor, this.trailer, this.cabin]) mergeStaticChildren(g);
  }

  update(t: Truck, trucks: TruckSystem, dt = 0): void {
    this.group.visible = t.state !== 'GONE';
    this.updateRide(t, dt);
    this.tractor.position.set(t.x, 0, t.z);
    this.tractor.rotation.y = t.heading;
    const k = trucks.kingpin(t);
    this.trailer.position.set(k.x, 0, k.z);
    this.trailer.rotation.y = t.trailerHeading;
    for (const s of this.steered) s.rotation.y = t.steer;
    for (const w of this.tractorWheels) w.rotation.x = t.wheelAngle;
    for (const w of this.trailerWheels) w.rotation.x = t.trailerWheelAngle;
    this.brakeLights.emissiveIntensity = t.braking ? 1.6 : lightsOn ? 0.6 : 0.15;
  }

  /** Cab suspension: a damped spring driven by the truck's longitudinal and lateral acceleration. */
  private updateRide(t: Truck, dt: number): void {
    const r = this.ride;
    if (!(dt > 0) || dt > 0.25 || Number.isNaN(r.speed)) {
      r.speed = t.speed;
      r.heading = t.heading;
      return;
    }
    const k = 1 - Math.exp(-dt / 0.15);
    const accel = (t.speed - r.speed) / dt;
    const yawRate = Math.atan2(Math.sin(t.heading - r.heading), Math.cos(t.heading - r.heading)) / dt;
    r.speed = t.speed;
    r.heading = t.heading;
    r.accel += (Math.max(-4, Math.min(4, accel)) - r.accel) * k;
    r.lateral += (Math.max(-4, Math.min(4, t.speed * yawRate)) - r.lateral) * k;
    const w = 2 * Math.PI * 1.4;
    const zeta = 0.35;
    r.pitchRate += (-w * w * (r.pitch + 0.012 * r.accel) - 2 * zeta * w * r.pitchRate) * dt;
    r.pitch += r.pitchRate * dt;
    r.rollRate += (-w * w * (r.roll - 0.015 * r.lateral) - 2 * zeta * w * r.rollRate) * dt;
    r.roll += r.rollRate * dt;
    this.cabin.rotation.x = r.pitch;
    this.cabin.rotation.z = r.roll;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== tyreGeo && o.geometry !== hubGeo) o.geometry.dispose();
    });
    this.brakeLights.dispose();
  }
}
