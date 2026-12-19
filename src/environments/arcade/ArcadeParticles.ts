import * as THREE from 'three/webgpu';

/** One burst's look. Colours are picked per particle from the palette. */
export interface BurstOptions {
  count: number;
  palette: number[];
  /** Initial speed range, m/s. */
  speed: [number, number];
  /** Bias of the launch direction (added to a random unit vector, then normalised). */
  up?: number;
  /** Spread the spawn points over a box this size, m. */
  spread?: { x: number; y: number; z: number };
  life: [number, number];
  size: [number, number];
  gravity?: number;
  drag?: number;
  /** Brightness multiplier (above 1 blooms). */
  glow?: number;
  /** Stretch along the velocity (sparks and streaks). */
  stretch?: number;
}

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  gravity: number;
  drag: number;
  stretch: number;
  r: number;
  g: number;
  b: number;
  spin: number;
}

interface Ring {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxScale: number;
}

const MAX = 1400;
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();
const Y = new THREE.Vector3(0, 1, 0);
const hidden = new THREE.Matrix4().makeScale(0, 0, 0);

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * Arcade particles: one additive instanced mesh for every spark, confetti
 * scrap and firework star (WebGPU has no sized points), plus expanding
 * shockwave rings. Purely visual, updated on the CPU each frame.
 */
export class ArcadeParticles {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly particles: Particle[] = [];
  private readonly rings: Ring[] = [];
  private readonly ringGeo = new THREE.RingGeometry(0.85, 1, 48);
  private readonly pending: Array<{ at: number; fn: () => void }> = [];
  private time = 0;
  /** Reduced motion: fewer, calmer particles. */
  calm = false;

  constructor() {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX; i++) {
      this.mesh.setMatrixAt(i, hidden);
      this.mesh.setColorAt(i, tmpC.set(0));
    }
    this.mesh.count = 0;
    this.group.add(this.mesh);
  }

  burst(at: { x: number; y: number; z: number }, o: BurstOptions): void {
    const n = Math.round(this.calm ? o.count * 0.35 : o.count);
    const glow = o.glow ?? 2.2;
    for (let i = 0; i < n && this.particles.length < MAX; i++) {
      tmpV.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
      tmpV.y += o.up ?? 0;
      tmpV.normalize().multiplyScalar(rand(o.speed[0], o.speed[1]));
      tmpC.setHex(o.palette[Math.floor(Math.random() * o.palette.length)]);
      const life = rand(o.life[0], o.life[1]);
      const sp = o.spread;
      this.particles.push({
        x: at.x + (sp ? rand(-sp.x, sp.x) / 2 : 0),
        y: at.y + (sp ? rand(-sp.y, sp.y) / 2 : 0),
        z: at.z + (sp ? rand(-sp.z, sp.z) / 2 : 0),
        vx: tmpV.x,
        vy: tmpV.y,
        vz: tmpV.z,
        life,
        maxLife: life,
        size: rand(o.size[0], o.size[1]),
        gravity: o.gravity ?? 9.8,
        drag: o.drag ?? 0.6,
        stretch: o.stretch ?? 0,
        r: tmpC.r * glow,
        g: tmpC.g * glow,
        b: tmpC.b * glow,
        spin: rand(-12, 12),
      });
    }
  }

  /** A flat shockwave ring expanding on the ground or a deck. */
  ring(at: { x: number; y: number; z: number }, color: number, maxScale = 9, life = 0.6): void {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2.5), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(at.x, at.y + 0.1, at.z);
    mesh.scale.setScalar(0.5);
    this.group.add(mesh);
    this.rings.push({ mesh, life, maxLife: life, maxScale });
  }

  /** Run something a little later (staggered fireworks). */
  later(seconds: number, fn: () => void): void {
    this.pending.push({ at: this.time + seconds, fn });
  }

  update(dt: number): void {
    if (dt <= 0) return;
    this.time += dt;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i].at <= this.time) {
        const p = this.pending.splice(i, 1)[0];
        p.fn();
      }
    }
    let w = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k - p.gravity * dt;
      p.vz *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      this.particles[w++] = p;
    }
    this.particles.length = w;
    for (let i = 0; i < w; i++) {
      const p = this.particles[i];
      const f = p.life / p.maxLife;
      const s = p.size * (0.35 + 0.65 * f);
      tmpP.set(p.x, p.y, p.z);
      if (p.stretch > 0) {
        tmpV.set(p.vx, p.vy, p.vz);
        const speed = tmpV.length();
        tmpQ.setFromUnitVectors(Y, speed > 1e-3 ? tmpV.divideScalar(speed) : Y);
        tmpS.set(s * 0.5, s + speed * p.stretch, s * 0.5);
      } else {
        tmpQ.setFromAxisAngle(tmpV.set(0.3, 1, 0.5).normalize(), p.spin * (p.maxLife - p.life));
        tmpS.set(s, s * 0.25, s);
      }
      tmpM.compose(tmpP, tmpQ, tmpS);
      this.mesh.setMatrixAt(i, tmpM);
      // Fade by darkening (additive blending: black adds nothing).
      this.mesh.setColorAt(i, tmpC.setRGB(p.r * f, p.g * f, p.b * f));
    }
    this.mesh.count = w;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      const f = Math.max(0, r.life / r.maxLife);
      r.mesh.scale.setScalar(0.5 + (1 - f) * r.maxScale);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = f;
      if (r.life <= 0) {
        this.group.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        this.rings.splice(i, 1);
      }
    }
  }
}
