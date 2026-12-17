import { WebGPURenderer } from 'three/webgpu';
import { effectiveGraphics, getActiveGraphics } from './graphicsQuality';

export type RendererPreference = 'auto' | 'webgpu' | 'webgl';
export type RendererBackend = 'WebGPU' | 'WebGL2';

export interface RendererHandle {
  renderer: WebGPURenderer;
  backend: RendererBackend;
}

/**
 * Create the renderer (spec §32.5): WebGPU when available, WebGL 2 as the
 * compatibility backend. Both run the identical simulation; only rendering
 * quality may differ.
 */
export const createRenderer = async (canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<RendererHandle> => {
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const forceWebGL = preference === 'webgl' || !hasWebGPU;
  const gfx = effectiveGraphics(getActiveGraphics());
  const renderer = new WebGPURenderer({ canvas, antialias: gfx.antialias, forceWebGL });
  await renderer.init();
  const backend: RendererBackend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  // WebGL2 keeps the same identity but trims resolution slightly (spec §32.5).
  const cap = backend === 'WebGPU' ? gfx.pixelRatioCap : Math.min(gfx.pixelRatioCap, 1.5);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, cap) * gfx.renderScale);
  renderer.shadowMap.enabled = gfx.shadows;
  return { renderer, backend };
};
