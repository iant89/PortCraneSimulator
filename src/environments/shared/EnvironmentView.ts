import * as THREE from 'three/webgpu';
import type { EnvironmentState, EnvironmentSystem } from '../../gameplay/environment/EnvironmentSystem';
import type { Fixture } from '../../gameplay/environment/LightingModel';
import { effectiveGraphics, getActiveGraphics, type ResolvedPreset } from '../../engine/rendering/graphicsQuality';

/**
 * Visual environment (spec §14, §15): sky, sun, stars, clouds, fog,
 * floodlights, rain, lightning and the water surface, all driven by the
 * EnvironmentSystem's state. Nothing here feeds back into the simulation.
 *
 * Mobile budget: the number of real lights is fixed per quality preset (so
 * shaders never recompile when lights switch), the sun's shadow map stops
 * updating at night, and most of the night look comes from emissive lamp
 * heads, additive light pools and beams rather than extra lights. Dock
 * floodlights near the crane get the few real spotlights each frame.
 */

/** Three.js light units per lux of real illuminance at full daylight adaptation. */
const UNITS_PER_LUX = 5e-5;
/** Daylight adaptation reference, lux. */
const ADAPT_REF = 70000;
const FLOOD_COLOR = new THREE.Color(0xffe0b0);

interface Budget {
  dockSpots: number;
  /** Real spotlights for the boom floodlights (over the ship, over the lanes). */
  boomSpots: number;
  shipSpot: boolean;
  rainStreaks: number;
  beams: boolean;
}
const BUDGET: Record<ResolvedPreset, Budget> = {
  low: { dockSpots: 0, boomSpots: 1, shipSpot: false, rainStreaks: 700, beams: false },
  medium: { dockSpots: 0, boomSpots: 2, shipSpot: true, rainStreaks: 1400, beams: true },
  high: { dockSpots: 2, boomSpots: 2, shipSpot: true, rainStreaks: 2600, beams: true },
  ultra: { dockSpots: 4, boomSpots: 2, shipSpot: true, rainStreaks: 3600, beams: true },
};

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

const canvasTexture = (w: number, h: number, draw: (g: CanvasRenderingContext2D, img: ImageData | null) => ImageData | void, srgb = true) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const img = draw(g, null);
  if (img) g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

const radialTexture = (stops: Array<[number, string]>) =>
  canvasTexture(128, 128, (g) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  });

/** Small seedable value noise, periodic in x so textures wrap round the sky. */
const makeNoise = (seed: number) => {
  const perm = new Uint8Array(512);
  let s = seed >>> 0;
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x: number, y: number) => perm[(perm[x & 255] + y) & 255] / 255;
  return (x: number, y: number, period: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % period) + period) % period;
    const x1 = (x0 + 1) % period;
    const a = h(x0, yi);
    const b = h(x1, yi);
    const c = h(x0, yi + 1);
    const d = h(x1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
};

const fbm = (noise: ReturnType<typeof makeNoise>, x: number, y: number, period: number, octaves: number) => {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * f, y * f, period * f);
    amp *= 0.5;
    f *= 2;
  }
  return sum;
};

export interface EnvironmentViewOptions {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** The crane structure (moves along the gantry). */
  crane: THREE.Object3D;
  environment: EnvironmentSystem;
  groundY: number;
  /** Fog far distance in perfectly clear air, m. */
  clearFogFar: number;
  /** Where the boom floodlight housings bolt on: girder underside height and girder z. */
  boomLampMount?: { underside: number; z: number };
  /** Decorative dock masts beyond the modelled ones (x, z): same look, glow at night, no light cast. */
  scenicMasts?: Array<[number, number]>;
}

interface RealSpot {
  light: THREE.SpotLight;
  beam?: THREE.Mesh;
}

export class EnvironmentView {
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly skyColors: Float32Array;
  private readonly stars: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly clouds: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly sunDisc: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly moonDisc: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly fog: THREE.Fog;
  private readonly budget: Budget;
  private readonly lampHeads: THREE.MeshStandardMaterial;
  private readonly craneLamps: THREE.MeshStandardMaterial;
  private readonly pools: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly dockBeams: THREE.InstancedMesh<THREE.ConeGeometry, THREE.MeshBasicMaterial> | null = null;
  private readonly dockFixtures: Fixture[];
  private readonly shipFixtures: Fixture[] = [];
  private readonly dockSpots: RealSpot[] = [];
  private readonly boomSpots: RealSpot[] = [];
  private readonly shipSpot: RealSpot | null;
  private readonly rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly rainBase: Float32Array;
  private readonly rainPos: Float32Array;
  private rainFall = 0;
  private readonly wetMaterials: Array<{ m: THREE.MeshStandardMaterial; color: THREE.Color; roughness: number }> = [];
  private water: { m: THREE.MeshStandardMaterial; normal: THREE.Texture } | null = null;
  private waterDrift = new THREE.Vector2();
  private skyTimer = 1;
  private adaptation = 1;
  private cloudSpin = 0;
  /** Three.js light intensity per lux after eye adaptation (for lights owned by other scene parts). */
  lightScale = UNITS_PER_LUX;
  /** 0 in daylight … 1 at night (for emissive lamps elsewhere in the scene). */
  darkness = 0;
  readonly headlightsOn = { value: false };
  /** Lightning flash brightness multiplier (reduced to a glimmer with reduced motion / flashing). */
  flashScale = 1;
  /** Sky reflections: a small scene of the current sky, filtered into an environment map now and then. */
  private reflection: { scene: THREE.Scene; ground: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>; pmrem: THREE.PMREMGenerator; target: THREE.RenderTarget | null; timer: number; darkness: number } | null = null;

  constructor(private readonly o: EnvironmentViewOptions) {
    const preset = effectiveGraphics(getActiveGraphics()).resolved;
    this.budget = BUDGET[preset];
    const { scene } = o;

    // --- Sky dome with per-vertex colours ---------------------------------
    const skyGeo = new THREE.SphereGeometry(900, 32, 16);
    this.skyColors = new Float32Array(skyGeo.attributes.position.count * 3);
    skyGeo.setAttribute('color', new THREE.BufferAttribute(this.skyColors, 3));
    this.sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    scene.background = null;

    const starTex = canvasTexture(1024, 512, (g) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, 1024, 512);
      let s = 7;
      const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < 900; i++) {
        const y = Math.pow(rnd(), 1.6) * 250;
        const b = 120 + rnd() * 135;
        g.fillStyle = `rgb(${b},${b},${Math.min(255, b + 20)})`;
        const r = rnd() < 0.08 ? 1.6 : 0.9;
        g.fillRect(rnd() * 1024, y, r, r);
      }
    });
    this.stars = new THREE.Mesh(
      new THREE.SphereGeometry(880, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: starTex, side: THREE.BackSide, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, fog: false, depthWrite: false }),
    );
    this.stars.renderOrder = -9;
    this.stars.frustumCulled = false;
    scene.add(this.stars);

    const noise = makeNoise(31);
    const cloudTex = canvasTexture(512, 256, (g) => {
      const img = g.createImageData(512, 256);
      for (let y = 0; y < 256; y++) {
        // Thin out toward the zenith and the horizon band.
        const lat = y / 256;
        const band = smoothstep(0.02, 0.35, lat) * (1 - smoothstep(0.85, 1, lat));
        for (let x = 0; x < 512; x++) {
          const n = fbm(noise, x / 32, y / 16, 16, 5);
          const a = smoothstep(0.42, 0.72, n) * band;
          const i = (y * 512 + x) * 4;
          const shade = 205 + 50 * smoothstep(0.5, 0.8, n);
          img.data[i] = shade;
          img.data[i + 1] = shade;
          img.data[i + 2] = shade;
          img.data[i + 3] = a * 255;
        }
      }
      return img;
    });
    cloudTex.wrapS = THREE.RepeatWrapping;
    this.clouds = new THREE.Mesh(
      new THREE.SphereGeometry(860, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: cloudTex, side: THREE.BackSide, transparent: true, fog: false, depthWrite: false }),
    );
    this.clouds.renderOrder = -8;
    this.clouds.frustumCulled = false;
    scene.add(this.clouds);

    const disc = (tex: THREE.Texture, size: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, fog: false, depthWrite: false }));
      m.renderOrder = -7;
      m.frustumCulled = false;
      scene.add(m);
      return m;
    };
    this.sunDisc = disc(radialTexture([[0, 'rgba(255,255,245,1)'], [0.12, 'rgba(255,250,225,1)'], [0.22, 'rgba(255,220,160,0.35)'], [1, 'rgba(255,190,120,0)']]), 160);
    this.moonDisc = disc(radialTexture([[0, 'rgba(235,240,255,1)'], [0.16, 'rgba(225,232,250,1)'], [0.22, 'rgba(180,195,230,0.15)'], [1, 'rgba(150,170,220,0)']]), 60);

    this.fog = new THREE.Fog(0xa7bfd2, 100, o.clearFogFar);
    scene.fog = this.fog;

    // --- Floodlights --------------------------------------------------------
    const fixtures = o.environment.lighting.fixtures;
    this.dockFixtures = fixtures.filter((f) => f.group === 'DOCK');
    this.lampHeads = new THREE.MeshStandardMaterial({ color: 0x9a9a92, emissive: FLOOD_COLOR, emissiveIntensity: 0, roughness: 0.5 });
    this.craneLamps = new THREE.MeshStandardMaterial({ color: 0x444444, emissive: FLOOD_COLOR, emissiveIntensity: 0, roughness: 0.5 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x8d9296, roughness: 0.6, metalness: 0.5 });
    const scenic = o.scenicMasts ?? [];
    const n = this.dockFixtures.length + scenic.length;
    const h0 = this.dockFixtures[0]?.position.y ?? 32;
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.45, h0, 8).translate(0, h0 / 2, 0), poleMat, n);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(1.2, 0.5, 4).translate(0, h0 + 0.2, 0), this.lampHeads, n);
    const crown = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.4, 4.4).translate(0, h0 + 0.7, 0), poleMat, n);
    const m4 = new THREE.Matrix4();
    this.dockFixtures.forEach((f, i) => {
      m4.makeTranslation(f.position.x, o.groundY, f.position.z);
      poles.setMatrixAt(i, m4);
      heads.setMatrixAt(i, m4);
      crown.setMatrixAt(i, m4);
    });
    scenic.forEach(([x, z], k) => {
      const i = this.dockFixtures.length + k;
      m4.makeTranslation(x, o.groundY, z);
      poles.setMatrixAt(i, m4);
      heads.setMatrixAt(i, m4);
      crown.setMatrixAt(i, m4);
    });
    poles.castShadow = true;
    scene.add(poles, heads, crown);

    // Ground pools: what the inverse-square law makes of each mast, drawn additively at night.
    const poolTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,0.65)'], [0.6, 'rgba(255,255,255,0.18)'], [1, 'rgba(255,255,255,0)']]);
    this.pools = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: poolTex, color: FLOOD_COLOR, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: true }),
      n,
    );
    this.dockFixtures.forEach((f, i) => {
      const r = f.position.y * 2.4;
      m4.makeScale(r, 1, r).setPosition(f.position.x + 8, o.groundY + 0.06, f.position.z);
      this.pools.setMatrixAt(i, m4);
    });
    // Scenic masts get the same night look (pools and beams); they add no light to the model.
    scenic.forEach(([x, z], k) => {
      const r = h0 * 2.4;
      m4.makeScale(r, 1, r).setPosition(x + 8, o.groundY + 0.06, z);
      this.pools.setMatrixAt(this.dockFixtures.length + k, m4);
    });
    this.pools.renderOrder = 2;
    this.pools.visible = false;
    scene.add(this.pools);

    const beamTex = canvasTexture(4, 64, (g) => {
      const grad = g.createLinearGradient(0, 0, 0, 64);
      grad.addColorStop(0, 'rgba(255,255,255,0.9)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 4, 64);
    });
    const beamMaterial = () => new THREE.MeshBasicMaterial({ map: beamTex, color: FLOOD_COLOR, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    if (this.budget.beams) {
      const beams = new THREE.InstancedMesh(new THREE.ConeGeometry(h0 * 0.75, h0, 16, 1, true).translate(0, -h0 / 2, 0), beamMaterial(), n);
      this.dockFixtures.forEach((f, i) => {
        m4.makeTranslation(f.position.x, o.groundY + f.position.y, f.position.z);
        beams.setMatrixAt(i, m4);
      });
      scenic.forEach(([x, z], k) => {
        m4.makeTranslation(x, o.groundY + h0, z);
        beams.setMatrixAt(this.dockFixtures.length + k, m4);
      });
      beams.visible = false;
      beams.renderOrder = 3;
      scene.add(beams);
      this.dockBeams = beams;
    }

    // Crane-mounted lamp heads under the boom.
    // Housings hang from the girder bottom flange on short brackets (the light model keeps its own point).
    const lampGeo = new THREE.BoxGeometry(1.4, 0.45, 0.9);
    const bracketGeo = new THREE.BoxGeometry(0.2, 0.5, 0.2);
    const mount = o.boomLampMount;
    for (const f of fixtures.filter((x) => x.group === 'CRANE')) {
      const lamp = new THREE.Mesh(lampGeo, this.craneLamps);
      const y = mount ? mount.underside - 0.72 : f.position.y - 1.5;
      const z = mount ? Math.sign(f.position.z) * mount.z : f.position.z;
      lamp.position.set(f.position.x, y, z);
      lamp.rotation.x = Math.sign(f.position.z) * 0.25;
      o.crane.add(lamp);
      if (mount) {
        const bracket = new THREE.Mesh(bracketGeo, poleMat);
        bracket.position.set(f.position.x, mount.underside - 0.25, z);
        o.crane.add(bracket);
      }
    }

    const spot = (beam: boolean): RealSpot => {
      const light = new THREE.SpotLight(FLOOD_COLOR, 0, 160, 0.9, 0.7, 2);
      scene.add(light, light.target);
      let beamMesh: THREE.Mesh | undefined;
      if (beam && this.budget.beams) {
        beamMesh = new THREE.Mesh(new THREE.ConeGeometry(18, 40, 16, 1, true).translate(0, -20, 0), beamMaterial());
        beamMesh.visible = false;
        beamMesh.renderOrder = 3;
        scene.add(beamMesh);
      }
      return { light, beam: beamMesh };
    };
    for (let i = 0; i < this.budget.dockSpots; i++) this.dockSpots.push(spot(false));
    for (let i = 0; i < this.budget.boomSpots; i++) this.boomSpots.push(spot(true));
    this.shipSpot = this.budget.shipSpot ? spot(false) : null;

    // --- Rain ---------------------------------------------------------------
    const count = this.budget.rainStreaks;
    this.rainBase = new Float32Array(count * 3);
    this.rainPos = new Float32Array(count * 6);
    let s = 99;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < count; i++) {
      // Keep a clear core round the camera so rain never falls inside the cab.
      let x = 0;
      let z = 0;
      do {
        x = (rnd() - 0.5) * RAIN_BOX;
        z = (rnd() - 0.5) * RAIN_BOX;
      } while (x * x + z * z < 16);
      this.rainBase[i * 3] = x;
      this.rainBase[i * 3 + 1] = rnd() * RAIN_HEIGHT;
      this.rainBase[i * 3 + 2] = z;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: 0xc8d2dc, transparent: true, opacity: 0, depthWrite: false, fog: true }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);

    if (o.sun.shadow) o.sun.shadow.autoUpdate = true;
  }

  /** Surfaces that darken and turn glossy when wet (quay concrete, decks). */
  addWetSurface(m: THREE.MeshStandardMaterial): void {
    this.wetMaterials.push({ m, color: m.color.clone(), roughness: m.roughness });
  }

  /** The harbour water: animated chop and rain-roughened surface. */
  setWater(m: THREE.MeshStandardMaterial): void {
    const noise = makeNoise(5);
    const normal = canvasTexture(
      256,
      256,
      (g) => {
        const img = g.createImageData(256, 256);
        const hgt = (x: number, y: number) => fbm(noise, x / 32, (y / 32) % 8, 8, 4);
        for (let y = 0; y < 256; y++) {
          for (let x = 0; x < 256; x++) {
            const dx = hgt(x + 1, y) - hgt(x - 1, y);
            const dy = hgt(x, (y + 1) % 256) - hgt(x, (y + 255) % 256);
            const nx = -dx * 6;
            const ny = -dy * 6;
            const len = Math.hypot(nx, ny, 1);
            const i = (y * 256 + x) * 4;
            img.data[i] = (nx / len) * 127 + 128;
            img.data[i + 1] = (ny / len) * 127 + 128;
            img.data[i + 2] = (1 / len) * 127 + 128;
            img.data[i + 3] = 255;
          }
        }
        return img;
      },
      false,
    );
    normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
    normal.repeat.set(140, 140);
    m.normalMap = normal;
    m.normalScale = new THREE.Vector2(0.4, 0.4);
    m.needsUpdate = true;
    this.water = { m, normal };
  }

  private snapToShadowTexels(p: THREE.Vector3, dir: THREE.Vector3): void {
    const cam = this.o.sun.shadow.camera;
    const texel = (cam.right - cam.left) / Math.max(this.o.sun.shadow.mapSize.x, 1);
    if (!(texel > 0)) return;
    // Light-space basis: right and up perpendicular to the light direction.
    const right = TMP_C.set(0, 1, 0).cross(dir);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.normalize();
    const up = TMP_D.copy(dir).cross(right).normalize();
    const r = p.dot(right);
    const u = p.dot(up);
    const d = p.dot(dir);
    const rs = Math.round(r / texel) * texel;
    const us = Math.round(u / texel) * texel;
    p.copy(right).multiplyScalar(rs).addScaledVector(up, us).addScaledVector(dir, d);
  }

  /**
   * Image-based reflections (Graphics › Reflections). Re-filters the sky
   * into an environment map every few seconds, or at once when the light
   * changes a lot (dusk, a squall), so wet decks, glass and paint pick up
   * the sky's real colour. The sky colours are already exposure-adapted,
   * so the reflections follow day and night with no extra calibration.
   */
  updateReflections(renderer: THREE.WebGPURenderer, dt: number): void {
    const scene = this.o.scene;
    if (!this.reflection) {
      const envScene = new THREE.Scene();
      // Same geometry and material as the visible sky, so it always matches.
      envScene.add(new THREE.Mesh(this.sky.geometry, this.sky.material));
      const ground = new THREE.Mesh(new THREE.CircleGeometry(800, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x3a3d3f, fog: false }));
      ground.position.y = -40;
      envScene.add(ground);
      this.reflection = { scene: envScene, ground, pmrem: new THREE.PMREMGenerator(renderer), target: null, timer: Infinity, darkness: -1 };
    }
    const r = this.reflection;
    r.timer += dt;
    const changed = Math.abs(this.darkness - r.darkness) > 0.08;
    if (r.timer < 6 && !changed && r.target) return;
    r.timer = 0;
    r.darkness = this.darkness;
    // The ground below the horizon: quay concrete and sea, as lit as the sky is bright.
    const day = 1 - this.darkness;
    r.ground.material.color.setRGB(0.03 + 0.17 * day, 0.035 + 0.18 * day, 0.04 + 0.19 * day, THREE.SRGBColorSpace);
    const next = r.pmrem.fromScene(r.scene, 0.02, 1, 1000);
    scene.environment = next.texture;
    scene.environmentIntensity = 0.55;
    r.target?.dispose();
    r.target = next;
  }

  clearReflections(): void {
    if (!this.reflection?.target) return;
    this.o.scene.environment = null;
    this.reflection.target.dispose();
    this.reflection.target = null;
  }

  /** Real-world intensity (cd) to three.js units at the current adaptation. */
  candela(cd: number): number {
    return cd * this.lightScale;
  }

  update(env: EnvironmentSystem, camera: THREE.Camera, windVelocity: { x: number; z: number }, dt: number): void {
    const s = env.state;
    const camPos = camera.getWorldPosition(TMP_A);
    const pose = env.cranePose;

    // --- Eye adaptation: the night scene is exposed for the floodlit areas.
    const flood = s.light.floodlights.DOCK ? 25 : 0;
    const adaptLux = s.light.naturalLux + flood + 0.02;
    const target = Math.min(Math.max(Math.pow(ADAPT_REF / adaptLux, 0.62), 1), 400);
    this.adaptation += (target - this.adaptation) * (1 - Math.exp(-dt / 1.5));
    if (!Number.isFinite(this.adaptation)) this.adaptation = target;
    this.lightScale = UNITS_PER_LUX * this.adaptation;
    this.darkness = 1 - smoothstep(30, 2500, s.light.naturalLux);

    // --- Sun and sky light.
    const sd = s.sun.direction;
    const sun = this.o.sun;
    const up = s.sun.elevationDeg > -4;
    // At night the directional light becomes faint moonlight from the south-west.
    const dir = up ? TMP_B.set(sd.x, Math.max(sd.y, 0.05), sd.z) : TMP_B.set(-0.4, 0.6, 0.5);
    dir.normalize();
    // The shadow camera follows the crane along the quay, snapped to whole shadow-map texels
    // so the shadows of fixed things do not crawl as the gantry travels.
    sun.target.position.set(10, this.o.groundY, pose.gantryZ);
    this.snapToShadowTexels(sun.target.position, dir);
    sun.position.copy(sun.target.position).addScaledVector(dir, 200);
    const warm = smoothstep(0, 25, s.sun.elevationDeg);
    if (up) sun.color.setRGB(1, 0.62 + 0.33 * warm, 0.38 + 0.5 * warm);
    else sun.color.setRGB(0.62, 0.7, 0.95);
    sun.intensity = up ? s.light.directLux * this.lightScale : 0.002 * (1 - s.weather.cloudCover) * this.lightScale * 4000;
    sun.shadow.autoUpdate = s.light.sunShadows;
    const flash = s.flash * this.flashScale;
    const hemi = this.o.hemi;
    // With sky reflections on, the environment map supplies part of the ambient light.
    const ambientShare = this.reflection?.target ? 1 - 0.25 * (1 - this.darkness) : 1;
    hemi.intensity = Math.max(s.light.skyLux * this.lightScale * 1.5, 0.035) * ambientShare + flash * 3;

    // --- Sky colours (a few times a second, or at once during lightning).
    this.skyTimer += dt;
    if (this.skyTimer > 0.25 || flash > 0.02) {
      this.skyTimer = 0;
      this.paintSky(s, hemi);
    }
    this.sky.position.copy(camPos);
    this.stars.position.copy(camPos);
    this.clouds.position.copy(camPos);
    const day = smoothstep(-10, 6, s.sun.elevationDeg);
    this.stars.material.opacity = (1 - day) * (1 - s.weather.cloudCover) * smoothstep(2000, 8000, s.weather.visibility);
    this.stars.visible = this.stars.material.opacity > 0.01;
    this.cloudSpin += (dt * Math.hypot(windVelocity.x, windVelocity.z)) / 4000;
    this.clouds.rotation.y = this.cloudSpin;
    const cloudBright = 0.06 + 0.94 * day;
    this.clouds.material.color.setRGB(cloudBright, cloudBright * (0.86 + 0.14 * warm), cloudBright * (0.78 + 0.22 * warm));
    this.clouds.material.opacity = (0.25 + 0.75 * s.weather.cloudCover) * smoothstep(150, 1500, s.weather.visibility);
    this.sunDisc.position.copy(camPos).addScaledVector(TMP_C.set(sd.x, sd.y, sd.z), 800);
    this.sunDisc.lookAt(camPos);
    this.sunDisc.visible = s.sun.elevationDeg > -3;
    this.sunDisc.material.opacity = (1 - 0.92 * s.weather.cloudCover) * smoothstep(300, 3000, s.weather.visibility);
    this.sunDisc.material.color.setRGB(1, 0.7 + 0.3 * warm, 0.5 + 0.5 * warm);
    this.moonDisc.position.copy(camPos).addScaledVector(TMP_C.set(-0.4, 0.6, 0.5).normalize(), 800);
    this.moonDisc.lookAt(camPos);
    this.moonDisc.visible = day < 0.6;
    this.moonDisc.material.opacity = (1 - day) * (1 - 0.9 * s.weather.cloudCover);

    // --- Fog follows meteorological visibility.
    const far = Math.min(this.o.clearFogFar, Math.max(s.weather.visibility * 1.2, 60));
    this.fog.far = far;
    this.fog.near = Math.min(far * 0.04, 30);

    // --- Floodlights.
    const on = s.light.floodlights;
    const lampGlow = on.DOCK ? 2.2 + 1.5 * this.darkness : 0;
    this.lampHeads.emissiveIntensity = lampGlow;
    this.craneLamps.emissiveIntensity = on.CRANE ? 2.2 + 1.5 * this.darkness : 0;
    const poolOpacity = on.DOCK ? 0.15 * this.darkness : 0;
    this.pools.material.opacity = poolOpacity;
    this.pools.visible = poolOpacity > 0.005;
    const haze = Math.min(1, smoothstep(3000, 200, s.weather.visibility) + s.weather.rain * 0.6) * this.darkness;
    if (this.dockBeams) {
      this.dockBeams.material.opacity = on.DOCK ? 0.012 + 0.05 * haze : 0;
      this.dockBeams.visible = on.DOCK && this.darkness > 0.2;
    }

    // Nearest dock masts to the crane get the real spotlights.
    if (this.dockSpots.length) {
      const ranked = this.dockFixtures.slice().sort((a, b) => Math.abs(a.position.z - pose.gantryZ) + Math.abs(a.position.x) * 0.3 - (Math.abs(b.position.z - pose.gantryZ) + Math.abs(b.position.x) * 0.3));
      this.dockSpots.forEach((sp, i) => {
        const f = ranked[i];
        sp.light.position.set(f.position.x, this.o.groundY + f.position.y, f.position.z);
        sp.light.target.position.set(f.position.x + 14, this.o.groundY, f.position.z);
        sp.light.angle = 1.1;
        sp.light.intensity = on.DOCK ? this.candela(f.intensityCd) : 0;
      });
    }
    // Boom floodlights: one over the ship, one over the lanes.
    const boom = env.lighting.fixtures.filter((f) => f.group === 'CRANE');
    const groups = [boom.filter((f) => f.position.x > 10), boom.filter((f) => f.position.x <= 10)];
    this.boomSpots.forEach((sp, i) => {
      const g = groups[i];
      if (!g.length) return;
      const x = g.reduce((a, f) => a + f.position.x, 0) / g.length;
      const y = g[0].position.y - 1.8;
      const cd = g.reduce((a, f) => a + f.intensityCd, 0);
      sp.light.position.set(x, y, pose.gantryZ);
      sp.light.target.position.set(x, 0, pose.gantryZ);
      sp.light.angle = i === 0 ? 0.75 : 0.85;
      sp.light.intensity = on.CRANE ? this.candela(cd) : 0;
      if (sp.beam) {
        sp.beam.position.set(x, y, pose.gantryZ);
        sp.beam.scale.set(i === 0 ? 1.3 : 1, 1, 1);
        sp.beam.visible = on.CRANE && this.darkness > 0.2;
        (sp.beam.material as THREE.MeshBasicMaterial).opacity = 0.012 + 0.05 * haze;
      }
    });
    // Ship deck lights: the fixture nearest the crane gets the real light.
    if (this.shipSpot && this.shipFixtures.length) {
      let best = this.shipFixtures[0];
      for (const f of this.shipFixtures) if (Math.abs(f.position.z - pose.gantryZ) < Math.abs(best.position.z - pose.gantryZ)) best = f;
      this.shipSpot.light.position.set(best.position.x, best.position.y, best.position.z);
      this.shipSpot.light.target.position.set(best.position.x, 0, best.position.z - Math.sign(best.position.z - pose.gantryZ || 1) * 20);
      this.shipSpot.light.angle = 1.0;
      this.shipSpot.light.intensity = on.SHIP ? this.candela(best.intensityCd * 2) : 0;
    }

    // --- Rain streaks.
    const rain = s.weather.rain;
    this.rain.visible = rain > 0.02;
    if (this.rain.visible) this.updateRain(rain, camPos, windVelocity, dt, s);

    // --- Wet surfaces and water.
    const wet = s.weather.wetness;
    for (const w of this.wetMaterials) {
      w.m.color.copy(w.color).multiplyScalar(1 - 0.38 * wet);
      w.m.roughness = w.roughness - (w.roughness - 0.32) * wet;
    }
    if (this.water) {
      const speed = Math.hypot(windVelocity.x, windVelocity.z);
      this.waterDrift.x += (windVelocity.x * 0.004 + 0.002) * dt;
      this.waterDrift.y += (windVelocity.z * 0.004 + 0.001) * dt;
      this.water.normal.offset.copy(this.waterDrift);
      const chop = 0.25 + Math.min(s.waveHeight, 1.2) * 0.9 + rain * 0.5;
      this.water.m.normalScale.set(chop, chop);
      this.water.m.roughness = 0.12 + 0.35 * rain + 0.02 * speed;
    }
  }

  /** Register the ship's deck floodlights (they get a real light near the crane). */
  addShipFixtures(fixtures: Fixture[]): void {
    this.shipFixtures.push(...fixtures);
  }

  private updateRain(rain: number, cam: THREE.Vector3, wind: { x: number; z: number }, dt: number, s: EnvironmentState): void {
    const fallSpeed = 9;
    this.rainFall += fallSpeed * dt;
    const count = this.rainBase.length / 3;
    const active = Math.floor(count * Math.min(1, 0.25 + rain));
    this.rain.geometry.setDrawRange(0, active * 2);
    // Streak length is how far a drop moves in a ~1/30 s exposure; wind slants it.
    const len = 0.9 + rain * 0.5;
    const sx = (wind.x / fallSpeed) * len;
    const sz = (wind.z / fallSpeed) * len;
    const p = this.rainPos;
    const b = this.rainBase;
    const half = RAIN_BOX / 2;
    const driftX = (wind.x * this.rainFall) / fallSpeed;
    const driftZ = (wind.z * this.rainFall) / fallSpeed;
    for (let i = 0; i < active; i++) {
      const y = cam.y + RAIN_HEIGHT * 0.6 - ((((b[i * 3 + 1] + this.rainFall) % RAIN_HEIGHT) + RAIN_HEIGHT) % RAIN_HEIGHT);
      const x = cam.x + wrap(b[i * 3] + driftX - cam.x, half);
      const z = cam.z + wrap(b[i * 3 + 2] + driftZ - cam.z, half);
      const k = i * 6;
      p[k] = x;
      p[k + 1] = y;
      p[k + 2] = z;
      p[k + 3] = x - sx;
      p[k + 4] = y + len;
      p[k + 5] = z - sz;
    }
    this.rain.geometry.attributes.position.needsUpdate = true;
    const lit = Math.max(1 - this.darkness, s.light.floodlights.DOCK ? 0.55 : 0.1);
    this.rain.material.opacity = (0.15 + 0.25 * rain) * lit;
  }

  private paintSky(s: EnvironmentState, hemi: THREE.HemisphereLight): void {
    const el = s.sun.elevationDeg;
    const day = smoothstep(-12, 8, el);
    const twilight = Math.max(0, 1 - Math.abs(el - 1) / 12);
    const cloud = s.weather.cloudCover;
    const fogK = smoothstep(4000, 250, s.weather.visibility);
    const flash = s.flash * this.flashScale;
    const nightGlow = s.light.floodlights.DOCK ? 1 : 0;

    // Zenith and horizon colours through the day (sRGB).
    const zen = TMP_COL_A.setRGB(lerp(0.012, 0.26, day), lerp(0.018, 0.48, day), lerp(0.05, 0.84, day));
    const hor = TMP_COL_B.setRGB(lerp(0.05, 0.74, day), lerp(0.06, 0.83, day), lerp(0.09, 0.93, day));
    // Twilight: the whole horizon warms and the zenith deepens.
    hor.lerp(TMP_COL_C.setRGB(0.98 * (0.35 + 0.65 * day), 0.62 * (0.35 + 0.65 * day), 0.42 * (0.35 + 0.65 * day)), twilight * 0.55 * (1 - cloud));
    zen.multiplyScalar(1 - 0.3 * twilight);
    // Port light pollution warms the night horizon.
    hor.r += 0.05 * nightGlow * (1 - day);
    hor.g += 0.035 * nightGlow * (1 - day);
    hor.b += 0.02 * nightGlow * (1 - day);
    // Overcast: everything toward a flat grey at the day's brightness.
    const grey = lerp(0.04, 0.68, day);
    zen.lerp(TMP_COL_C.setRGB(grey * 0.92, grey * 0.95, grey), cloud * 0.85);
    hor.lerp(TMP_COL_C.setRGB(grey, grey * 1.01, grey * 1.03), cloud * 0.8);
    const glow = TMP_COL_D.setRGB(1, 0.55 + 0.35 * day, 0.3 + 0.4 * day);
    const fogCol = TMP_COL_E.copy(hor);
    if (nightGlow && fogK > 0) fogCol.lerp(TMP_COL_C.setRGB(0.32, 0.26, 0.18), fogK * (1 - day) * 0.7);
    const sd = s.sun.direction;
    const pos = this.sky.geometry.attributes.position;
    const c = TMP_COL_F;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) / 900;
      const y = pos.getY(i) / 900;
      const z = pos.getZ(i) / 900;
      const h = Math.max(y, 0);
      c.copy(hor).lerp(zen, Math.pow(h, 0.4));
      if (y < 0) c.copy(fogCol).multiplyScalar(0.85);
      const toSun = Math.max(x * sd.x + y * sd.y + z * sd.z, 0);
      const glowAmt = (Math.pow(toSun, 8) * (0.55 * twilight + 0.25 * day) + Math.pow(toSun, 2.5) * 0.35 * twilight * (1 - h)) * (1 - cloud * 0.85);
      c.lerp(glow, Math.min(glowAmt, 1));
      c.lerp(fogCol, fogK * (1 - h * 0.5));
      if (flash > 0) c.addScalar(flash * 0.6);
      // Colours above are sRGB; the vertex buffer wants linear.
      this.skyColors[i * 3] = srgbToLinear(c.r);
      this.skyColors[i * 3 + 1] = srgbToLinear(c.g);
      this.skyColors[i * 3 + 2] = srgbToLinear(c.b);
    }
    this.sky.geometry.attributes.color.needsUpdate = true;
    this.fog.color.setRGB(fogCol.r, fogCol.g, fogCol.b, THREE.SRGBColorSpace);
    hemi.color.setRGB(lerp(0.32, 0.87, day), lerp(0.36, 0.91, day), lerp(0.55, 0.95, day), THREE.SRGBColorSpace);
    hemi.groundColor.setRGB(lerp(0.12, 0.29, day), lerp(0.11, 0.29, day), lerp(0.1, 0.27, day), THREE.SRGBColorSpace);
  }
}

const RAIN_BOX = 70;
const RAIN_HEIGHT = 40;
const wrap = (v: number, half: number) => ((((v + half) % (2 * half)) + 2 * half) % (2 * half)) - half;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const srgbToLinear = (c: number) => {
  const v = Math.min(Math.max(c, 0), 2);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const TMP_A = new THREE.Vector3();
const TMP_B = new THREE.Vector3();
const TMP_C = new THREE.Vector3();
const TMP_D = new THREE.Vector3();
const TMP_COL_A = new THREE.Color();
const TMP_COL_B = new THREE.Color();
const TMP_COL_C = new THREE.Color();
const TMP_COL_D = new THREE.Color();
const TMP_COL_E = new THREE.Color();
const TMP_COL_F = new THREE.Color();
