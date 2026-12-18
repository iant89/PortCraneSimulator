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
 * quality may differ. Resolution, shadows, tone mapping and post effects
 * are then managed live by FrameRenderer.
 */
export const createRenderer = async (canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<RendererHandle> => {
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const forceWebGL = preference === 'webgl' || !hasWebGPU;
  const gfx = effectiveGraphics(getActiveGraphics());
  const renderer = new WebGPURenderer({ canvas, antialias: gfx.antialias, forceWebGL });
  await renderer.init();
  const backend: RendererBackend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  renderer.shadowMap.enabled = gfx.shadows;
  return { renderer, backend };
};
