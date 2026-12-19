import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createRenderer, type RendererBackend, type RendererPreference } from '../../engine/rendering/createRenderer';
import { SimulationRunner } from '../../engine/simulation/SimulationRunner';
import { PHYSICS_FREQUENCY } from '../../engine/simulation/constants';
import { interpolateCraneRenderState, type CraneRenderState, type CraneSimulation, type CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import type { ContainerSize } from '../../gameplay/cargo/ContainerTypes';
import type { AntiSwayLevel, CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { WindSettings } from '../../gameplay/environment/WindSystem';
import { NEUTRAL_INPUT } from '../../gameplay/input/CraneInput';
import { GamepadSource, InputSystem, KeyboardSource, VirtualJoystickSource } from '../../gameplay/input/InputSystem';
import type { CameraMode, CraneScene } from './CraneScene';
import type { PerspectiveCamera, WebGPURenderer } from 'three/webgpu';
import { debugBridge, liveDebug } from '../../engine/debug/debugSettings';
import { SoundSystem } from '../../engine/audio/SoundSystem';
import { REFUSAL_TEXT, type SpreaderEvent } from '../../gameplay/spreader/SpreaderSystem';
import type { LampId } from './OperatorCab';
import type { InstrumentData } from './CabDisplays';
import { formatClock, type EnvironmentEvent, type EnvironmentOptions, type EnvironmentState } from '../../gameplay/environment/EnvironmentSystem';
import { FrameRenderer } from '../../engine/rendering/FrameRenderer';
import { liveAccessibility } from '../../engine/accessibility/accessibility';
import { haptic, liveControls } from '../../gameplay/input/controlSettings';
import { DEFAULT_KEY_BINDINGS, keyLabel } from '../../gameplay/input/InputSystem';
import * as THREE from 'three/webgpu';
import { readAlignment, type AlignmentReadout } from '../../gameplay/spreader/AlignmentSensor';
import type { LaserFrame } from './LaserGuides';

const LASER_QUAT = new THREE.Quaternion();
const LASER_EULER = new THREE.Euler(0, 0, 0, 'YXZ');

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
  /** Main-thread time spent on the frame (simulation steps, scene update, render submission), ms. */
  cpuMs: number;
  drawCalls: number;
  triangles: number;
  /** Device pixel ratio being rendered (after the user scale and adaptive resolution). */
  pixelRatio: number;
  /** Adaptive resolution multiplier, 1 = full. */
  dynamicScale: number;
}

/** A sound shown as text (accessibility captions). */
export interface SoundCaption {
  id: number;
  text: string;
  kind: 'machinery' | 'alert' | 'ambience';
  /** performance.now() when it was heard, ms. */
  at: number;
}

export interface SwingSample {
  t: number;
  x: number;
  z: number;
  trolleyV: number;
}

export interface RadioMessage {
  id: number;
  /** Shift time, s. */
  t: number;
  from: 'CMS' | 'SPREADER' | 'OPERATOR' | 'CREW' | 'SAFETY' | 'TRUCK';
  text: string;
  level: 'info' | 'ok' | 'warn';
}

/** Operator-side cab state that is not part of the crane physics. */
export interface OperatorState {
  workLights: boolean;
  wipers: boolean;
  /** Spreader laser guides projected onto the target. */
  lasers: boolean;
  horn: boolean;
  shiftTime: number;
  containersHandled: number;
  radio: RadioMessage[];
  lamps: Record<LampId, boolean>;
  /** Recent sounds, newest last (shown when captions are on). */
  captions: SoundCaption[];
}

export interface TelemetrySnapshot {
  state: CraneSimulationState;
  stats: FrameStats;
  history: SwingSample[];
  operator: OperatorState;
  environment: EnvironmentState;
  /** Alignment sensor: hoisted body against what it is about to land on. */
  alignment: AlignmentReadout;
}

const WEATHER_FORECAST: Record<string, string> = {
  CLEAR: 'clearing up, good visibility.',
  OVERCAST: 'cloud thickening, overcast.',
  RAIN: 'rain moving in. Visibility reducing, wipers on.',
  FOG: 'fog bank coming in. Visibility will drop below 500 m.',
  STORM: 'thunderstorm approaching. Strong gusts expected.',
};

const HISTORY_SECONDS = 40;
const HISTORY_INTERVAL = 0.05;

/**
 * Drives the production CraneSimulation in the browser: fixed-step physics,
 * interpolated rendering, input devices, camera modes, frame-rate emulation
 * and telemetry publishing. Each environment (sandbox, ship berth) extends
 * it with its own world and controls.
 */
export class CraneRuntime<S extends CraneScene = CraneScene> {
  readonly runner: SimulationRunner<CraneRenderState>;
  readonly input = new InputSystem();
  readonly joysticks = new VirtualJoystickSource();
  private readonly keyboard: KeyboardSource;
  private renderer?: WebGPURenderer;
  /** Output stage: tone mapping, bloom, resolution and frame cap (null until mounted). */
  output: FrameRenderer | null = null;
  private orbit?: OrbitControls;
  private raf = 0;
  private lastFrameTime: number | null = null;
  private lastPresented = 0;
  private nextVariableInterval = 16;
  private stallUntil = 0;
  private disposed = false;
  /** A camera cut scene in progress: its camera replaces the normal view and input is blocked. */
  protected cut: { camera: THREE.PerspectiveCamera } | null = null;
  private hiddenPause = false;
  private userPaused = false;
  private readonly listeners = new Set<(t: TelemetrySnapshot) => void>();
  private publishTimer = 0;
  protected history: SwingSample[] = [];
  protected lastHistoryTime = -Infinity;
  private fpsEma = 60;
  private readonly cleanup: Array<() => void> = [];
  protected renderState: CraneRenderState;
  readonly sound = new SoundSystem();
  private radioId = 0;
  private lastInstrumentDraw = 0;
  private movedSinceHook = false;
  private lastLightningWarning = -Infinity;
  private captionId = 0;
  private lastSpreaderLength = 0;
  private cpuEma = 0;
  private readonly focusTarget = new THREE.Vector3();
  operator: OperatorState = {
    workLights: false,
    wipers: false,
    lasers: false,
    horn: false,
    shiftTime: 0,
    containersHandled: 0,
    radio: [],
    lamps: { landed: false, locked: false, unlocked: true, aligned: false, estop: false, lights: false, wipers: false, horn: false },
    captions: [],
  };

  cameraMode: CameraMode = 'cab';
  alignment: AlignmentReadout;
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
    cpuMs: 0,
    drawCalls: 0,
    triangles: 0,
    pixelRatio: 1,
    dynamicScale: 1,
  };

  constructor(
    readonly sim: CraneSimulation,
    protected readonly scene: S,
  ) {
    this.runner = new SimulationRunner(this.sim, interpolateCraneRenderState);
    this.renderState = this.sim.snapshot();
    this.alignment = readAlignment(this.sim);
    // Bindings come from the menu's Controls settings (applied to DEFAULT_KEY_BINDINGS in place).
    this.keyboard = new KeyboardSource(window);
    this.keyboard.onAction = (a) => {
      if (a === 'emergencyStop') this.input.toggleEmergencyStop();
      if (a === 'spreaderLock') this.input.requestSpreaderLock();
      if (a === 'spreaderUnlock') this.input.requestSpreaderUnlock();
      if (a === 'horn') this.setHorn(true);
      if (a === 'workLights') this.toggleWorkLights();
      if (a === 'wipers') this.toggleWipers();
      if (a === 'lasers') this.toggleLasers();
      this.publish();
    };
    this.keyboard.onRelease = (a) => {
      if (a === 'horn') this.setHorn(false);
    };
    this.input.addSource(this.keyboard);
    this.input.addSource(this.joysticks);
    debugBridge.active = this;
    if (liveDebug.value.exposeRuntime) (window as unknown as { __pcs: unknown }).__pcs = this;
    const pad = new GamepadSource();
    pad.onButton = (b) => {
      if (b === 'lock') this.requestLock();
      if (b === 'unlock') this.requestUnlock();
      if (b === 'estop') this.toggleEmergencyStop();
    };
    this.input.addSource(pad);
    this.sim.setInputProvider(() => {
      const s = this.input.sample();
      // A camera cut scene is playing: the controls are locked.
      return this.cut ? { ...NEUTRAL_INPUT, emergencyStop: s.emergencyStop } : s;
    });
    this.scene.attachEnvironment(this.sim.environment);
    this.cleanup.push(
      liveControls.subscribe((c) => (this.joysticks.deadZone = c.touchDeadZone)),
      liveAccessibility.subscribe((a) => this.scene.setAccessibility(a)),
    );
    this.sound.onCaption = (c) => {
      const now = performance.now();
      const list = this.operator.captions.filter((x) => now - x.at < 4000 && x.text !== c.text);
      list.push({ id: ++this.captionId, text: c.text, kind: c.kind, at: now });
      this.operator.captions = list.slice(-4);
    };
  }

  async mount(canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<void> {
    const { renderer, backend } = await createRenderer(canvas, preference);
    if (this.disposed) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    this.stats.backend = backend;
    const output = new FrameRenderer(renderer, backend, this.scene.scene);
    output.onShadowMapSize = (size) => this.scene.setShadowQuality(size);
    this.scene.setShadowQuality(output.graphics.shadowMapSize);
    this.output = output;
    this.orbit = new OrbitControls(this.scene.cameras.orbit, canvas);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.orbit.target.copy(this.scene.focusPoint(this.renderState));

    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      output.refreshResolution();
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
      const c = liveControls.value;
      const k = 0.004 * c.lookSensitivity;
      // Keep dragging the view down to lean forward over the glass floor.
      this.scene.lookAround(-(e.clientX - lx) * k, -(e.clientY - ly) * k * (c.invertLook ? -1 : 1));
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

    // Browsers only start audio from a user gesture (iOS Safari especially).
    const unlockAudio = () => this.sound.unlock();
    window.addEventListener('pointerdown', unlockAudio, { capture: true });
    window.addEventListener('keydown', unlockAudio, { capture: true });
    window.addEventListener('touchend', unlockAudio, { capture: true });
    this.cleanup.push(() => {
      window.removeEventListener('pointerdown', unlockAudio, { capture: true });
      window.removeEventListener('keydown', unlockAudio, { capture: true });
      window.removeEventListener('touchend', unlockAudio, { capture: true });
    });

    // Spec §16.2: pause safely while the tab is hidden; resume without catch-up.
    const onVisibility = () => {
      this.hiddenPause = document.hidden;
      this.sound.setBackground(document.hidden);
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

    // Frame-rate emulation (sandbox) or the frame cap (settings): skip animation frames.
    // While paused behind a menu the scene is only a backdrop, so it drops to 15 fps to save power.
    if (now < this.stallUntil) return;
    if (this.lastFrameTime !== null) {
      const since = now - this.lastPresented;
      const cap = this.userPaused ? 15 : typeof this.frameRateMode === 'number' ? this.frameRateMode : undefined;
      if (!this.output!.shouldPresent(now, cap)) return;
      if (this.frameRateMode === 'variable' && since < this.nextVariableInterval) return;
    }
    const cpuStart = performance.now();
    this.nextVariableInterval = 8 + Math.random() * 62;

    const deltaMs = this.lastFrameTime === null ? 0 : now - this.lastFrameTime;
    this.lastFrameTime = now;
    this.lastPresented = now;

    const result = this.runner.frame((deltaMs / 1000) * liveDebug.value.timeScale);
    this.renderState = result.renderState;
    if (result.clamped) this.stats.clampedFrames++;
    // Time-weighted (half a second), so slow frame rates read true quickly.
    if (deltaMs > 0) this.fpsEma += (1000 / deltaMs - this.fpsEma) * (1 - Math.exp(-deltaMs / 500));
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

    if (result.steps > 0) this.operator.shiftTime += result.steps * this.sim.dt;
    this.handleEvents(this.sim.drainEvents());
    this.onFrame(deltaMs / 1000);
    this.updateLamps();
    this.alignment = readAlignment(this.sim);
    this.scene.setLasers(this.operator.lasers ? this.laserFrame() : null);
    this.scene.update(this.renderState, state.input, state.wind.velocityAtLoad, { lamps: this.operator.lamps }, deltaMs / 1000);
    this.handleEnvironmentEvents(this.sim.environment.drainEvents());
    // A cut scene's camera wins over the active one (quay crane or yard camera).
    const camera = this.cut?.camera ?? this.activeCamera();
    this.scene.updateEnvironment(camera, state.wind.velocityAtLoad, deltaMs / 1000);
    const env = this.sim.environment.state;
    const silent = this.userPaused || this.hiddenPause;
    this.sound.setAmbience({
      wind: silent ? 0 : state.wind.speed,
      rain: silent ? 0 : env.weather.rain,
      inCab: this.cameraMode === 'cab',
      night: 1 - Math.min(env.light.naturalLux / 2000, 1),
    });
    if (now - this.lastInstrumentDraw > 150) {
      this.lastInstrumentDraw = now;
      this.scene.updateInstruments({ ...this.instrumentData(state), alignment: this.alignment });
    }
    this.updateDriveSound(state, silent, deltaMs / 1000);
    if (this.cameraMode === 'orbit' && this.orbit) {
      const delta = this.focusTarget.copy(this.scene.focusPoint(this.renderState)).sub(this.orbit.target).multiplyScalar(0.08);
      this.orbit.target.add(delta);
      this.scene.cameras.orbit.position.add(delta);
      this.orbit.update();
    }
    const output = this.output!;
    const darkness = this.scene.envView?.darkness ?? 0;
    output.bloomStrength = 0.18 + 0.5 * darkness;
    // The tone curve rolls off floodlit highlights; open up a touch at night to keep the pools of light bright.
    this.renderer.toneMappingExposure = 1 + 0.3 * darkness;
    if (output.graphics.reflections) this.scene.envView?.updateReflections(this.renderer, deltaMs / 1000);
    else this.scene.envView?.clearReflections();
    output.render(camera);
    output.presented(now, deltaMs);
    const cpu = performance.now() - cpuStart;
    this.cpuEma += (cpu - this.cpuEma) * 0.05;
    this.stats.cpuMs = this.cpuEma;
    this.stats.drawCalls = output.stats.drawCalls;
    this.stats.triangles = output.stats.triangles;
    this.stats.pixelRatio = output.stats.pixelRatio;
    this.stats.dynamicScale = output.stats.dynamicScale;

    if (now - this.publishTimer > 100) {
      this.publishTimer = now;
      this.publish();
    }
  };

  /** Crane drive sounds from the simulated drives (not from the input: anti-sway and ramps move them too). */
  private updateDriveSound(state: CraneSimulationState, silent: boolean, dt: number): void {
    const c = this.sim.config;
    const rated = c.hoist.ratedCapacity || 1;
    const length = this.renderState.spreaderLength;
    const telescoping = dt > 0 && Math.abs(length - this.lastSpreaderLength) / dt > 0.05;
    this.lastSpreaderLength = length;
    const w = state.load.angularVelocity;
    this.sound.setDrives({
      trolley: Math.abs(state.trolley.velocity) / c.trolley.maxSpeed,
      gantry: Math.abs(state.gantry.velocity) / c.gantry.maxSpeed,
      hoist: Math.abs(state.hoist.cableVelocity) / Math.max(c.hoist.maxLowerSpeed, c.hoist.maxRaiseSpeedEmpty, 0.1),
      hoistRaising: state.hoist.cableVelocity < -0.02,
      load: state.hoist.measuredPayload / rated,
      brakes: { trolley: state.trolley.brakeEngaged, gantry: state.gantry.brakeEngaged, hoist: state.hoist.brakeEngaged },
      swingRate: Math.hypot(w.x, w.z),
      telescoping,
      driveType: c.generation <= 2 ? 'dc' : 'vfd',
      silent,
    });
  }

  /** Paused or hidden: machinery and ambience go quiet. */
  protected get silent(): boolean {
    return this.userPaused || this.hiddenPause;
  }

  /** Environment hook, once per rendered frame after the physics steps. */
  protected onFrame(_dt: number): void {}

  /** The camera rendered this frame (environments can show another view, such as a yard camera). */
  protected activeCamera(): PerspectiveCamera {
    return this.scene.cameras[this.cameraMode];
  }

  protected instrumentData(state: CraneSimulationState): InstrumentData {
    return {
      sim: state,
      mode: this.sim.isAttached ? 'LOADED' : 'EMPTY SPREADER',
      shiftTime: this.operator.shiftTime,
      earnings: null,
      cargoAssignment: null,
      crewClearance: state.container.record.state === 'SECURED' ? false : null,
      containersHandled: this.operator.containersHandled,
      conditions: this.conditionsText(),
    };
  }

  protected conditionsText(): string {
    const e = this.sim.environment.state;
    return `${formatClock(e.timeOfDay)}  ${e.weather.condition}`;
  }

  subscribe(listener: (t: TelemetrySnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  private snapshot(): TelemetrySnapshot {
    return {
      state: this.sim.state,
      stats: { ...this.stats },
      history: this.history.slice(),
      operator: { ...this.operator, radio: this.operator.radio.slice(), lamps: { ...this.operator.lamps }, captions: this.operator.captions.slice() },
      environment: this.sim.environment.snapshot(),
      alignment: this.alignment,
    };
  }

  // --- Operator events, radio and lamps ---------------------------------------

  protected radio(from: RadioMessage['from'], text: string, level: RadioMessage['level'] = 'info'): void {
    this.operator.radio.push({ id: ++this.radioId, t: this.operator.shiftTime, from, text, level });
    if (this.operator.radio.length > 30) this.operator.radio.shift();
    // Every radio call uses the same handheld two-tone key-up sound. The
    // sound system throttles bursts when several calls arrive together.
    if (!this.silent) this.sound.radioSquelch();
  }

  protected handleEvents(events: SpreaderEvent[]): void {
    if (!events.length) return;
    const lockTime = this.sim.config.spreader.twistlockTime;
    for (const e of events) {
      switch (e.type) {
        case 'LANDED':
          this.sound.clunk(0.25, 'Spreader lands on container');
          haptic(15);
          this.radio('SPREADER', 'Landed on container roof.', 'info');
          break;
        case 'LOCK_STARTED':
          this.sound.whir(lockTime);
          break;
        case 'LOCKED':
          this.sound.clunk(0.6, 'Twistlocks lock, clunk');
          haptic([20, 40, 20]);
          this.movedSinceHook = false;
          this.radio('SPREADER', `Twistlocks locked on ${e.containerId}.`, 'ok');
          break;
        case 'LOCK_ABORTED':
          this.sound.beep('Warning tone: lock aborted');
          this.radio('SPREADER', 'Lock aborted: spreader lifted while locking.', 'warn');
          break;
        case 'UNLOCK_STARTED':
          this.sound.whir(lockTime);
          break;
        case 'UNLOCKED':
          this.sound.clunk(0.6, 'Twistlocks open, clunk');
          haptic(20);
          if (this.movedSinceHook) this.operator.containersHandled++;
          this.radio('SPREADER', `Twistlocks open. ${e.containerId} released.`, 'ok');
          break;
        case 'LOCK_REFUSED':
        case 'UNLOCK_REFUSED':
          this.sound.beep(`Warning tone: ${e.type === 'LOCK_REFUSED' ? 'lock' : 'unlock'} refused`);
          this.radio('SPREADER', `${e.type === 'LOCK_REFUSED' ? 'Lock' : 'Unlock'} refused: ${REFUSAL_TEXT[e.reason]}.`, 'warn');
          break;
        case 'LIFTED':
          this.movedSinceHook = true;
          break;
        case 'PLACED':
          this.sound.clunk(Math.min(1, 0.3 + e.impactSpeed), e.impactSpeed > 0.8 ? 'Container lands hard, loud bang' : 'Container lands');
          haptic(e.impactSpeed > 0.8 ? [60, 30, 60] : 25);
          this.radio('CMS', e.impactSpeed > 0.8 ? `Hard landing (${e.impactSpeed.toFixed(2)} m/s): container damage logged.` : 'Container landed. Unlock to release.', e.impactSpeed > 0.8 ? 'warn' : 'info');
          break;
        case 'COLLISION':
          this.sound.clunk(Math.min(1, 0.4 + e.impactSpeed), 'Impact, steel on steel');
          haptic([50, 30, 80]);
          this.radio('SPREADER', `Impact ${e.impactSpeed.toFixed(2)} m/s${e.hitContainerId ? ` against ${e.hitContainerId}` : e.hitStatic ? ' against ship structure' : ''}.${e.impactSpeed > 0.8 ? ' Damage logged.' : ''}`, 'warn');
          break;
        case 'PLACEMENT_REJECTED':
          this.radio('CMS', e.reason, 'warn');
          break;
      }
    }
    this.publish();
  }

  /** Weather and lighting news on the radio; thunder follows lightning at the speed of sound. */
  protected handleEnvironmentEvents(events: EnvironmentEvent[]): void {
    for (const e of events) {
      const at = formatClock(e.clock / 3600);
      switch (e.type) {
        case 'WEATHER':
          this.radio('CMS', `${at} Met office: ${WEATHER_FORECAST[e.weather!]}`, e.weather === 'STORM' || e.weather === 'FOG' ? 'warn' : 'info');
          break;
        case 'FLOODLIGHTS':
          this.radio('CMS', e.on ? `${at} Terminal floodlights on.${this.operator.workLights ? '' : ` Switch on your work lights (${keyLabel(DEFAULT_KEY_BINDINGS.workLights[0] ?? 'KeyG')}).`}` : `${at} Terminal floodlights off.`, 'info');
          break;
        case 'PHASE':
          if (e.phase === 'SUNSET') this.radio('CMS', `${at} Sunset.`, 'info');
          if (e.phase === 'SUNRISE') this.radio('CMS', `${at} First light.`, 'info');
          break;
        case 'LIGHTNING':
          this.sound.thunder(e.distance!);
          if (e.distance! < 2500 && this.sim.environment.state.clock - this.lastLightningWarning > 1800) {
            this.lastLightningWarning = this.sim.environment.state.clock;
            this.radio('SAFETY', `Lightning ${(e.distance! / 1000).toFixed(1)} km away. Keep the spreader low and the crew off the lashing bridges.`, 'warn');
          }
          break;
      }
    }
    if (events.length) this.publish();
  }

  /** Change the shift's time of day or weather (setup screen, sandbox controls). */
  setEnvironment(options: Partial<EnvironmentOptions>): void {
    this.sim.environment.configure(options);
    this.publish();
  }

  private updateLamps(): void {
    const s = this.sim.state;
    const l = this.operator.lamps;
    l.landed = s.spreader.landed;
    l.locked = s.spreader.twistlockState === 'LOCKED';
    l.unlocked = s.spreader.twistlockState === 'UNLOCKED';
    l.aligned = !!s.spreader.alignment?.withinTolerance;
    l.estop = s.emergencyStop;
    l.lights = this.operator.workLights;
    l.wipers = this.operator.wipers;
    l.horn = this.operator.horn;
  }

  publish(): void {
    const snap = this.snapshot();
    this.listeners.forEach((l) => l(snap));
  }

  // --- Controls exposed to the UI -------------------------------------------

  /** Camera modes this crane has (CCTV only when the cab upgrade fitted one). */
  get cameraModes(): CameraMode[] {
    return this.scene.hasCctv ? ['cab', 'floor', 'spreader', 'orbit', 'side', 'cctv'] : ['cab', 'floor', 'spreader', 'orbit', 'side'];
  }

  setCameraMode(mode: CameraMode): void {
    if (!this.cameraModes.includes(mode)) mode = 'cab';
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

  setWind(settings: Partial<WindSettings>): void {
    this.sim.setWind(settings);
    this.publish();
  }

  toggleEmergencyStop(): void {
    this.input.toggleEmergencyStop();
    this.radio('OPERATOR', this.input.emergencyStopLatched ? 'EMERGENCY STOP' : 'Emergency stop reset.', this.input.emergencyStopLatched ? 'warn' : 'info');
    this.publish();
  }

  requestLock(): void {
    this.input.requestSpreaderLock();
  }

  requestUnlock(): void {
    this.input.requestSpreaderUnlock();
  }

  setSpreaderLength(length: ContainerSize): boolean {
    const changed = this.sim.setSpreaderLength(length);
    if (changed) {
      this.radio('SPREADER', `Spreader length set to ${length.replace('ft', ' ft')}.`, 'info');
      this.publish();
    }
    return changed;
  }

  setHorn(on: boolean): void {
    if (this.operator.horn === on) return;
    this.operator.horn = on;
    this.sound.unlock();
    this.sound.setHorn(on);
    this.publish();
  }

  toggleWorkLights(): void {
    this.operator.workLights = !this.operator.workLights;
    this.sim.environment.setWorkLights(this.operator.workLights);
    this.publish();
  }

  toggleLasers(): void {
    this.operator.lasers = !this.operator.lasers;
    this.publish();
  }

  /** Laser beams from the hoisted body's bottom corners to whatever is below each (render-side read of the cargo world). */
  private laserFrame(): LaserFrame {
    const r = this.renderState;
    const world = this.sim.world;
    const held = r.attachedContainerId ? world.get(r.attachedContainerId) : undefined;
    const q = held ? r.containerRotation : r.spreaderRotation;
    const pos = held ? r.containerPosition : r.spreaderPosition;
    LASER_EULER.setFromQuaternion(LASER_QUAT.set(q.x, q.y, q.z, q.w), 'YXZ');
    const yaw = LASER_EULER.y;
    const length = held ? held.instance.type.dimensions.length : r.spreaderLength;
    const width = held ? held.instance.type.dimensions.width : 2.438;
    const bottom = held ? pos.y - held.instance.type.dimensions.height / 2 : pos.y - this.sim.config.structure.spreaderHeight / 2;
    const exclude = held?.instance.containerId ?? null;
    const hit = (x: number, z: number) => world.supportBelow({ x, z, yaw, hx: 0.05, hz: 0.05 }, bottom, exclude).height;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const corners = [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ].map(([ax, az]) => {
      const lx = (ax * width) / 2;
      const lz = (az * length) / 2;
      const x = pos.x + lx * cs + lz * sn;
      const z = pos.z - lx * sn + lz * cs;
      return { x, y: bottom, z, hitY: hit(x, z) };
    });
    return { corners, centre: { x: pos.x, z: pos.z, hitY: hit(pos.x, pos.z) }, yaw, length, width, status: this.alignment.status };
  }

  toggleWipers(): void {
    this.operator.wipers = !this.operator.wipers;
    this.publish();
  }

  /** Re-centre the cab inspection view on the normal working direction. */
  resetView(): void {
    this.scene.cabYaw = 0.1;
    this.scene.cabPitch = -1.45;
    this.scene.cabLean = 0;
  }

  dispose(): void {
    if (debugBridge.active === this) debugBridge.active = null;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.keyboard.dispose();
    this.sound.dispose();
    this.cleanup.forEach((c) => c());
    this.orbit?.dispose();
    this.output?.dispose();
    this.renderer?.dispose();
    this.listeners.clear();
  }
}
