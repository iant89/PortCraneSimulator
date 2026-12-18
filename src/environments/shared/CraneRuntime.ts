import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createRenderer, type RendererBackend, type RendererPreference } from '../../engine/rendering/createRenderer';
import { SimulationRunner } from '../../engine/simulation/SimulationRunner';
import { PHYSICS_FREQUENCY } from '../../engine/simulation/constants';
import { interpolateCraneRenderState, type CraneRenderState, type CraneSimulation, type CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import type { AntiSwayLevel, CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { WindSettings } from '../../gameplay/environment/WindSystem';
import { GamepadSource, InputSystem, KeyboardSource, VirtualJoystickSource } from '../../gameplay/input/InputSystem';
import type { CameraMode, CraneScene } from './CraneScene';
import type { WebGPURenderer } from 'three/webgpu';
import { SoundSystem } from '../../engine/audio/SoundSystem';
import { REFUSAL_TEXT, type SpreaderEvent } from '../../gameplay/spreader/SpreaderSystem';
import type { LampId } from './OperatorCab';
import type { InstrumentData } from './CabDisplays';
import { formatClock, type EnvironmentEvent, type EnvironmentOptions, type EnvironmentState } from '../../gameplay/environment/EnvironmentSystem';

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
  horn: boolean;
  shiftTime: number;
  containersHandled: number;
  radio: RadioMessage[];
  lamps: Record<LampId, boolean>;
}

export interface TelemetrySnapshot {
  state: CraneSimulationState;
  stats: FrameStats;
  history: SwingSample[];
  operator: OperatorState;
  environment: EnvironmentState;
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
  operator: OperatorState = {
    workLights: false,
    wipers: false,
    horn: false,
    shiftTime: 0,
    containersHandled: 0,
    radio: [],
    lamps: { landed: false, locked: false, unlocked: true, aligned: false, estop: false, lights: false, wipers: false, horn: false },
  };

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

  constructor(
    readonly sim: CraneSimulation,
    protected readonly scene: S,
  ) {
    this.runner = new SimulationRunner(this.sim, interpolateCraneRenderState);
    this.renderState = this.sim.snapshot();
    // Bindings come from the menu's Controls settings (applied to DEFAULT_KEY_BINDINGS in place).
    this.keyboard = new KeyboardSource(window);
    this.keyboard.onAction = (a) => {
      if (a === 'emergencyStop') this.input.toggleEmergencyStop();
      if (a === 'spreaderLock') this.input.requestSpreaderLock();
      if (a === 'spreaderUnlock') this.input.requestSpreaderUnlock();
      if (a === 'horn') this.setHorn(true);
      if (a === 'workLights') this.toggleWorkLights();
      if (a === 'wipers') this.toggleWipers();
      this.publish();
    };
    this.keyboard.onRelease = (a) => {
      if (a === 'horn') this.setHorn(false);
    };
    this.input.addSource(this.keyboard);
    this.input.addSource(this.joysticks);
    const pad = new GamepadSource();
    pad.onButton = (b) => {
      if (b === 'lock') this.requestLock();
      if (b === 'unlock') this.requestUnlock();
      if (b === 'estop') this.toggleEmergencyStop();
    };
    this.input.addSource(pad);
    this.sim.setInputProvider(() => this.input.sample());
    this.scene.attachEnvironment(this.sim.environment);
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

    if (result.steps > 0) this.operator.shiftTime += result.steps * this.sim.dt;
    this.handleEvents(this.sim.drainEvents());
    this.onFrame(deltaMs / 1000);
    this.updateLamps();
    this.scene.update(this.renderState, state.input, state.wind.velocityAtLoad, { lamps: this.operator.lamps }, deltaMs / 1000);
    this.handleEnvironmentEvents(this.sim.environment.drainEvents());
    const camera = this.scene.cameras[this.cameraMode];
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
      this.scene.updateInstruments(this.instrumentData(state));
    }
    const motion = Math.max(Math.abs(state.trolley.velocity) / this.sim.config.trolley.maxSpeed, Math.abs(state.hoist.cableVelocity) / this.sim.config.hoist.maxLowerSpeed);
    this.sound.setMotorLevel(this.userPaused || this.hiddenPause ? 0 : motion);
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

  /** Environment hook, once per rendered frame after the physics steps. */
  protected onFrame(_dt: number): void {}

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
      operator: { ...this.operator, radio: this.operator.radio.slice(), lamps: { ...this.operator.lamps } },
      environment: this.sim.environment.snapshot(),
    };
  }

  // --- Operator events, radio and lamps ---------------------------------------

  protected radio(from: RadioMessage['from'], text: string, level: RadioMessage['level'] = 'info'): void {
    this.operator.radio.push({ id: ++this.radioId, t: this.operator.shiftTime, from, text, level });
    if (this.operator.radio.length > 30) this.operator.radio.shift();
  }

  protected handleEvents(events: SpreaderEvent[]): void {
    if (!events.length) return;
    const lockTime = this.sim.config.spreader.twistlockTime;
    for (const e of events) {
      switch (e.type) {
        case 'LANDED':
          this.sound.clunk(false);
          this.radio('SPREADER', 'Landed on container roof.', 'info');
          break;
        case 'LOCK_STARTED':
          this.sound.whir(lockTime);
          break;
        case 'LOCKED':
          this.sound.clunk(true);
          this.movedSinceHook = false;
          this.radio('SPREADER', `Twistlocks locked on ${e.containerId}.`, 'ok');
          break;
        case 'LOCK_ABORTED':
          this.sound.beep();
          this.radio('SPREADER', 'Lock aborted: spreader lifted while locking.', 'warn');
          break;
        case 'UNLOCK_STARTED':
          this.sound.whir(lockTime);
          break;
        case 'UNLOCKED':
          this.sound.clunk(true);
          if (this.movedSinceHook) this.operator.containersHandled++;
          this.radio('SPREADER', `Twistlocks open. ${e.containerId} released.`, 'ok');
          break;
        case 'LOCK_REFUSED':
        case 'UNLOCK_REFUSED':
          this.sound.beep();
          this.radio('SPREADER', `${e.type === 'LOCK_REFUSED' ? 'Lock' : 'Unlock'} refused: ${REFUSAL_TEXT[e.reason]}.`, 'warn');
          break;
        case 'LIFTED':
          this.movedSinceHook = true;
          break;
        case 'PLACED':
          this.sound.clunk(e.impactSpeed > 0.5);
          this.radio('CMS', e.impactSpeed > 0.8 ? `Hard landing (${e.impactSpeed.toFixed(2)} m/s): container damage logged.` : 'Container landed. Unlock to release.', e.impactSpeed > 0.8 ? 'warn' : 'info');
          break;
        case 'COLLISION':
          this.sound.clunk(true);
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
          this.radio('CMS', e.on ? `${at} Terminal floodlights on.${this.operator.workLights ? '' : ' Switch on your work lights (L).'}` : `${at} Terminal floodlights off.`, 'info');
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
    return this.scene.hasCctv ? ['cab', 'orbit', 'side', 'cctv'] : ['cab', 'orbit', 'side'];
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

  toggleWipers(): void {
    this.operator.wipers = !this.operator.wipers;
    this.publish();
  }

  /** Re-centre the cab inspection view on the normal working direction. */
  resetView(): void {
    this.scene.cabYaw = 0.1;
    this.scene.cabPitch = -1.45;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.keyboard.dispose();
    this.sound.dispose();
    this.cleanup.forEach((c) => c());
    this.orbit?.dispose();
    this.renderer?.dispose();
    this.listeners.clear();
  }
}
