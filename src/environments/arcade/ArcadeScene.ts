import * as THREE from 'three/webgpu';
import type { CraneRenderState } from '../../gameplay/simulation/CraneSimulation';
import type { CraneInput } from '../../gameplay/input/CraneInput';
import type { ArcadeEvent, ArcadeGame, ArcadeTruck } from '../../gameplay/arcade/ArcadeGame';
import { ArcadeParticles } from './ArcadeParticles';
import type { Truck } from '../../gameplay/trucks/TruckSystem';
import { BerthScene } from '../ship-berth/BerthScene';
import { TruckFigure } from '../ship-berth/truckVisuals';
import { buildContainerGroup, lineColor } from '../ship-berth/containerVisuals';
import { containerTexture } from '../shared/CraneScene';
import type { CabControlsState } from '../shared/OperatorCab';

const GREEN = 0x39ff88;
const GOLD = 0xffc233;
const WHITE = 0xffffff;
const FIREWORKS = [
  [0xff4fd8, 0xffffff, 0xffb0f0],
  [0x39ff88, 0xd4ffe6, 0xffffff],
  [0xffd23a, 0xff7a1a, 0xffffff],
  [0x5fd0ff, 0xb48cff, 0xffffff],
];
const rand = (a: number, b: number) => a + Math.random() * (b - a);

const glowMaterial = (color: number, opacity: number) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, fog: false });

/** Hollow rectangle (four thin bars) lying flat, unit size: scale x = width, z = length. */
const frame = (color: number, bar = 0.06): THREE.Group => {
  const g = new THREE.Group();
  const m = glowMaterial(color, 0.95);
  const geo = new THREE.BoxGeometry(1, 0.06, 1);
  for (const [sx, sz, px, pz] of [
    [1, bar, 0, 0.5],
    [1, bar, 0, -0.5],
    [bar, 1, 0.5, 0],
    [bar, 1, -0.5, 0],
  ]) {
    const b = new THREE.Mesh(geo, m);
    b.scale.set(sx, 1, sz);
    b.position.set(px, 0, pz);
    g.add(b);
  }
  return g;
};

/**
 * Arcade Rush view: the berth scene, worked by the arcade game, with
 * arcade trucks and bright markers: a reticle under the spreader, a glow on
 * the box it will grab, gold beacons over hot boxes and drop zones on the
 * waiting trucks.
 */
export class ArcadeScene extends BerthScene {
  private readonly trucks = new Map<string, { figure: TruckFigure; fake: Truck; cargo: THREE.Object3D | null; cargoId: string | null }>();
  private readonly reticle: THREE.Group;
  private readonly reticleFill: THREE.Mesh;
  private readonly dropLine: THREE.Mesh;
  private readonly aimGlow: THREE.Mesh;
  private readonly hotMarkers: Array<{ beacon: THREE.Group; glow: THREE.Mesh }> = [];
  private readonly dropZones: THREE.Mesh[] = [];
  /** Soft glow on every box in the row being worked. */
  private readonly rowGlows: THREE.Mesh[] = [];
  /** Beam and chevrons over the row being worked. */
  private readonly rowMarker = new THREE.Group();
  readonly fx = new ArcadeParticles();
  private t = 0;
  private emberClock = 0;

  constructor(private readonly game: ArcadeGame) {
    super(game.crane, game.ops);
    this.reticle = frame(WHITE);
    this.reticleFill = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glowMaterial(WHITE, 0.12));
    this.reticleFill.rotation.x = -Math.PI / 2;
    this.reticle.add(this.reticleFill);
    this.dropLine = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), glowMaterial(WHITE, 0.5));
    this.aimGlow = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glowMaterial(GREEN, 0.28));
    this.scene.add(this.reticle, this.dropLine, this.aimGlow);
    for (let i = 0; i < 3; i++) {
      const beacon = new THREE.Group();
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.1, 2.4, 4), new THREE.MeshStandardMaterial({ color: GOLD, emissive: GOLD, emissiveIntensity: 1.6 }));
      cone.rotation.x = Math.PI;
      beacon.add(cone);
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 30, 8, 1, true), glowMaterial(GOLD, 0.18));
      pillar.position.y = 16;
      beacon.add(pillar);
      const glow = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glowMaterial(GOLD, 0.35));
      beacon.visible = glow.visible = false;
      this.scene.add(beacon, glow);
      this.hotMarkers.push({ beacon, glow });
    }
    for (let i = 0; i < 4; i++) {
      const zone = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glowMaterial(GREEN, 0.25));
      zone.visible = false;
      this.scene.add(zone);
      this.dropZones.push(zone);
    }
    for (let i = 0; i < 24; i++) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glowMaterial(0x6fe3ff, 0.12));
      g.visible = false;
      this.scene.add(g);
      this.rowGlows.push(g);
    }
    this.buildRowMarker();
    this.scene.add(this.rowMarker, this.fx.group);
    this.setJobMarkers(null, null);
  }

  private buildRowMarker(): void {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), glowMaterial(0x6fe3ff, 0.07));
    beam.name = 'beam';
    this.rowMarker.add(beam);
    const chevMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x6fe3ff).multiplyScalar(2.2), toneMapped: false, fog: false, transparent: true, opacity: 0.9 });
    for (let i = 0; i < 3; i++) {
      const c = new THREE.Mesh(new THREE.ConeGeometry(1.6, 2.2, 3), chevMat);
      c.rotation.x = Math.PI;
      c.name = `chev${i}`;
      this.rowMarker.add(c);
    }
  }

  /** Bursts, rings and fireworks for game events. */
  handle(e: ArcadeEvent): void {
    const g = this.game;
    const fx = this.fx;
    switch (e.type) {
      case 'GRAB': {
        const c = g.world.get(e.containerId);
        if (!c) break;
        const d = c.instance.type.dimensions;
        const top = c.position.y + d.height / 2;
        // Sparks off the four twistlocks.
        for (const sx of [-1, 1])
          for (const sz of [-1, 1])
            fx.burst({ x: c.position.x + (sx * d.width) / 2, y: top, z: c.position.z + (sz * d.length) / 2 }, { count: 14, palette: e.hot ? [0xffc233, 0xfff1a8] : [0xfff4c2, 0xffb020, 0xffffff], speed: [4, 11], up: 0.9, life: [0.25, 0.6], size: [0.08, 0.16], gravity: 14, stretch: 0.05, glow: 3 });
        fx.ring({ x: c.position.x, y: top, z: c.position.z }, e.hot ? GOLD : 0xffe08a, 6, 0.35);
        break;
      }
      case 'DROP': {
        const t = g.trucks.find((x) => x.id === e.truckId);
        if (!t) break;
        const deck = g.ops.truckConfig.trailer.deckHeight;
        const sc = e.score;
        const count = 40 + sc.multiplier * 14 + (sc.perfect ? 40 : 0);
        const palette = sc.hot ? [0xffc233, 0xffe58a, 0xff9a1f] : [0x39ff88, 0x5fd0ff, 0xff4fd8, 0xffd23a, 0xffffff, 0xff5a3c];
        fx.burst({ x: t.x, y: deck + 3, z: t.z }, { count, palette, speed: [5, 13 + sc.multiplier], up: 1.6, spread: { x: 2, y: 1, z: 10 }, life: [0.9, 1.8], size: [0.25, 0.5], gravity: 7, drag: 1.4, glow: 2 });
        fx.ring({ x: t.x, y: deck, z: t.z }, sc.perfect ? GREEN : 0x5fd0ff, sc.perfect ? 14 : 9, 0.55);
        if (sc.perfect) fx.later(0.12, () => fx.ring({ x: t.x, y: deck, z: t.z }, 0xffffff, 18, 0.5));
        break;
      }
      case 'LEVEL_UP': {
        const s = { x: g.trolley, y: g.spreaderBottom + 1, z: g.gantry };
        fx.burst(s, { count: 30 + e.level * 10, palette: [0xffb020, 0xffe08a, 0xff5a2a], speed: [6, 14], up: 0.4, life: [0.5, 1], size: [0.1, 0.2], gravity: 4, stretch: 0.06, glow: 3 });
        break;
      }
      case 'ROW_CLEARED': {
        const z = g.bayZ(e.bay);
        const x = g.ops.geometry.centreX;
        for (let i = 0; i < 6; i++) {
          fx.later(i * 0.22, () => {
            const at = { x: x + rand(-12, 12), y: rand(28, 40), z: z + rand(-10, 10) };
            const pal = FIREWORKS[i % FIREWORKS.length];
            fx.burst(at, { count: 110, palette: pal, speed: [9, 16], up: 0, life: [1, 1.7], size: [0.25, 0.4], gravity: 5, drag: 1.2, stretch: 0.04, glow: 3 });
          });
          // Rocket trails up to each burst.
          fx.later(i * 0.22 - 0.01 < 0 ? 0 : i * 0.22 - 0.01, () => fx.burst({ x: x + rand(-12, 12), y: 12, z: z + rand(-6, 6) }, { count: 14, palette: [0xffffff, 0xffd8a0], speed: [14, 22], up: 6, life: [0.4, 0.7], size: [0.1, 0.16], gravity: 2, stretch: 0.05, glow: 3 }));
        }
        break;
      }
      case 'BUMP':
        fx.burst({ x: g.trolley, y: g.bodyBottom, z: g.gantry }, { count: 18, palette: [0xfff4c2, 0xffb020], speed: [3, 8], up: 0.5, life: [0.2, 0.45], size: [0.06, 0.12], gravity: 12, stretch: 0.05, glow: 3 });
        break;
      default:
        break;
    }
  }

  override update(state: CraneRenderState, input: CraneInput, wind: { x: number; z: number }, cab: Omit<CabControlsState, 'hoist' | 'trolleyX' | 'trolleyY'>, dt: number): void {
    super.update(state, input, wind, cab, dt);
    this.t += dt;
    this.updateArcadeTrucks(dt);
    this.updateMarkers(state);
    this.updateRow(state, dt);
    this.fx.update(dt);
  }

  private updateRow(state: CraneRenderState, dt: number): void {
    const g = this.game;
    const pulse = 0.5 + 0.5 * Math.sin(this.t * 4);
    // Glow on each box in the row.
    const ids = [...g.grabbable];
    this.rowGlows.forEach((m, i) => {
      const c = ids[i] ? g.world.get(ids[i]) : undefined;
      m.visible = !!c && !g.over && !g.hot.has(ids[i]) && ids[i] !== g.aim.containerId;
      if (!c) return;
      const d = c.instance.type.dimensions;
      m.position.set(c.position.x, c.position.y, c.position.z);
      m.scale.set(d.width + 0.15, d.height + 0.15, d.length + 0.15);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.08 + 0.1 * pulse;
    });
    // A beam over the row, and chevrons when the crane is somewhere else.
    const geo = g.ops.geometry;
    const z = g.bayZ(g.activeBay);
    const beam = this.rowMarker.getObjectByName('beam') as THREE.Mesh;
    beam.scale.set(geo.beam, 60, 13);
    beam.position.set(geo.centreX, 30, z);
    (beam.material as THREE.MeshBasicMaterial).opacity = 0.03 + 0.04 * pulse;
    const away = Math.abs(state.gantryPosition - z) > 7;
    for (let i = 0; i < 3; i++) {
      const c = this.rowMarker.getObjectByName(`chev${i}`)!;
      c.visible = away && !g.over;
      c.position.set(geo.centreX + (i - 1) * 9, 34 + Math.sin(this.t * 5 + i) * 1.2, z);
    }
    this.rowMarker.visible = !g.over;

    // Gold sparkle rising off hot boxes, and off a hot box in the spreader.
    this.emberClock += dt;
    if (this.emberClock > 0.06) {
      this.emberClock = 0;
      for (const id of g.hot.keys()) {
        const c = g.world.get(id);
        if (c) this.fx.burst({ x: c.position.x, y: c.position.y + c.instance.type.dimensions.height / 2, z: c.position.z }, { count: 2, palette: [0xffc233, 0xfff1a8], speed: [1, 3], up: 3, spread: { x: 2.4, y: 0, z: 10 }, life: [0.6, 1.1], size: [0.12, 0.22], gravity: -1, drag: 1, glow: 2.5 });
      }
      // On a hot streak the spreader throws off embers as it moves.
      const speed = Math.hypot(g.trolleyVelocity, g.gantryVelocity, g.hoistVelocity);
      const level = g.scoring.level;
      if (level >= 4 && speed > 2 && !g.over) {
        const s = state.spreaderPosition;
        this.fx.burst({ x: s.x, y: s.y, z: s.z }, { count: level - 2, palette: level >= 6 ? [0x7fd8ff, 0xffffff, 0xb48cff] : [0xff5a2a, 0xffb020, 0xffe08a], speed: [0.5, 2], up: 0.5, spread: { x: 2.4, y: 0.5, z: 8 }, life: [0.4, 0.8], size: [0.12, 0.24], gravity: -2, drag: 2, glow: 2.6 });
      }
    }
  }

  private updateArcadeTrucks(dt: number): void {
    const g = this.game;
    const cfg = g.ops.truckConfig;
    const back = cfg.trailer.length / 2 - cfg.trailer.kingpinFromFront;
    const seen = new Set<string>();
    for (const t of g.trucks) {
      seen.add(t.id);
      let e = this.trucks.get(t.id);
      if (!e) {
        const figure = new TruckFigure(t.id, t.index, cfg);
        this.scene.add(figure.group);
        e = { figure, fake: { state: 'AT_CRANE', x: 0, z: 0, heading: 0, trailerHeading: 0, steer: 0, wheelAngle: 0, trailerWheelAngle: 0, speed: 0, braking: false } as unknown as Truck, cargo: null, cargoId: null };
        this.trucks.set(t.id, e);
      }
      const f = e.fake;
      // Drive axle from the chassis centre (heading +z: kingpin ahead of the centre, fifth wheel ahead of the axle).
      f.x = t.x;
      f.z = t.z + back - cfg.tractor.fifthWheelAhead;
      f.speed = Math.abs(t.speed);
      f.braking = t.state === 'LOADED' || (t.state === 'ARRIVING' && t.speed < 8);
      f.wheelAngle += (t.speed * dt) / cfg.tractor.wheelRadius;
      f.trailerWheelAngle += (t.speed * dt) / cfg.trailer.wheelRadius;
      e.figure.update(f, g.ops.trucks, dt);
      this.updateCargo(e, t);
    }
    for (const [id, e] of this.trucks) {
      if (seen.has(id)) continue;
      this.scene.remove(e.figure.group);
      e.figure.dispose();
      if (e.cargo) this.scene.remove(e.cargo);
      this.trucks.delete(id);
    }
  }

  private updateCargo(e: { cargo: THREE.Object3D | null; cargoId: string | null }, t: ArcadeTruck): void {
    if (t.cargoId !== e.cargoId) {
      if (e.cargo) this.scene.remove(e.cargo);
      e.cargo = null;
      e.cargoId = t.cargoId;
      const c = t.cargoId ? this.game.world.get(t.cargoId) : undefined;
      if (c) {
        e.cargo = buildContainerGroup(c.instance, containerTexture(c.instance.containerId, lineColor(c.instance)));
        e.cargo.traverse((o) => {
          if (o instanceof THREE.Mesh) o.castShadow = true;
        });
        this.scene.add(e.cargo);
      }
    }
    if (e.cargo && t.cargoId) {
      const c = this.game.world.get(t.cargoId);
      if (c) e.cargo.position.set(c.position.x, c.position.y, c.position.z);
    }
  }

  private updateMarkers(state: CraneRenderState): void {
    const g = this.game;
    const pulse = 0.5 + 0.5 * Math.sin(this.t * 7);
    const carrying = g.attachedId !== null;
    const aim = g.aim;
    const dims = carrying ? g.world.get(g.attachedId!)!.instance.type.dimensions : { length: state.spreaderLength, width: 2.438, height: 0 };
    const color = aim.lined ? GREEN : WHITE;

    // Reticle on whatever is straight below, and a guide line down to it.
    this.reticle.position.set(state.trolleyPosition, aim.surfaceY + 0.08, state.gantryPosition);
    this.reticle.scale.set(dims.width, 1, dims.length);
    this.reticle.visible = !g.over;
    for (const c of this.reticle.children) ((c as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setHex(color);
    (this.reticleFill.material as THREE.MeshBasicMaterial).opacity = aim.lined ? 0.16 + 0.12 * pulse : 0.08;
    const bottom = state.spreaderPosition.y - g.crane.structure.spreaderHeight / 2 - dims.height;
    const span = Math.max(0.01, bottom - aim.surfaceY);
    this.dropLine.visible = span > 0.4 && !g.over;
    this.dropLine.scale.set(1, span, 1);
    this.dropLine.position.set(state.trolleyPosition, aim.surfaceY + span / 2, state.gantryPosition);
    (this.dropLine.material as THREE.MeshBasicMaterial).color.setHex(color);

    // The box it will grab.
    const target = aim.containerId ? g.world.get(aim.containerId) : undefined;
    this.aimGlow.visible = !!target && !carrying;
    if (target) {
      const d = target.instance.type.dimensions;
      this.aimGlow.position.set(target.position.x, target.position.y, target.position.z);
      this.aimGlow.scale.set(d.width + 0.3, d.height + 0.3, d.length + 0.3);
      (this.aimGlow.material as THREE.MeshBasicMaterial).opacity = 0.18 + 0.18 * pulse;
    }

    // Hot boxes: gold beacons you can see from anywhere along the ship.
    const hot = [...g.hot.entries()];
    this.hotMarkers.forEach((m, i) => {
      const entry = hot[i];
      const c = entry ? g.world.get(entry[0]) : undefined;
      m.beacon.visible = m.glow.visible = !!c && !c.attached;
      if (!c) return;
      const d = c.instance.type.dimensions;
      const top = c.position.y + d.height / 2;
      // Blink in the last few seconds.
      const blink = entry[1] < 4 ? Math.sin(this.t * 18) > 0 : true;
      m.beacon.visible = blink;
      m.beacon.position.set(c.position.x, top + 3 + Math.sin(this.t * 4) * 0.5, c.position.z);
      m.beacon.rotation.y = this.t * 2;
      m.glow.position.set(c.position.x, c.position.y, c.position.z);
      m.glow.scale.set(d.width + 0.35, d.height + 0.35, d.length + 0.35);
      (m.glow.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.2 * pulse;
    });

    // Drop zones on waiting trucks while carrying.
    const drop = g.dropTarget();
    const waiting = g.trucks.filter((t) => t.state === 'WAITING');
    const deck = g.ops.truckConfig.trailer.deckHeight;
    this.dropZones.forEach((z, i) => {
      const t = waiting[i];
      z.visible = carrying && !!t && !g.over;
      if (!z.visible || !t) return;
      const near = drop?.truck === t;
      z.position.set(t.x, deck + dims.height / 2, t.z);
      z.scale.set(dims.width + 0.2, dims.height, dims.length + 0.2);
      const m = z.material as THREE.MeshBasicMaterial;
      m.color.setHex(near ? GREEN : 0x5fd0ff);
      m.opacity = near ? 0.3 + 0.2 * pulse : 0.14 + 0.08 * pulse;
    });
  }
}
