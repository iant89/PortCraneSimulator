import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createRenderer, type RendererPreference } from '../../engine/rendering/createRenderer';
import { FrameRenderer } from '../../engine/rendering/FrameRenderer';
import { ModelLoader, type LoadModelOptions, type LoadedModel } from '../../engine/assets/ModelLoader';

/**
 * Model viewer: a neutral studio (image-based room light, a key light with
 * shadows, a ground disc) for checking a GLB and its PBR textures before it
 * goes into a scene.
 */
export class ModelViewerRuntime {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.01, 2000);
  readonly loader = new ModelLoader();
  private renderer?: THREE.WebGPURenderer;
  private output?: FrameRenderer;
  private orbit?: OrbitControls;
  private model: LoadedModel | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly key = new THREE.DirectionalLight(0xffffff, 2.2);
  private readonly ground: THREE.Mesh;
  private readonly cleanup: (() => void)[] = [];
  private disposed = false;
  private frame = 0;
  private last = 0;
  /** Spin the model slowly. */
  autoRotate = false;

  constructor() {
    this.scene.background = new THREE.Color(0x1b2229);
    this.key.position.set(4, 7, 5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0005;
    this.scene.add(this.key, this.key.target);
    this.ground = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshStandardMaterial({ color: 0x3a4148, roughness: 0.9 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
  }

  async mount(canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<void> {
    const { renderer, backend } = await createRenderer(canvas, preference);
    if (this.disposed) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    renderer.shadowMap.enabled = true;
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.8;
    pmrem.dispose();
    this.output = new FrameRenderer(renderer, backend, this.scene);
    this.output.bloomStrength = 0.15;
    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      this.output?.refreshResolution();
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    this.cleanup.push(() => ro.disconnect());
    this.camera.position.set(3, 2, 4);
    this.last = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      this.frame = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      if (this.autoRotate && this.model) this.model.scene.rotation.y += dt * 0.4;
      this.mixer?.update(dt);
      this.orbit?.update();
      this.output?.render(this.camera);
    };
    this.frame = requestAnimationFrame(tick);
  }

  /** Replace the shown model. Returns it for its report. */
  async show(load: (loader: ModelLoader) => Promise<LoadedModel>): Promise<LoadedModel> {
    const next = await load(this.loader);
    if (this.disposed) {
      next.dispose();
      return next;
    }
    this.clear();
    this.model = next;
    this.scene.add(next.scene);
    if (next.animations.length) {
      this.mixer = new THREE.AnimationMixer(next.scene);
      this.mixer.clipAction(next.animations[0]).play();
    }
    this.frameModel(next.bounds);
    return next;
  }

  loadUrl(url: string, options?: LoadModelOptions) {
    return this.show((l) => l.load(url, options));
  }

  loadFiles(files: File[], options?: LoadModelOptions) {
    return this.show((l) => l.loadFiles(files, options));
  }

  /** Point the camera, key light shadow and ground at the model's bounds. */
  private frameModel(bounds: THREE.Box3): void {
    const size = bounds.getSize(new THREE.Vector3());
    const centre = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(0.01, size.length() / 2);
    // Stand the model on the ground.
    this.ground.position.set(centre.x, bounds.min.y, centre.z);
    this.ground.scale.setScalar(radius * 3);
    const cam = this.key.shadow.camera as THREE.OrthographicCamera;
    cam.left = cam.bottom = -radius * 1.5;
    cam.right = cam.top = radius * 1.5;
    cam.near = 0.01;
    cam.far = radius * 10;
    cam.updateProjectionMatrix();
    this.key.target.position.copy(centre);
    this.key.position.copy(centre).add(new THREE.Vector3(-0.8, 1, 0.35).normalize().multiplyScalar(radius * 4));
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.camera.near = Math.max(0.001, radius / 100);
    this.camera.far = radius * 100;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(centre).add(new THREE.Vector3(0.75, 0.45, 1).normalize().multiplyScalar(dist * 1.1));
    this.orbit?.target.copy(centre);
  }

  private clear(): void {
    if (!this.model) return;
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.scene.remove(this.model.scene);
    this.model.dispose();
    this.model = null;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.clear();
    for (const c of this.cleanup) c();
    this.orbit?.dispose();
    this.output?.dispose();
    this.loader.dispose();
    this.renderer?.dispose();
  }
}
