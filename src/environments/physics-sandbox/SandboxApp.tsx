import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SandboxRuntime, type FrameRateMode, type TelemetrySnapshot } from './SandboxRuntime';
import { ControlPanel, type SandboxEnvironment, type SandboxSettings } from './ControlPanel';
import { conditionsFromUrl } from '../shared/conditions';
import { TelemetryPanel } from './TelemetryPanel';
import { OperatorControls } from '../../ui/components/OperatorControls';
import { getCranePreset, CRANE_PRESETS } from '../../gameplay/crane/cranePresets';
import { cloneCraneConfig, validateCraneConfig, type AntiSwayLevel, type CraneConfig } from '../../gameplay/crane/CraneConfig';
import { getContainerType, type ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import { DEFAULT_WIND, type WindSettings } from '../../gameplay/environment/WindSystem';
import type { DifficultyId } from '../../gameplay/difficulty/Difficulty';
import type { RendererPreference } from '../../engine/rendering/createRenderer';
import type { CameraMode } from './SandboxScene';
import { CAMERA_LABELS } from '../shared/CraneScene';
import { OperatorHud } from '../../ui/components/OperatorHud';
import { MenuIcon } from '../../ui/components/Icons';

const CONTAINER_ID = 'PCSU 100001-4';

const containerFrom = (s: Pick<SandboxSettings, 'containerTypeId' | 'grossMass' | 'centreOfPressureOffset'>): ContainerInstance => ({
  containerId: CONTAINER_ID,
  type: getContainerType(s.containerTypeId),
  grossMass: s.grossMass,
  centreOfPressureOffset: s.centreOfPressureOffset,
});

const initialSettings = (): SandboxSettings => {
  const url = conditionsFromUrl();
  const crane = getCranePreset(CRANE_PRESETS[0].id);
  return {
    craneId: crane.id,
    crane,
    antiSwayLevel: crane.antiSwayLevel,
    // The sandbox starts on the unmodified simulation.
    difficulty: url.difficulty ?? 'hard',
    containerTypeId: '40GP',
    grossMass: 22000,
    centreOfPressureOffset: 0.4,
    targetCableLength: 28,
    wind: { ...DEFAULT_WIND, meanSpeed: 6, directionDeg: 20, turbulence: 0.2 },
    environment: { hour: url.startHour ?? 11, weather: url.weather ?? 'CLEAR', clockRunning: url.startHour !== undefined, weatherWind: false },
    frameRate: 'native',
    joystickSensitivity: 1,
  };
};

const rendererPreference = (): RendererPreference => {
  const p = new URLSearchParams(window.location.search).get('renderer');
  return p === 'webgl' || p === 'webgpu' ? p : 'auto';
};

/**
 * Stage 1 physics sandbox (spec §29 Stage 1, §32.3): a permanent development
 * environment that drives the production simulation modules.
 */
export interface SandboxAppProps {
  /** True while a menu overlay is open: the simulation is held paused. */
  menuOpen?: boolean;
  onOpenMenu?: () => void;
}

export function SandboxApp({ menuOpen = false, onOpenMenu }: SandboxAppProps = {}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [settings, setSettings] = useState<SandboxSettings>(initialSettings);
  const [runtime, setRuntime] = useState<SandboxRuntime | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [camera, setCamera] = useState<CameraMode>('cab');
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showUi, setShowUi] = useState(() => window.innerWidth > 900);

  useEffect(() => {
    const s = initialSettings();
    const rt = new SandboxRuntime(s.crane, containerFrom(s));
    rt.setWind(s.wind);
    rt.sim.setDifficulty(s.difficulty);
    rt.setEnvironment({ startHour: s.environment.hour, weather: s.environment.weather, clockRunning: s.environment.clockRunning, driveWind: s.environment.weatherWind });
    rt.mount(canvas.current!, rendererPreference()).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const unsub = rt.subscribe(setTelemetry);
    setRuntime(rt);
    // `?debug` exposes the runtime for console inspection and browser tests.
    if (new URLSearchParams(window.location.search).has('debug')) (window as unknown as { __pcs: SandboxRuntime }).__pcs = rt;
    return () => {
      unsub();
      rt.dispose();
    };
  }, []);

  useEffect(() => {
    runtime?.setPaused(menuOpen || paused);
  }, [runtime, menuOpen, paused]);

  const update = useCallback((patch: Partial<SandboxSettings>) => setSettings((s) => ({ ...s, ...patch })), []);

  const onCrane = (id: string) => {
    const crane = getCranePreset(id);
    runtime?.setCraneConfig(crane, true);
    update({ craneId: id, crane, antiSwayLevel: crane.antiSwayLevel, targetCableLength: Math.min(settings.targetCableLength, crane.hoist.maxCableLength) });
  };

  const onCraneParam = (mutate: (c: CraneConfig) => void) => {
    const next = cloneCraneConfig(settings.crane);
    mutate(next);
    if (validateCraneConfig(next).length) return;
    runtime?.setCraneConfig(next, false);
    update({ crane: next });
  };

  const onAntiSway = (level: AntiSwayLevel) => {
    runtime?.setAntiSwayLevel(level);
    update({ antiSwayLevel: level });
  };

  const onDifficulty = (id: DifficultyId) => {
    runtime?.sim.setDifficulty(id);
    update({ difficulty: id });
  };

  const onContainer = (patch: Partial<Pick<SandboxSettings, 'containerTypeId' | 'grossMass' | 'centreOfPressureOffset'>>) => {
    const next = { ...settings, ...patch };
    const type = getContainerType(next.containerTypeId);
    next.grossMass = Math.max(next.grossMass, type.tareMass);
    runtime?.setContainer(containerFrom(next));
    update({ containerTypeId: next.containerTypeId, grossMass: next.grossMass, centreOfPressureOffset: next.centreOfPressureOffset });
  };

  const onWind = (patch: Partial<WindSettings>) => {
    runtime?.setWind(patch);
    update({ wind: { ...settings.wind, ...patch } });
  };

  const onEnvironment = (patch: Partial<SandboxEnvironment>) => {
    const next = { ...settings.environment, ...patch };
    runtime?.setEnvironment({
      ...(patch.hour !== undefined ? { startHour: patch.hour } : {}),
      ...(patch.weather !== undefined ? { weather: patch.weather } : {}),
      clockRunning: next.clockRunning,
      driveWind: next.weatherWind,
    });
    // Back to the sliders' wind when the weather lets go of it.
    if (patch.weatherWind === false) runtime?.setWind(settings.wind);
    update({ environment: next });
  };

  const onFrameRate = (mode: FrameRateMode) => {
    runtime?.setFrameRateMode(mode);
    update({ frameRate: mode });
  };

  const onCameraChange = (mode: CameraMode) => {
    runtime?.setCameraMode(mode);
    setCamera(mode);
  };

  const onSensitivity = (v: number) => {
    if (runtime) runtime.joysticks.sensitivity = v;
    update({ joystickSensitivity: v });
  };

  const togglePause = () => {
    runtime?.setPaused(!paused);
    setPaused(!paused);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyP' && !(e.target instanceof HTMLInputElement)) togglePause();
      if (e.code === 'KeyC' && !(e.target instanceof HTMLInputElement)) {
        const modes = runtime?.cameraModes ?? (['cab', 'orbit', 'side'] as CameraMode[]);
        onCameraChange(modes[(modes.indexOf(camera) + 1) % modes.length]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const op = telemetry?.operator;
  const alerts = useMemo(() => {
    if (!telemetry) return [];
    const s = telemetry.state;
    const out: string[] = [];
    if (s.hoist.overload) out.push('OVERLOAD');
    if (s.hoist.slackRope && s.container.attached) out.push('SLACK ROPE');
    if (s.wind.speed > 18) out.push('HIGH WIND');
    if (telemetry.stats.hiddenPause) out.push('PAUSED (TAB HIDDEN)');
    else if (telemetry.stats.paused) out.push('PAUSED');
    return out;
  }, [telemetry]);

  return (
    <div className={`sandbox ${showUi ? 'panels-open' : ''}`}>
      <canvas ref={canvas} className="viewport" />

      <header className="topbar">
        <div className="brand">
          PORT CRANE SIMULATOR <span>Sandbox · Stage 2</span>
        </div>
        <div className="seg">
          {(runtime?.cameraModes ?? (['cab', 'orbit', 'side'] as CameraMode[])).map((m) => (
            <button key={m} className={camera === m ? 'on' : ''} onClick={() => onCameraChange(m)}>
              {CAMERA_LABELS[m]}
            </button>
          ))}
        </div>
        <div className="seg">
          {onOpenMenu && <button className="menu-control" onClick={onOpenMenu} aria-label="Open menu"><MenuIcon /> <span>Menu</span></button>}
          <button className="pause-control" onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
          <button onClick={() => runtime?.resetToPad(false)}>Reset</button>
          <button onClick={() => setShowUi(!showUi)}>{showUi ? 'Hide panels' : 'Panels'}</button>
        </div>
      </header>

      {telemetry && op && (
        <OperatorHud
          state={telemetry.state}
          shiftTime={op.shiftTime}
          containersHandled={op.containersHandled}
          earnings={null}
          crewClearance={telemetry.state.container.record.state === 'SECURED' ? false : null}
          shipProgress={null}
          alerts={alerts}
          environment={telemetry.environment}
        />
      )}

      {showUi && telemetry && (
        <aside className="side left">
          <TelemetryPanel telemetry={telemetry} />
        </aside>
      )}
      {showUi && (
        <aside className="side right">
          <ControlPanel
            settings={settings}
            onCrane={onCrane}
            onCraneParam={onCraneParam}
            onAntiSway={onAntiSway}
            onDifficulty={onDifficulty}
            onContainer={onContainer}
            onCableLength={(v) => update({ targetCableLength: v })}
            onHang={() => runtime?.hangAt(settings.targetCableLength)}
            onWind={onWind}
            onEnvironment={onEnvironment}
            timeOfDay={telemetry?.environment.timeOfDay ?? settings.environment.hour}
            onFrameRate={onFrameRate}
            onStall={(ms) => runtime?.injectStall(ms)}
            onResetToPad={(lashed) => runtime?.resetToPad(lashed)}
            onClearLashings={() => runtime?.clearLashings()}
            containerLashed={telemetry?.state.container.record.state === 'SECURED'}
            onSensitivity={onSensitivity}
          />
        </aside>
      )}

      <OperatorControls runtime={runtime} telemetry={telemetry} camera={camera} />

      {error && <div className="error">Renderer failed to start: {error}</div>}
    </div>
  );
}
