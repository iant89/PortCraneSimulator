import { useCallback, useEffect, useRef, useState } from 'react';
import { liveControls } from '../../gameplay/input/controlSettings';
import { liveAccessibility } from '../../engine/accessibility/accessibility';
import { useLive } from '../hooks/useLive';
import { liveGraphics } from '../../engine/rendering/graphicsQuality';
import type { CraneRuntime, TelemetrySnapshot } from '../../environments/shared/CraneRuntime';
import type { CameraMode } from '../../environments/shared/CraneScene';
import { VirtualJoystick } from './VirtualJoystick';
import { SpreaderIndicator } from './OperatorHud';
import { AlignmentDisplay } from './AlignmentDisplay';
import { DEFAULT_KEY_BINDINGS, keyLabel, type KeyAction } from '../../gameplay/input/InputSystem';
import { SPREADER_LENGTH_BY_SIZE } from '../../gameplay/simulation/CraneSimulation';
import type { ContainerSize } from '../../gameplay/cargo/ContainerTypes';
import { LockIcon, UnlockIcon } from './Icons';

export interface OperatorControlsProps {
  runtime: CraneRuntime | null;
  telemetry: TelemetrySnapshot | null;
  camera: CameraMode;
  /** Extra key hints for environment-specific shortcuts. */
  extraHint?: string;
  /** HUD alarms (OVERLOAD, HIGH WIND…) to announce to screen readers. */
  alarms?: string[];
}

/**
 * Screen-reader announcer: radio messages and new alarms, read politely
 * (warnings assertively). Kept off screen; sighted players see the radio log.
 */
function Announcer({ radio, alarms }: { radio: TelemetrySnapshot['operator']['radio']; alarms: string[] }) {
  const lastId = useRef(radio.length ? radio[radio.length - 1].id : 0);
  const lastAlarms = useRef<string[]>(alarms);
  const [polite, setPolite] = useState('');
  const [urgent, setUrgent] = useState('');
  useEffect(() => {
    const fresh = radio.filter((m) => m.id > lastId.current);
    if (!fresh.length) return;
    lastId.current = fresh[fresh.length - 1].id;
    const warn = fresh.filter((m) => m.level === 'warn');
    if (warn.length) setUrgent(warn.map((m) => `${m.from}: ${m.text}`).join(' '));
    const info = fresh.filter((m) => m.level !== 'warn');
    if (info.length) setPolite(info.map((m) => `${m.from}: ${m.text}`).join(' '));
  }, [radio]);
  useEffect(() => {
    const added = alarms.filter((x) => !lastAlarms.current.includes(x));
    lastAlarms.current = alarms;
    if (added.length) setUrgent(`Alarm: ${added.join(', ')}`);
  }, [alarms]);
  return (
    <div className="sr-only">
      <div aria-live="polite" role="log">
        {polite}
      </div>
      <div aria-live="assertive" role="alert">
        {urgent}
      </div>
    </div>
  );
}

/** Sound captions (accessibility): the last few sounds as text, fading after a few seconds. */
function Captions({ captions }: { captions: TelemetrySnapshot['operator']['captions'] }) {
  const now = performance.now();
  const recent = captions.filter((c) => now - c.at < 3500);
  if (!recent.length) return null;
  return (
    <div className="captions" aria-hidden="true">
      {recent.map((c) => (
        <div key={c.id} className={`caption ${c.kind}`}>
          [{c.text}]
        </div>
      ))}
    </div>
  );
}

const LEVER_SIZES: ContainerSize[] = ['20ft', '40ft', '45ft'];

/** A detented mechanical lever for the spreader's telescopic length. */
function SpreaderLengthLever({ runtime, telemetry }: { runtime: CraneRuntime | null; telemetry: TelemetrySnapshot | null }) {
  const compatible = runtime?.sim.config.spreader.compatibleSizes ?? (['20ft', '40ft'] as ContainerSize[]);
  const lengths = LEVER_SIZES.filter((s) => compatible.includes(s));
  const current = telemetry?.state.spreader.length ?? SPREADER_LENGTH_BY_SIZE['40ft'];
  const currentSize = lengths.reduce((best, size) => Math.abs(SPREADER_LENGTH_BY_SIZE[size] - current) < Math.abs(SPREADER_LENGTH_BY_SIZE[best] - current) ? size : best, lengths[0] ?? '40ft');
  const locked = !!telemetry?.state.container.attached || telemetry?.state.spreader.twistlockState === 'LOCKING' || telemetry?.state.spreader.twistlockState === 'UNLOCKING';
  return (
    <div className={`spreader-length-lever${locked ? ' locked' : ''}`}>
      <span className="lever-title">SPREADER LENGTH</span>
      <div className="lever-control">
        <input
          type="range"
          aria-label="Spreader length"
          min={0}
          max={Math.max(1, lengths.length - 1)}
          step={1}
          value={Math.max(0, lengths.indexOf(currentSize))}
          disabled={locked || lengths.length < 2}
          onChange={(e) => runtime?.setSpreaderLength(lengths[Number(e.target.value)])}
        />
        <output>{currentSize.replace('ft', ' FT')}</output>
      </div>
      <div className="lever-detents" aria-hidden="true">
        {lengths.map((size) => <i key={size} className={size === currentSize ? 'on' : ''}>{size.replace('ft', '')}</i>)}
      </div>
    </div>
  );
}

/**
 * Operator controls shared by every environment: cab switches, the radio,
 * both on-screen joysticks, the spreader buttons, the emergency stop and the
 * key hints (spec §5, §24.3).
 */
export function OperatorControls({ runtime, telemetry, camera, extraHint, alarms = [] }: OperatorControlsProps) {
  const [showRadio, setShowRadio] = useState(() => window.innerWidth > 900);
  const [showSensor, setShowSensor] = useState(true);
  const controls = useLive(liveControls);
  const a11y = useLive(liveAccessibility);
  const stick = Math.round(150 * controls.stickSize);
  const graphics = useLive(liveGraphics);
  // Live bindings from the menu's Controls settings (updated in place).
  const keyBindings = DEFAULT_KEY_BINDINGS;
  const op = telemetry?.operator;
  const eStop = telemetry?.state.emergencyStop ?? false;
  const lastRadio = op?.radio[op.radio.length - 1];
  const motionLock = telemetry?.state.input.motionLock ?? null;

  const hoistJoystick = useCallback((_x: number, y: number) => runtime && (runtime.joysticks.hoist = y), [runtime]);
  const trolleyJoystick = useCallback(
    (x: number, y: number) => {
      if (!runtime) return;
      runtime.joysticks.trolleyX = x;
      runtime.joysticks.trolleyY = y;
    },
    [runtime],
  );

  return (
    <>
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
          <button className={`switch sensor-switch ${showSensor ? 'on' : ''}`} onClick={() => setShowSensor(!showSensor)} aria-pressed={showSensor}>
            SENSOR
          </button>
          <button className={`switch ${op.lasers ? 'on' : ''}`} onClick={() => runtime?.toggleLasers()} aria-pressed={op.lasers}>
            LASER
          </button>
          {camera === 'cab' && (
            <button className="switch" onClick={() => runtime?.resetView()}>
              VIEW
            </button>
          )}
        </div>
      )}

      {telemetry && op && showSensor && <AlignmentDisplay r={telemetry.alignment} lasers={op.lasers} />}

      {(camera === 'floor' || camera === 'spreader') && (
        <div className={`view-reticle ${camera}`} aria-hidden="true">
          <span className="tag">{camera === 'floor' ? 'FLOOR WINDOW · LOOKING DOWN' : 'SPREADER CAM · 2 BOXES UP'}</span>
          <i className="h" />
          <i className="v" />
        </div>
      )}

      {op && showRadio && (
        <div className="radio-log" aria-label="Radio log">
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

      {graphics.showFps && telemetry && (
        <div className="fps-meter" aria-hidden="true">
          <b>{Math.round(telemetry.stats.renderFps)}</b> fps · {telemetry.stats.cpuMs.toFixed(1)} ms cpu · {telemetry.stats.drawCalls} draws · {telemetry.stats.backend}
          {telemetry.stats.dynamicScale < 0.999 ? ` · res ${Math.round(telemetry.stats.dynamicScale * 100)}%` : ''}
        </div>
      )}
      {op && a11y.announceRadio && <Announcer radio={op.radio} alarms={alarms} />}
      {op && a11y.captions && <Captions captions={op.captions} />}

      <div className={`controls-dock${controls.swapSticks ? ' swapped' : ''}`}>
        <VirtualJoystick label="Hoist" axes="vertical" size={stick} onChange={hoistJoystick} hints={controls.touchHints ? { up: 'RAISE', down: 'LOWER' } : undefined} />
        <div className="center-controls">
          {telemetry && <SpreaderIndicator state={telemetry.state} />}
          <SpreaderLengthLever runtime={runtime} telemetry={telemetry} />
          <div className="spreader-buttons">
            <button
              type="button"
              className={`spreader-btn lock ${telemetry?.state.spreader.twistlockState === 'LOCKED' ? 'on' : ''}`}
              aria-label="Lock spreader"
              title="Lock spreader (L)"
              onPointerDown={(e) => {
                e.preventDefault();
                runtime?.requestLock();
              }}
            >
              <LockIcon />
              <small>LOCK</small>
            </button>
            <button
              type="button"
              className={`spreader-btn unlock ${telemetry?.state.spreader.twistlockState === 'UNLOCKED' ? 'on' : ''}`}
              aria-label="Unlock spreader"
              title="Unlock spreader (U)"
              onPointerDown={(e) => {
                e.preventDefault();
                runtime?.requestUnlock();
              }}
            >
              <UnlockIcon />
              <small>UNLOCK</small>
            </button>
          </div>
          <button className={`estop ${eStop ? 'active' : ''}`} onClick={() => runtime?.toggleEmergencyStop()} aria-pressed={eStop}>
            {eStop ? 'E-STOP\nRESET' : 'E-STOP'}
          </button>
        </div>
        <VirtualJoystick
          label="Trolley / gantry"
          axes="both"
          size={stick}
          axisLock={motionLock === 'trolley' ? 'vertical' : motionLock === 'gantry' ? 'horizontal' : null}
          onChange={trolleyJoystick}
          hints={controls.touchHints ? { up: 'SHIP', down: 'DOCK', left: 'L', right: 'R' } : undefined}
        />
        {motionLock && <span className="axis-lock-indicator">{motionLock === 'trolley' ? 'TROLLEY' : 'GANTRY'} AXIS LOCKED</span>}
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
              [['lasers'], 'lasers'],
            ] as Array<[KeyAction[], string]>
          )
            .map(([actions, label]) => `${actions.map((a) => keyLabel(keyBindings[a][0] ?? '?')).join('/')} ${label}`)
            .join(' · ')}{' '}
          · C camera · P pause · Esc menu · drag to look{extraHint ? ` · ${extraHint}` : ''}
        </div>

    </>
  );
}
