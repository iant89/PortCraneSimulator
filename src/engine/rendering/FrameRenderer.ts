import * as THREE from 'three/webgpu';
import { pass } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { DynamicResolution } from './DynamicResolution';
import { effectiveGraphics, liveGraphics, type EffectiveGraphics } from './graphicsQuality';
import type { RendererBackend } from './createRenderer';

type BloomNode = ReturnType<typeof bloom>;
type ScenePass = ReturnType<typeof pass>;

export interface RenderStats {
  /** Current device pixel ratio actually rendered. */
  pixelRatio: number;
  /** Adaptive resolution multiplier, 0.6..1. */
  dynamicScale: number;
  drawCalls: number;
  triangles: number;
  bloom: boolean;
}

/**
 * Presents frames (Stage 9 advanced lighting and performance). Owns the
 * renderer's output stage: filmic tone mapping (so floodlights and the sun
 * roll off instead of clipping), optional bloom round bright lamps, the
 * render resolution (user scale × adaptive scale × device cap) and the frame
 * cap. It follows the Graphics settings live; anti-aliasing and shadows
 * on/off still need a restart because they are fixed when the renderer and
 * its shaders are created.
 *
 * WebGPU and WebGL2 run this identically; on WebGL2 the pixel ratio is
 * capped slightly lower (spec §32.5).
 */
export class FrameRenderer {
  private gfx: EffectiveGraphics;
  private post: THREE.RenderPipeline | null = null;
  private scenePass: ScenePass | null = null;
  private bloomNode: BloomNode | null = null;
  private readonly dynamic = new DynamicResolution();
  private readonly unsubscribe: () => void;
  private lastPresent = -Infinity;
  /** Bloom strength multiplier from the scene (stronger at night when lamps dominate). */
  bloomStrength = 0.35;
  /** Set by the runtime: the sun shadow map resolution changed. */
  onShadowMapSize?: (mapSize: number) => void;
  readonly stats: RenderStats = { pixelRatio: 1, dynamicScale: 1, drawCalls: 0, triangles: 0, bloom: false };

  constructor(
    readonly renderer: THREE.WebGPURenderer,
    readonly backend: RendererBackend,
    private readonly scene: THREE.Scene,
  ) {
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.gfx = effectiveGraphics(liveGraphics.value);
    this.unsubscribe = liveGraphics.subscribe((s) => this.apply(effectiveGraphics(s)));
  }

  get graphics(): EffectiveGraphics {
    return this.gfx;
  }

  private apply(g: EffectiveGraphics): void {
    const prev = this.gfx;
    this.gfx = g;
    if (!g.adaptiveResolution) this.dynamic.reset();
    this.updatePixelRatio();
    // Shadows on/off and anti-aliasing are fixed when the renderer is created (shader variants); the map size is live.
    this.onShadowMapSize?.(g.shadowMapSize);
    if (g.bloom !== prev.bloom && !g.bloom) this.disposePost();
  }

  private updatePixelRatio(): void {
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    const cap = this.backend === 'WebGPU' ? this.gfx.pixelRatioCap : Math.min(this.gfx.pixelRatioCap, 1.5);
    const ratio = Math.max(0.35, Math.min(dpr, cap) * this.gfx.renderScale * this.dynamic.scale);
    if (Math.abs(ratio - this.renderer.getPixelRatio()) > 1e-3) this.renderer.setPixelRatio(ratio);
    this.stats.pixelRatio = ratio;
    this.stats.dynamicScale = this.dynamic.scale;
  }

  /** Re-apply the pixel ratio (call after the canvas is resized or the device ratio changes). */
  refreshResolution(): void {
    this.updatePixelRatio();
  }

  /**
   * Frame cap: whether a frame due at `now` (ms) should be presented. An
   * explicit `cap` (frame-rate emulation in the sandbox) overrides the setting.
   */
  shouldPresent(now: number, cap?: number): boolean {
    const fps = cap ?? this.gfx.frameCap;
    if (!fps) return true;
    // Allow 1 ms early so a 60 Hz display is not halved by timer jitter.
    return now - this.lastPresent >= 1000 / fps - 1;
  }

  /** A frame was presented that took `deltaMs` since the previous one. */
  presented(now: number, deltaMs: number): void {
    this.lastPresent = now;
    if (!this.gfx.adaptiveResolution) return;
    this.dynamic.setTarget(this.gfx.frameCap === 30 ? 28 : 50);
    if (this.dynamic.frame(deltaMs)) this.updatePixelRatio();
  }

  private ensurePost(camera: THREE.Camera): THREE.RenderPipeline {
    if (this.post && this.scenePass) {
      if (this.scenePass.camera !== camera) this.scenePass.camera = camera;
      return this.post;
    }
    const scenePass = pass(this.scene, camera);
    const color = scenePass.getTextureNode('output');
    // Threshold sits above lit paint and sky so only lamps, the sun disc and lightning bloom.
    const b = bloom(color, this.bloomStrength, 0.45, 0.85);
    const post = new THREE.RenderPipeline(this.renderer);
    post.outputNode = color.add(b);
    this.post = post;
    this.scenePass = scenePass;
    this.bloomNode = b;
    return post;
  }

  private disposePost(): void {
    this.bloomNode?.dispose();
    this.scenePass?.dispose();
    this.post?.dispose();
    this.post = null;
    this.scenePass = null;
    this.bloomNode = null;
  }

  render(camera: THREE.Camera): void {
    const useBloom = this.gfx.bloom;
    if (useBloom) {
      const post = this.ensurePost(camera);
      this.bloomNode!.strength.value = this.bloomStrength;
      post.render();
    } else {
      this.renderer.render(this.scene, camera);
    }
    const info = this.renderer.info.render;
    this.stats.drawCalls = info.drawCalls;
    this.stats.triangles = info.triangles;
    this.stats.bloom = useBloom;
  }

  dispose(): void {
    this.unsubscribe();
    this.disposePost();
  }
}
