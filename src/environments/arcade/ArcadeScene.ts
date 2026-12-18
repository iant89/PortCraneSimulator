import * as THREE from 'three/webgpu';
import type { CraneRenderState } from '../../gameplay/simulation/CraneSimulation';
import type { CraneInput } from '../../gameplay/input/CraneInput';
import type { ArcadeGame, ArcadeTruck } from '../../gameplay/arcade/ArcadeGame';
import type { Truck } from '../../gameplay/trucks/TruckSystem';
import { BerthScene } from '../ship-berth/BerthScene';
import { TruckFigure } from '../ship-berth/truckVisuals';
import { buildContainerGroup, lineColor } from '../ship-berth/containerVisuals';
import { containerTexture } from '../shared/CraneScene';
import type { CabControlsState } from '../shared/OperatorCab';

const GREEN = 0x39ff88;
const GOLD = 0xffc233;
const WHITE = 0xffffff;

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
  private t = 0;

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
    this.setJobMarkers(null, null);
  }

  override update(state: CraneRenderState, input: CraneInput, wind: { x: number; z: number }, cab: Omit<CabControlsState, 'hoist' | 'trolleyX' | 'trolleyY'>, dt: number): void {
    super.update(state, input, wind, cab, dt);
    this.t += dt;
    this.updateArcadeTrucks(dt);
    this.updateMarkers(state);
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
