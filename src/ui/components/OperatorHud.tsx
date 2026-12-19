import type { CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import { REFUSAL_TEXT } from '../../gameplay/spreader/SpreaderSystem';
import { formatClock, WEATHER_LABEL, type EnvironmentState } from '../../gameplay/environment/EnvironmentSystem';
import { usd } from '../../gameplay/career/money';

export interface OperatorHudProps {
  state: CraneSimulationState;
  shiftTime: number;
  containersHandled: number;
  /** null until the career system exists (Stage 8). */
  earnings: number | null;
  /** null until the crew system exists (Stage 4). */
  crewClearance: boolean | null;
  /** null until a ship exists (Stage 3). */
  shipProgress: number | null;
  alerts: string[];
  /** Time of day and weather (Stage 7). */
  environment?: EnvironmentState;
  /** Permanent career-record pay reduction, if any. */
  careerRecordPenalty?: number;
}

const visibilityText = (m: number) => (m >= 10000 ? '10+ km' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const ARROWS = ['↓', '↙', '←', '↖', '↑', '↗', '→', '↘'];
/** Arrow showing where the wind blows toward, in screen terms (from 0° = from the sea). */
const windArrow = (fromDeg: number) => ARROWS[Math.round((((fromDeg % 360) + 360) % 360) / 45) % 8];

type Cell = { k: string; v: string; tone?: 'ok' | 'warn' | 'bad' | 'dim'; wide?: boolean };

/** Industrial operator HUD (spec §24.1). Every value is read from simulation state. */
export function OperatorHud(p: OperatorHudProps) {
  const s = p.state;
  const t = s.spreader.twistlockState;
  const status = s.emergencyStop ? 'E-STOP' : s.hoist.overload ? 'OVERLOAD' : s.container.attached ? 'LOADED' : 'READY';
  const cells: Cell[] = [
    { k: 'STATUS', v: status, tone: s.emergencyStop || s.hoist.overload ? 'bad' : 'ok' },
    { k: 'HOIST', v: `${s.loadClearance.toFixed(1)} m` },
    { k: 'TROLLEY', v: `${s.trolley.position.toFixed(1)} m` },
    { k: 'CONTAINER', v: s.container.id, wide: true },
    { k: 'WEIGHT', v: s.container.attached ? `${(s.hoist.measuredPayload / 1000).toFixed(1)} t` : '—', tone: s.container.attached ? undefined : 'dim' },
    { k: 'SPREADER', v: t, tone: t === 'LOCKED' ? 'ok' : t === 'UNLOCKED' ? 'bad' : 'warn' },
    { k: 'WIND', v: `${windArrow(s.wind.directionDeg)} ${s.wind.speed.toFixed(1)}`, tone: s.wind.speed > 15 ? 'bad' : s.wind.speed > 10 ? 'warn' : undefined },
    { k: 'A-SWAY', v: s.antiSway.active ? `L${s.antiSway.level}` : 'MAN', tone: s.antiSway.active ? 'ok' : 'warn' },
    ...(p.environment
      ? ([
          { k: 'CLOCK', v: formatClock(p.environment.timeOfDay) },
          {
            k: WEATHER_LABEL[p.environment.weather.condition].toUpperCase(),
            v: `VIS ${visibilityText(p.environment.weather.visibility)}`,
            tone: p.environment.weather.visibility < 500 ? 'bad' : p.environment.weather.visibility < 2000 ? 'warn' : undefined,
            wide: true,
          },
        ] as Cell[])
      : []),
    { k: 'SHIFT', v: clock(p.shiftTime), wide: true },
    { k: 'HANDLED', v: String(p.containersHandled), wide: true },
    { k: 'SHIFT PAY', v: p.earnings === null ? '—' : usd(p.earnings), tone: p.earnings === null ? 'dim' : p.earnings < 0 ? 'bad' : 'ok', wide: true },
    ...(p.careerRecordPenalty ? [{ k: 'CAREER RECORD', v: `PAY −${Math.round(p.careerRecordPenalty * 100)}%`, tone: 'warn' as const, wide: true }] : []),
    { k: 'CREW', v: p.crewClearance === null ? '—' : p.crewClearance ? 'CLEAR' : 'HOLD', tone: p.crewClearance === false ? 'bad' : p.crewClearance ? 'ok' : 'dim', wide: true },
    { k: 'SHIP', v: p.shipProgress === null ? '—' : `${Math.round(p.shipProgress * 100)}%`, tone: p.shipProgress === null ? 'dim' : undefined, wide: true },
  ];
  return (
    <div className="hud" role="status">
      <div className="hud-statusbar">
        <span className="hud-live"><i /> LIVE OPERATIONS</span>
        <b className={s.emergencyStop || s.hoist.overload ? 'bad' : 'ok'}>{status}</b>
        <span className="hud-conditions">{p.environment ? `${formatClock(p.environment.timeOfDay)} · ${WEATHER_LABEL[p.environment.weather.condition]}` : 'CRANE CONTROL'}</span>
      </div>
      <div className="hud-grid">
        {cells.map((c) => (
          <div key={c.k} className={`${c.tone ?? ''} ${c.wide ? 'wide-only' : ''}`}>
            <span>{c.k}</span>
            <b>{c.v}</b>
          </div>
        ))}
      </div>
      {p.alerts.length > 0 && <div className="hud-alarms">{p.alerts.map((a) => <div key={a} className="alarm">{a}</div>)}</div>}
    </div>
  );
}

/**
 * Spreader indicator (spec §6): alignment, locking status, connection,
 * incorrect positioning and release, with a magnified alignment target once
 * the spreader is near a container.
 */
export function SpreaderIndicator({ state }: { state: CraneSimulationState }) {
  const sp = state.spreader;
  const a = sp.alignment;
  // Within a few metres of the container roof (centre height × 2 = roof height).
  const near = !!a && a.overContainer && state.loadClearance < state.container.position.y * 2 + 8;
  const message = sp.lastRefusal
    ? { text: REFUSAL_TEXT[sp.lastRefusal], tone: 'bad' }
    : sp.twistlockState === 'LOCKING'
      ? { text: 'Locking…', tone: 'warn' }
      : sp.twistlockState === 'UNLOCKING'
        ? { text: 'Releasing…', tone: 'warn' }
        : state.container.attached
          ? state.container.record.state === 'PLACED'
            ? { text: 'Placed: unlock to release', tone: 'ok' }
            : { text: 'Connected', tone: 'ok' }
          : sp.landed && a?.withinTolerance
            ? { text: state.container.record.state === 'SECURED' ? 'Lashed: not cleared' : 'Aligned: lock now', tone: state.container.record.state === 'SECURED' ? 'bad' : 'ok' }
            : sp.landed
              ? { text: a?.inCapture ? 'Seating…' : 'Misaligned: lift and reposition', tone: a?.inCapture ? 'warn' : 'bad' }
              : near
                ? { text: a?.withinTolerance ? 'Aligned: lower' : 'Align over castings', tone: a?.withinTolerance ? 'ok' : 'warn' }
                : state.container.record.state === 'RELEASED'
                  ? { text: 'Released', tone: 'ok' }
                  : { text: 'Spreader empty', tone: 'dim' };
  const k = 22 / 0.3;
  const dotX = a ? Math.max(-26, Math.min(26, a.offsetZ * k)) : 0;
  const dotY = a ? Math.max(-26, Math.min(26, -a.offsetX * k)) : 0;
  return (
    <div className="spreader-indicator">
      {/* Shape glyphs and labels appear with the colour-blind-safe setting; screen readers get the states. */}
      <div className="lamps" role="group" aria-label="Spreader lamps">
        <i className={`lamp amber ${sp.landed ? 'on' : ''}`} title="Landed" data-shape="▲" data-label="LANDED" role="img" aria-label={`Landed: ${sp.landed ? 'on' : 'off'}`} />
        <i className={`lamp blue ${!!(a?.withinTolerance || state.container.attached) ? 'on' : ''}`} title="Aligned" data-shape="◆" data-label="ALIGNED" role="img" aria-label={`Aligned: ${!!(a?.withinTolerance || state.container.attached) ? 'on' : 'off'}`} />
        <i className={`lamp green ${sp.twistlockState === 'LOCKED' ? 'on' : ''}`} title="Locked" data-shape="●" data-label="LOCKED" role="img" aria-label={`Locked: ${sp.twistlockState === 'LOCKED' ? 'on' : 'off'}`} />
        <i className={`lamp red ${sp.twistlockState === 'UNLOCKED' ? 'on' : ''}`} title="Unlocked" data-shape="■" data-label="UNLOCKED" role="img" aria-label={`Unlocked: ${sp.twistlockState === 'UNLOCKED' ? 'on' : 'off'}`} />
      </div>
      <div className={`msg ${message.tone}`}>{message.text}</div>
      {near && a && !state.container.attached && (
        <svg className="target" viewBox="-32 -32 64 64" width="64" height="64" aria-label="Alignment">
          <circle r="22" className="ring" />
          <line x1="-30" x2="30" y1="0" y2="0" className="ring" />
          <line y1="-30" y2="30" x1="0" x2="0" className="ring" />
          <circle cx={dotX} cy={dotY} r="5" className={a.withinTolerance ? 'dot ok' : a.inCapture ? 'dot warn' : 'dot bad'} />
        </svg>
      )}
    </div>
  );
}
