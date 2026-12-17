import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SandboxRuntime, type FrameRateMode, type TelemetrySnapshot } from './SandboxRuntime';
import { ControlPanel, type SandboxSettings } from './ControlPanel';
import { TelemetryPanel } from './TelemetryPanel';
import { VirtualJoystick } from '../../ui/components/VirtualJoystick';
import { getCranePreset, CRANE_PRESETS } from '../../gameplay/crane/cranePresets';
import { cloneCraneConfig, validateCraneConfig, type AntiSwayLevel, type CraneConfig } from '../../gameplay/crane/CraneConfig';
import { getContainerType, type ContainerInstance } from '../../gameplay/cargo/ContainerTypes';
import { DEFAULT_WIND, type WindSettings } from '../../gameplay/environment/WindSystem';
import type { RendererPreference } from '../../engine/rendering/createRenderer';
import type { CameraMode } from './SandboxScene';

const CONTAINER_ID = 'PCSU 100001-4';

const containerFrom = (s: Pick<SandboxSettings, 'containerTypeId' | 'grossMass' | 'centreOfPressureOffset'>): ContainerInstance => ({
  containerId: CONTAINER_ID,
  type: getContainerType(s.containerTypeId),
  grossMass: s.grossMass,
  centreOfPressureOffset: s.centreOfPressureOffset,
});

const initialSettings = (): SandboxSettings => {
  const crane = getCranePreset(CRANE_PRESETS[0].id);
  return {
    craneId: crane.id,
    crane,
    antiSwayLevel: crane.antiSwayLevel,
    containerTypeId: '40GP',
    grossMass: 22000,
    centreOfPressureOffset: 0.4,
    targetCableLength: 28,
    wind: { ...DEFAULT_WIND, meanSpeed: 6, directionDeg: 20, turbulence: 0.2 },
    frameRate: 'native',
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
    rt.mount(canvas.current!, rendererPreference()).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const unsub = rt.subscribe(setTelemetry);
    setRuntime(rt);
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

  const onFrameRate = (mode: FrameRateMode) => {
    runtime?.setFrameRateMode(mode);
    update({ frameRate: mode });
  };

  const onCameraChange = (mode: CameraMode) => {
    runtime?.setCameraMode(mode);
    setCamera(mode);
  };

  const togglePause = () => {
    runtime?.setPaused(!paused);
    setPaused(!paused);
  };

  const hoistJoystick = useCallback((_x: number, y: number) => runtime && (runtime.joysticks.hoist = y), [runtime]);
  const trolleyJoystick = useCallback(
    (x: number, y: number) => {
      if (!runtime) return;
      runtime.joysticks.trolleyX = x;
      runtime.joysticks.trolleyY = y;
    },
    [runtime],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyP' && !(e.target instanceof HTMLInputElement)) togglePause();
      if (e.code === 'KeyC' && !(e.target instanceof HTMLInputElement)) onCameraChange(camera === 'cab' ? 'orbit' : camera === 'orbit' ? 'side' : 'cab');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const eStop = telemetry?.state.emergencyStop ?? false;
  const hud = useMemo(() => {
    if (!telemetry) return null;
    const s = telemetry.state;
    return [
      ['TROLLEY', `${s.trolley.position.toFixed(1)} m`],
      ['HOIST', `${s.loadClearance.toFixed(1)} m`],
      ['LOAD', `${(s.hoist.measuredPayload / 1000).toFixed(1)} t`],
      ['SWAY', `${((s.load.swingAngleX * 180) / Math.PI).toFixed(1)}°`],
      ['WIND', `${s.wind.speed.toFixed(1)} m/s`],
      ['A-SWAY', s.antiSway.active ? `L${s.antiSway.level}` : 'MAN'],
    ];
  }, [telemetry]);

  return (
    <div className="sandbox">
      <canvas ref={canvas} className="viewport" />

      <header className="topbar">
        <div className="brand">
          PORT CRANE SIMULATOR <span>Physics sandbox</span>
        </div>
        <div className="seg">
          {(['cab', 'orbit', 'side'] as CameraMode[]).map((m) => (
            <button key={m} className={camera === m ? 'on' : ''} onClick={() => onCameraChange(m)}>
              {m === 'cab' ? 'Cab' : m === 'orbit' ? 'Orbit' : 'Side'}
            </button>
          ))}
        </div>
        <div className="seg">
          {onOpenMenu && <button onClick={onOpenMenu}>Menu</button>}
          <button onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
          <button onClick={() => runtime?.hangAt(settings.targetCableLength)}>Reset load</button>
          <button onClick={() => setShowUi(!showUi)}>{showUi ? 'Hide panels' : 'Panels'}</button>
        </div>
      </header>

      {hud && (
        <div className="hud">
          {hud.map(([k, v]) => (
            <div key={k}>
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
          {telemetry?.state.hoist.overload && <div className="alarm">OVERLOAD</div>}
          {telemetry?.state.hoist.slackRope && <div className="alarm">SLACK ROPE</div>}
          {telemetry?.stats.hiddenPause && <div className="alarm">PAUSED (TAB HIDDEN)</div>}
        </div>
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
            onContainer={onContainer}
            onCableLength={(v) => update({ targetCableLength: v })}
            onHang={() => runtime?.hangAt(settings.targetCableLength)}
            onWind={onWind}
            onFrameRate={onFrameRate}
            onStall={(ms) => runtime?.injectStall(ms)}
          />
        </aside>
      )}

      <div className="controls-dock">
        <VirtualJoystick label="Hoist" axes="vertical" onChange={hoistJoystick} hints={{ up: 'RAISE', down: 'LOWER' }} />
        <button className={`estop ${eStop ? 'active' : ''}`} onClick={() => runtime?.toggleEmergencyStop()} aria-pressed={eStop}>
          {eStop ? 'E-STOP\nRESET' : 'E-STOP'}
        </button>
        <VirtualJoystick label="Trolley / gantry" axes="both" onChange={trolleyJoystick} hints={{ up: 'SHIP', down: 'DOCK', left: 'L', right: 'R' }} />
      </div>

      <div className="keys-hint">W/S trolley · A/D gantry · R/F hoist · X e-stop · C camera · P pause · Esc menu · drag in cab to look</div>

      {error && <div className="error">Renderer failed to start: {error}</div>}
    </div>
  );
}
