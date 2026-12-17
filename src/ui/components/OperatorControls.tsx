import { useCallback, useState } from 'react';
import type { CraneRuntime, TelemetrySnapshot } from '../../environments/shared/CraneRuntime';
import type { CameraMode } from '../../environments/shared/CraneScene';
import { VirtualJoystick } from './VirtualJoystick';
import { SpreaderIndicator } from './OperatorHud';
import { DEFAULT_KEY_BINDINGS, keyLabel, type KeyAction } from '../../gameplay/input/InputSystem';

export interface OperatorControlsProps {
  runtime: CraneRuntime | null;
  telemetry: TelemetrySnapshot | null;
  camera: CameraMode;
  /** Extra key hints for environment-specific shortcuts. */
  extraHint?: string;
}

/**
 * Operator controls shared by every environment: cab switches, the radio,
 * both on-screen joysticks, the spreader buttons, the emergency stop and the
 * key hints (spec §5, §24.3).
 */
export function OperatorControls({ runtime, telemetry, camera, extraHint }: OperatorControlsProps) {
  const [showRadio, setShowRadio] = useState(() => window.innerWidth > 900);
  // Live bindings from the menu's Controls settings (updated in place).
  const keyBindings = DEFAULT_KEY_BINDINGS;
  const op = telemetry?.operator;
  const eStop = telemetry?.state.emergencyStop ?? false;
  const lastRadio = op?.radio[op.radio.length - 1];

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
          · C camera · P pause · Esc menu · drag to look{extraHint ? ` · ${extraHint}` : ''}
        </div>

    </>
  );
}
