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
import { OperatorHud, SpreaderIndicator } from '../../ui/components/OperatorHud';
import { DEFAULT_KEY_BINDINGS, keyLabel, type KeyAction } from '../../gameplay/input/InputSystem';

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
  const [showRadio, setShowRadio] = useState(() => window.innerWidth > 900);
  // Live bindings from the menu's Controls settings (updated in place).
  const keyBindings = DEFAULT_KEY_BINDINGS;

  useEffect(() => {
    const s = initialSettings();
    const rt = new SandboxRuntime(s.crane, containerFrom(s));
    rt.setWind(s.wind);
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

  const onSensitivity = (v: number) => {
    if (runtime) runtime.joysticks.sensitivity = v;
    update({ joystickSensitivity: v });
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
  const lastRadio = op?.radio[op.radio.length - 1];

  return (
    <div className={`sandbox ${showUi ? 'panels-open' : ''}`}>
      <canvas ref={canvas} className="viewport" />

      <header className="topbar">
        <div className="brand">
          PORT CRANE SIMULATOR <span>Sandbox · Stage 2</span>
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
        />
      )}

      {op && (
        <div className="cab-switches" aria-label="Cab switches">
          <button
            className={`switch ${op.horn ? 'on' : ''}`}
            onPointerDown={(e) => {
              e.preventDefault();
              runtime?.setHorn(true);
            }}
            onPointerUp={() => runtime?.setHorn(false)}
            onPointerLeave={() => runtime?.setHorn(false)}
            onPointerCancel={() => runtime?.setHorn(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            HORN
          </button>
          <button className={`switch ${op.workLights ? 'on' : ''}`} onClick={() => runtime?.toggleWorkLights()} aria-pressed={op.workLights}>
            LIGHTS
          </button>
          <button className={`switch ${op.wipers ? 'on' : ''}`} onClick={() => runtime?.toggleWipers()} aria-pressed={op.wipers}>
            WIPERS
          </button>
          <button className={`switch ${showRadio ? 'on' : ''}`} onClick={() => setShowRadio(!showRadio)} aria-pressed={showRadio}>
            RADIO
          </button>
          {camera === 'cab' && (
            <button className="switch" onClick={() => runtime?.resetView()}>
              VIEW
            </button>
          )}
        </div>
      )}

      {op && showRadio && (
        <div className="radio-log" aria-live="polite">
          <div className="radio-head">RADIO · CH 16</div>
          {op.radio.slice(-5).map((m) => (
            <div key={m.id} className={`radio-line ${m.level}`}>
              <span>{m.from}</span> {m.text}
            </div>
          ))}
        </div>
      )}
      {op && !showRadio && lastRadio && op.shiftTime - lastRadio.t < 4 && (
        <div className={`radio-toast ${lastRadio.level}`}>
          <span>{lastRadio.from}</span> {lastRadio.text}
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
            onResetToPad={(lashed) => runtime?.resetToPad(lashed)}
            onClearLashings={() => runtime?.clearLashings()}
            containerLashed={telemetry?.state.container.record.state === 'SECURED'}
            onSensitivity={onSensitivity}
          />
        </aside>
      )}

      <div className="controls-dock">
        <VirtualJoystick label="Hoist" axes="vertical" onChange={hoistJoystick} hints={{ up: 'RAISE', down: 'LOWER' }} />
        <div className="center-controls">
          {telemetry && <SpreaderIndicator state={telemetry.state} />}
          <div className="spreader-buttons">
            <button
              className={`spreader-btn lock ${telemetry?.state.spreader.twistlockState === 'LOCKED' ? 'on' : ''}`}
              onPointerDown={(e) => {
                e.preventDefault();
                runtime?.requestLock();
              }}
            >
              LOCK
            </button>
            <button
              className={`spreader-btn unlock ${telemetry?.state.spreader.twistlockState === 'UNLOCKED' ? 'on' : ''}`}
              onPointerDown={(e) => {
                e.preventDefault();
                runtime?.requestUnlock();
              }}
            >
              UNLOCK
            </button>
          </div>
          <button className={`estop ${eStop ? 'active' : ''}`} onClick={() => runtime?.toggleEmergencyStop()} aria-pressed={eStop}>
            {eStop ? 'E-STOP\nRESET' : 'E-STOP'}
          </button>
        </div>
        <VirtualJoystick label="Trolley / gantry" axes="both" onChange={trolleyJoystick} hints={{ up: 'SHIP', down: 'DOCK', left: 'L', right: 'R' }} />
      </div>

      <div className="keys-hint">
          {(
            [
              [['trolleyForward', 'trolleyBack'], 'trolley'],
              [['gantryLeft', 'gantryRight'], 'gantry'],
              [['hoistRaise', 'hoistLower'], 'hoist'],
              [['spreaderLock'], 'lock'],
              [['spreaderUnlock'], 'unlock'],
              [['emergencyStop'], 'e-stop'],
              [['horn'], 'horn'],
            ] as Array<[KeyAction[], string]>
          )
            .map(([actions, label]) => `${actions.map((a) => keyLabel(keyBindings[a][0] ?? '?')).join('/')} ${label}`)
            .join(' · ')}{' '}
          · C camera · P pause · Esc menu · drag to look
        </div>

      {error && <div className="error">Renderer failed to start: {error}</div>}
    </div>
  );
}
