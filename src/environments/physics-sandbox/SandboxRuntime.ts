import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createRenderer, type RendererBackend, type RendererPreference } from '../../engine/rendering/createRenderer';
import { SimulationRunner } from '../../engine/simulation/SimulationRunner';
import { PHYSICS_FREQUENCY } from '../../engine/simulation/constants';
import { CraneSimulation, interpolateCraneRenderState, type CraneRenderState, type CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import type { AntiSwayLevel, CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import type { WindSettings } from '../../gameplay/environment/WindSystem';
import { GamepadSource, InputSystem, KeyboardSource, VirtualJoystickSource } from '../../gameplay/input/InputSystem';
import { SandboxScene, type CameraMode } from './SandboxScene';
import type { WebGPURenderer } from 'three/webgpu';

/** Emulated render frame rates for testing frame-rate independence in the browser (spec §32.3). */
export type FrameRateMode = 'native' | 120 | 90 | 60 | 30 | 20 | 'variable';

export interface FrameStats {
  backend: RendererBackend | 'starting';
  renderFps: number;
  physicsHz: number;
  stepsLastFrame: number;
  alpha: number;
  frameDeltaMs: number;
  clampedFrames: number;
  droppedTime: number;
  paused: boolean;
  hiddenPause: boolean;
}

export interface SwingSample {
  t: number;
  x: number;
  z: number;
  trolleyV: number;
}

export interface TelemetrySnapshot {
  state: CraneSimulationState;
  stats: FrameStats;
  history: SwingSample[];
}

const HISTORY_SECONDS = 40;
const HISTORY_INTERVAL = 0.05;

/**
 * Drives the production CraneSimulation in the browser: fixed-step physics,
 * interpolated rendering, input devices, camera modes, frame-rate emulation
 * and telemetry publishing.
 */
export class SandboxRuntime {
  readonly sim: CraneSimulation;
  readonly runner: SimulationRunner<CraneRenderState>;
  readonly input = new InputSystem();
  readonly joysticks = new VirtualJoystickSource();
  private readonly keyboard: KeyboardSource;
  private scene: SandboxScene;
  private renderer?: WebGPURenderer;
  private orbit?: OrbitControls;
  private raf = 0;
  private lastFrameTime: number | null = null;
  private lastPresented = 0;
  private nextVariableInterval = 16;
  private stallUntil = 0;
  private disposed = false;
  private hiddenPause = false;
  private userPaused = false;
  private readonly listeners = new Set<(t: TelemetrySnapshot) => void>();
  private publishTimer = 0;
  private history: SwingSample[] = [];
  private lastHistoryTime = -Infinity;
  private fpsEma = 60;
  private readonly cleanup: Array<() => void> = [];
  private renderState: CraneRenderState;

  cameraMode: CameraMode = 'cab';
  frameRateMode: FrameRateMode = 'native';
  stats: FrameStats = {
    backend: 'starting',
    renderFps: 0,
    physicsHz: PHYSICS_FREQUENCY,
    stepsLastFrame: 0,
    alpha: 0,
    frameDeltaMs: 0,
    clampedFrames: 0,
    droppedTime: 0,
    paused: false,
    hiddenPause: false,
  };

  constructor(crane: CraneConfig, container: ContainerInstance) {
    this.sim = new CraneSimulation({ crane, container, initialTrolleyPosition: 6, initialCableLength: 28 });
    this.runner = new SimulationRunner(this.sim, interpolateCraneRenderState);
    this.renderState = this.sim.snapshot();
    this.keyboard = new KeyboardSource(window);
    this.keyboard.onAction = (a) => {
      if (a === 'emergencyStop') this.input.toggleEmergencyStop();
      if (a === 'spreaderLock') this.input.requestSpreaderLock();
      if (a === 'spreaderUnlock') this.input.requestSpreaderUnlock();
      this.publish();
    };
    this.input.addSource(this.keyboard);
    this.input.addSource(this.joysticks);
    this.input.addSource(new GamepadSource());
    this.sim.setInputProvider(() => this.input.sample());
    this.scene = new SandboxScene(crane, container);
  }

  async mount(canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<void> {
    const { renderer, backend } = await createRenderer(canvas, preference);
    if (this.disposed) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    this.stats.backend = backend;
    this.orbit = new OrbitControls(this.scene.cameras.orbit, canvas);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.orbit.target.copy(this.scene.focusPoint(this.renderState));

    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      this.scene.resize(w, h);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    this.cleanup.push(() => ro.disconnect());

    // Cab inspection: drag to look around inside the cab.
    let dragging = false;
    let lx = 0;
    let ly = 0;
    const down = (e: PointerEvent) => {
      if (this.cameraMode !== 'cab') return;
      dragging = true;
      lx = e.clientX;
      ly = e.clientY;
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      this.scene.cabYaw = Math.max(-1.6, Math.min(1.6, this.scene.cabYaw - (e.clientX - lx) * 0.004));
      this.scene.cabPitch = Math.max(-1.5, Math.min(0.3, this.scene.cabPitch - (e.clientY - ly) * 0.004));
      lx = e.clientX;
      ly = e.clientY;
    };
    const up = () => (dragging = false);
    canvas.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    this.cleanup.push(() => {
      canvas.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    });

    // Spec §16.2: pause safely while the tab is hidden; resume without catch-up.
    const onVisibility = () => {
      this.hiddenPause = document.hidden;
      this.applyPause();
      this.lastFrameTime = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));

    this.setCameraMode(this.cameraMode);
    this.raf = requestAnimationFrame(this.frame);
  }

  private applyPause(): void {
    if (this.hiddenPause || this.userPaused) this.runner.pause();
    else this.runner.resume();
    this.stats.paused = this.userPaused;
    this.stats.hiddenPause = this.hiddenPause;
  }

  private readonly frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!this.renderer) return;

    // Frame-rate emulation: skip animation frames to present at the chosen rate.
    if (now < this.stallUntil) return;
    if (this.lastFrameTime !== null) {
      const since = now - this.lastPresented;
      if (typeof this.frameRateMode === 'number' && since < 1000 / this.frameRateMode - 1) return;
      if (this.frameRateMode === 'variable' && since < this.nextVariableInterval) return;
    }
    this.nextVariableInterval = 8 + Math.random() * 62;

    const deltaMs = this.lastFrameTime === null ? 0 : now - this.lastFrameTime;
    this.lastFrameTime = now;
    this.lastPresented = now;

    const result = this.runner.frame(deltaMs / 1000);
    this.renderState = result.renderState;
    if (result.clamped) this.stats.clampedFrames++;
    if (deltaMs > 0) this.fpsEma += (1000 / deltaMs - this.fpsEma) * 0.08;
    this.stats.renderFps = this.fpsEma;
    this.stats.stepsLastFrame = result.steps;
    this.stats.alpha = result.alpha;
    this.stats.frameDeltaMs = deltaMs;
    this.stats.droppedTime = this.runner.loop.droppedTime;

    const state = this.sim.state;
    if (state.time - this.lastHistoryTime >= HISTORY_INTERVAL) {
      this.lastHistoryTime = state.time;
      this.history.push({ t: state.time, x: state.load.swingAngleX, z: state.load.swingAngleZ, trolleyV: state.trolley.velocity });
      const cutoff = state.time - HISTORY_SECONDS;
      while (this.history.length && this.history[0].t < cutoff) this.history.shift();
    }

    this.scene.update(this.renderState, state.input, state.wind.velocityAtLoad);
    if (this.cameraMode === 'orbit' && this.orbit) {
      const focus = this.scene.focusPoint(this.renderState);
      const delta = focus.clone().sub(this.orbit.target).multiplyScalar(0.08);
      this.orbit.target.add(delta);
      this.scene.cameras.orbit.position.add(delta);
      this.orbit.update();
    }
    this.renderer.render(this.scene.scene, this.scene.cameras[this.cameraMode]);

    if (now - this.publishTimer > 100) {
      this.publishTimer = now;
      this.publish();
    }
  };

  subscribe(listener: (t: TelemetrySnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  private snapshot(): TelemetrySnapshot {
    return { state: this.sim.state, stats: { ...this.stats }, history: this.history.slice() };
  }

  publish(): void {
    const snap = this.snapshot();
    this.listeners.forEach((l) => l(snap));
  }

  // --- Controls exposed to the UI -------------------------------------------

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    if (this.orbit) this.orbit.enabled = mode === 'orbit';
  }

  setFrameRateMode(mode: FrameRateMode): void {
    this.frameRateMode = mode;
  }

  /** Simulate a browser stall (e.g. a long GC pause or a frozen tab). */
  injectStall(ms: number): void {
    this.stallUntil = performance.now() + ms;
  }

  setPaused(paused: boolean): void {
    this.userPaused = paused;
    this.applyPause();
    this.lastFrameTime = null;
    this.publish();
  }

  setCraneConfig(config: CraneConfig, applyInstalledAntiSway: boolean): void {
    this.sim.setCraneConfig(config, applyInstalledAntiSway);
    this.scene.setCraneConfig(config);
    this.publish();
  }

  setAntiSwayLevel(level: AntiSwayLevel): void {
    this.sim.setAntiSwayLevel(level);
    this.publish();
  }

  setContainer(container: ContainerInstance): void {
    const typeChanged = container.type.id !== this.sim.container.type.id || container.containerId !== this.sim.container.containerId;
    this.sim.setContainer(container);
    if (typeChanged) {
      this.scene.setContainer(container);
      this.sim.hangAtRest(this.sim.state.cable.length);
      this.runner.resync();
    }
    this.publish();
  }

  setWind(settings: Partial<WindSettings>): void {
    this.sim.setWind(settings);
    this.publish();
  }

  /** Reset the load to hang still at a given cable length (adjustable cable length, spec §32.3). */
  hangAt(cableLength: number): void {
    this.sim.hangAtRest(cableLength);
    this.runner.resync();
    this.history = [];
    this.lastHistoryTime = -Infinity;
    this.publish();
  }

  toggleEmergencyStop(): void {
    this.input.toggleEmergencyStop();
    this.publish();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.keyboard.dispose();
    this.cleanup.forEach((c) => c());
    this.orbit?.dispose();
    this.renderer?.dispose();
    this.listeners.clear();
  }
}
