import * as THREE from 'three/webgpu';
import { clamp } from '../../engine/math/scalar';
import { createRenderer, type RendererBackend, type RendererPreference } from '../../engine/rendering/createRenderer';
import { FrameRenderer } from '../../engine/rendering/FrameRenderer';
import { SoundSystem } from '../../engine/audio/SoundSystem';
import { liveAccessibility } from '../../engine/accessibility/accessibility';
import { EnvironmentSystem } from '../../gameplay/environment/EnvironmentSystem';
import { ArcadeGame, type ArcadeEvent } from '../../gameplay/arcade/ArcadeGame';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import { DEFAULT_KEY_BINDINGS, GamepadSource, InputSystem, KeyboardSource, VirtualJoystickSource, type KeyBindings } from '../../gameplay/input/InputSystem';
import { liveControls } from '../../gameplay/input/controlSettings';
import { ArcadeScene } from './ArcadeScene';
import { ArcadeSfx } from './ArcadeSfx';

export type ArcadeCamera = 'chase' | 'cab';

/** Arcade keys: the simulator's bindings plus easy hoist keys (Space / E up, Shift / Q down). */
export const arcadeBindings = (): KeyBindings => ({
  ...DEFAULT_KEY_BINDINGS,
  hoistRaise: [...new Set([...DEFAULT_KEY_BINDINGS.hoistRaise, 'Space', 'KeyE'])],
  hoistLower: [...new Set([...DEFAULT_KEY_BINDINGS.hoistLower, 'ShiftLeft', 'ShiftRight', 'KeyQ'])],
});

/** A score popup floating up from where it happened (screen fractions). */
export interface ArcadePopup {
  id: number;
  text: string;
  sub: string | null;
  kind: 'drop' | 'hot' | 'level' | 'down' | 'grab' | 'info' | 'row';
  x: number;
  y: number;
}

export interface ArcadeSnapshot {
  score: number;
  timeLeft: number;
  multiplier: number;
  level: number;
  maxLevel: number;
  heat: number;
  deliveries: number;
  perfects: number;
  bestMultiplier: number;
  fastestCycle: number;
  running: boolean;
  over: boolean;
  carrying: boolean;
  lined: boolean;
  hotCount: number;
  /** Row being worked (1-based from the bow) and deck boxes left in it. */
  row: number;
  rowLeft: number;
  rowsCleared: number;
  camera: ArcadeCamera;
  backend: RendererBackend | 'starting';
}

/**
 * Drives Arcade Rush in the browser: the arcade game, the berth scene,
 * a chase camera that keeps the spreader and its target in shot, input,
 * sound and HUD publishing.
 */
export class ArcadeRuntime {
  readonly game: ArcadeGame;
  readonly scene: ArcadeScene;
  readonly input = new InputSystem();
  readonly joysticks = new VirtualJoystickSource();
  private readonly keyboard: KeyboardSource;
  private readonly env: EnvironmentSystem;
  private readonly sound = new SoundSystem();
  private readonly sfx = new ArcadeSfx();
  private readonly chase = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 2500);
  private readonly look = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private renderer?: THREE.WebGPURenderer;
  private output: FrameRenderer | null = null;
  private raf = 0;
  private last: number | null = null;
  private disposed = false;
  private publishAt = 0;
  private popupId = 0;
  private shake = 0;
  private lastTick = -1;
  private backend: RendererBackend | 'starting' = 'starting';
  private readonly cleanup: Array<() => void> = [];
  private readonly listeners = new Set<(s: ArcadeSnapshot) => void>();
  private readonly popupListeners = new Set<(p: ArcadePopup) => void>();
  camera: ArcadeCamera = 'chase';
  paused = false;

  constructor(crane: CraneConfig, seed?: number) {
    this.game = new ArcadeGame({ crane, seed });
    this.scene = new ArcadeScene(this.game);
    this.env = new EnvironmentSystem({ startHour: 16.5, weather: 'CLEAR', initialWeather: 'CLEAR', driveWind: false, clockRunning: false, seed: 11 }, crane.structure.suspensionHeight, crane.lighting);
    this.scene.attachEnvironment(this.env);
    this.keyboard = new KeyboardSource(window, arcadeBindings());
    this.keyboard.onAction = () => {};
    this.input.addSource(this.keyboard);
    this.input.addSource(this.joysticks);
    this.input.addSource(new GamepadSource());
    this.cleanup.push(
      liveControls.subscribe((c) => (this.joysticks.deadZone = c.touchDeadZone)),
      liveAccessibility.subscribe((a) => {
        this.scene.setAccessibility(a);
        this.scene.fx.calm = a.reducedMotion;
      }),
    );
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyC' && !e.repeat) this.toggleCamera();
    };
    window.addEventListener('keydown', onKey);
    this.cleanup.push(() => window.removeEventListener('keydown', onKey));
    // Start the camera where it will settle, so the first frame is already the game.
    this.followCamera(1, true);
  }

  async mount(canvas: HTMLCanvasElement, preference: RendererPreference = 'auto'): Promise<void> {
    const { renderer, backend } = await createRenderer(canvas, preference);
    if (this.disposed) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    this.backend = backend;
    const output = new FrameRenderer(renderer, backend, this.scene.scene);
    output.onShadowMapSize = (size) => this.scene.setShadowQuality(size);
    this.scene.setShadowQuality(output.graphics.shadowMapSize);
    this.output = output;
    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      renderer.setSize(w, h, false);
      output.refreshResolution();
      this.scene.resize(w, h);
      this.chase.aspect = w / Math.max(h, 1);
      // Portrait phones: widen the view so both the ship and the trucks fit.
      this.chase.fov = this.chase.aspect < 1 ? 75 : 55;
      this.chase.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    this.cleanup.push(() => ro.disconnect());
    const unlock = () => {
      this.sound.unlock();
      this.sfx.unlock();
    };
    for (const ev of ['pointerdown', 'keydown', 'touchend'] as const) {
      window.addEventListener(ev, unlock, { capture: true });
      this.cleanup.push(() => window.removeEventListener(ev, unlock, { capture: true }));
    }
    const onVisibility = () => {
      this.sound.setBackground(document.hidden);
      this.last = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));
    this.raf = requestAnimationFrame(this.frame);
  }

  toggleCamera(): void {
    this.camera = this.camera === 'chase' ? 'cab' : 'chase';
    this.publish(true);
  }

  subscribe(listener: (s: ArcadeSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  onPopup(listener: (p: ArcadePopup) => void): () => void {
    this.popupListeners.add(listener);
    return () => this.popupListeners.delete(listener);
  }

  private readonly frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    if (!this.renderer || !this.output) return;
    if (this.last !== null && !this.output.shouldPresent(now, this.paused ? 15 : undefined)) return;
    const dt = this.last === null ? 0 : Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const g = this.game;
    const input = this.input.sample();
    if (!this.paused && dt > 0) {
      g.step(dt, input);
      this.env.step(dt);
    }
    for (const e of g.drainEvents()) this.handle(e);
    const state = g.renderState();
    const lamps = { landed: false, locked: !!g.attachedId, unlocked: !g.attachedId, aligned: g.aim.lined, estop: false, lights: false, wipers: false, horn: false };
    this.scene.update(state, g.input, { x: 0, z: 0 }, { lamps }, dt);
    this.followCamera(dt, false);
    const camera = this.camera === 'chase' ? this.chase : this.scene.cameras.cab;
    this.scene.updateEnvironment(camera, { x: 0, z: 0 }, dt);
    const c = g.crane;
    this.sound.setDrives({
      trolley: Math.abs(g.trolleyVelocity) / c.trolley.maxSpeed,
      gantry: Math.abs(g.gantryVelocity) / c.gantry.maxSpeed,
      hoist: Math.min(1, Math.abs(g.hoistVelocity) / 4),
      hoistRaising: g.hoistVelocity > 0.02,
      load: g.attachedId ? 0.5 : 0.1,
      brakes: { trolley: g.trolleyVelocity === 0, gantry: g.gantryVelocity === 0, hoist: g.hoistVelocity === 0 },
      swingRate: 0,
      telescoping: false,
      driveType: 'vfd',
      silent: this.paused || g.over,
    });
    this.sound.setAmbience({ wind: 3, rain: 0, inCab: this.camera === 'cab', night: 0 });
    const darkness = this.scene.envView?.darkness ?? 0;
    this.output.bloomStrength = 0.22 + 0.5 * darkness;
    if (this.output.graphics.reflections) this.scene.envView?.updateReflections(this.renderer, dt);
    this.output.render(camera);
    this.output.presented(now, dt * 1000);
    if (now - this.publishAt > 66) {
      this.publishAt = now;
      this.publish();
    }
  };

  /**
   * Chase camera: behind the spreader on the land side looking out at the ship
   * (screen right = gantry right). It stays inside the crane's portal,
   * between the legs and under the ties, where nothing big gets between it
   * and the spreader (a view from above is blocked by the boom and trolley). Sees the trucks and the stacks at once and leans toward where
   * the spreader is heading.
   */
  private followCamera(dt: number, snap: boolean): void {
    const g = this.game;
    const s = g.renderState();
    const y = s.spreaderPosition.y;
    const target = new THREE.Vector3(s.trolleyPosition + 4 + g.trolleyVelocity * 0.25, Math.max(4, y * 0.5), s.gantryPosition + g.gantryVelocity * 0.3);
    const speed = Math.hypot(g.trolleyVelocity, g.gantryVelocity);
    // Inside the portal (between the legs, under the ties): nothing big between the camera and the spreader.
    const portrait = this.chase.aspect < 1;
    const pos = new THREE.Vector3(clamp(target.x - (portrait ? 34 : 30) - speed * 0.3, -13, 12), Math.min(36, target.y + 24), s.gantryPosition);
    const k = snap ? 1 : 1 - Math.exp(-dt / 0.18);
    this.look.lerp(target, snap ? 1 : 1 - Math.exp(-dt / 0.12));
    this.camPos.lerp(pos, k);
    this.chase.position.copy(this.camPos);
    if (this.shake > 0 && !liveAccessibility.value.reducedMotion) {
      this.chase.position.y += Math.sin(performance.now() * 0.09) * this.shake * 0.35;
      this.chase.position.z += Math.cos(performance.now() * 0.07) * this.shake * 0.25;
    }
    this.shake = Math.max(0, this.shake - dt * 3);
    this.chase.lookAt(this.look);
  }

  /** Where a world point lands on screen, as fractions (for popups). */
  private screenAt(x: number, y: number, z: number): { x: number; y: number } {
    const camera = this.camera === 'chase' ? this.chase : this.scene.cameras.cab;
    const v = new THREE.Vector3(x, y, z).project(camera);
    const inside = v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
    return inside ? { x: (v.x + 1) / 2, y: (1 - v.y) / 2 } : { x: 0.5, y: 0.42 };
  }

  private popup(p: Omit<ArcadePopup, 'id'>): void {
    const full = { ...p, id: ++this.popupId };
    for (const l of this.popupListeners) l(full);
  }

  private handle(e: ArcadeEvent): void {
    const g = this.game;
    this.scene.handle(e);
    switch (e.type) {
      case 'GRAB': {
        this.sfx.grab(e.hot);
        this.sound.clunk(0.35);
        const s = this.screenAt(g.trolley, g.spreaderBottom, g.gantry);
        if (e.hot) this.popup({ text: 'HOT BOX', sub: 'deliver for x2', kind: 'hot', ...s });
        break;
      }
      case 'DROP': {
        const sc = e.score;
        this.sfx.drop(sc.multiplier, sc.perfect);
        this.sound.clunk(0.5);
        this.shake = sc.perfect || sc.hot ? 1 : 0.5;
        const t = g.trucks.find((x) => x.id === e.truckId);
        const s = t ? this.screenAt(t.x, 4, t.z) : { x: 0.5, y: 0.5 };
        this.popup({ text: `+${sc.points.toLocaleString()}`, sub: `${sc.label}  x${sc.multiplier}  +${sc.timeBonus}s`, kind: sc.hot ? 'hot' : 'drop', ...s });
        break;
      }
      case 'LEVEL_UP':
        this.sfx.levelUp(e.level);
        this.popup({ text: `x${e.multiplier}`, sub: e.level >= 7 ? 'MAX MULTIPLIER' : 'MULTIPLIER UP', kind: 'level', x: 0.5, y: 0.3 });
        break;
      case 'LEVEL_DOWN':
        this.sfx.levelDown();
        this.popup({ text: `x${e.multiplier}`, sub: 'too slow', kind: 'down', x: 0.5, y: 0.3 });
        break;
      case 'HOT':
        this.sfx.hot();
        this.popup({ text: 'HOT BOX SPOTTED', sub: 'follow the gold beacon', kind: 'hot', x: 0.5, y: 0.22 });
        break;
      case 'ROW_CLEARED':
        this.sfx.rowCleared();
        this.shake = 1;
        this.popup({ text: 'ROW CLEARED', sub: `+${e.bonus.toLocaleString()}  +${g.cfg.round.timeRow}s${e.next !== null ? `  ·  next: row ${e.next + 1}` : ''}`, kind: 'row', x: 0.5, y: 0.36 });
        break;
      case 'BUMP':
        this.sfx.bump();
        this.shake = Math.min(1, e.speed / 10);
        break;
      case 'HURRY':
        this.popup({ text: '10 SECONDS', sub: 'deliveries add time', kind: 'info', x: 0.5, y: 0.25 });
        break;
      case 'TIME_UP':
        this.sfx.gameOver();
        break;
      default:
        break;
    }
    // Clock ticks in the last ten seconds.
    const left = Math.ceil(g.scoring.timeLeft);
    if (g.scoring.running && !g.over && left <= 10 && left !== this.lastTick) {
      this.lastTick = left;
      this.sfx.tick();
    }
  }

  private snapshot(): ArcadeSnapshot {
    const s = this.game.scoring;
    return {
      score: s.score,
      timeLeft: s.timeLeft,
      multiplier: s.multiplier,
      level: s.level,
      maxLevel: s.maxLevel,
      heat: s.heat,
      deliveries: s.deliveries,
      perfects: s.perfects,
      bestMultiplier: this.game.cfg.multiplier.ladder[s.bestLevel],
      fastestCycle: s.fastestCycle,
      running: s.running,
      over: s.over,
      carrying: this.game.attachedId !== null,
      lined: this.game.aim.lined,
      hotCount: this.game.hot.size,
      row: this.game.activeBay + 1,
      rowLeft: this.game.rowRemaining(),
      rowsCleared: this.game.rowsCleared,
      camera: this.camera,
      backend: this.backend,
    };
  }

  private publish(force = false): void {
    void force;
    const snap = this.snapshot();
    for (const l of this.listeners) l(snap);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.keyboard.dispose();
    this.sound.dispose();
    this.sfx.dispose();
    this.cleanup.forEach((c) => c());
    this.output?.dispose();
    this.renderer?.dispose();
  }
}
