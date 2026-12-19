import { SIGNAL_TEXT, type CrewActivity, type CrewSignal } from '../../gameplay/crew/GroundCrewSystem';
import type { BerthSnapshot } from '../../environments/ship-berth/BerthRuntime';
import { usd } from '../../gameplay/career/money';

const ACTIVITY_TEXT: Record<CrewActivity, string> = {
  IDLE: 'Standing by',
  WALKING: 'Walking',
  CLIMBING: 'On the ladder',
  WAITING_CLEAR: 'Waiting: area not clear',
  BLOCKED: 'Waiting',
  INSPECTING: 'Inspecting gear',
  UNLASHING: 'Unlashing',
  SECURING: 'Lashing',
  CONFIRMING: 'Confirming released',
  SIGNALLING: 'Signalling',
  RELEASING_CLEATS: 'Knocking off cleats',
  FITTING_CLEATS: 'Fitting cleats',
  OPERATING_HATCH: 'At hatch controls',
};

export const signalTone = (s: CrewSignal): 'ok' | 'bad' | 'warn' | 'dim' | 'info' =>
  s === 'STOP' ? 'bad' : s === 'AREA_NOT_CLEAR' ? 'warn' : s === 'READY_TO_LIFT' || s === 'CONTAINER_LANDED' ? 'ok' : s === 'NONE' ? 'dim' : 'info';

/** Hand signal from the signalman, big enough to read at a glance. */
export function SignalBadge({ signal }: { signal: CrewSignal }) {
  return (
    <div className={`signal-badge ${signalTone(signal)}`} role="status" aria-label={`Signalman: ${SIGNAL_TEXT[signal]}`}>
      <span>SIGNAL</span>
      <b>{signal === 'NONE' ? 'No signal' : SIGNAL_TEXT[signal]}</b>
    </div>
  );
}

/** Ground crew, quay trucks and safety board (spec §8, §13, §24.1): who is doing what, and the shift's safety record. */
export function CrewPanel({ berth }: { berth: BerthSnapshot }) {
  const s = berth.safety;
  return (
    <div className="crew-card" aria-label="Ground crew">
      <SignalBadge signal={berth.signal} />
      <ul className="crew-list">
        {berth.crew.map((m) => (
          <li key={m.id} className={m.activity === 'WAITING_CLEAR' || m.activity === 'BLOCKED' ? 'wait' : m.activity === 'IDLE' ? 'idle' : ''}>
            <b>{m.role === 'SIGNALMAN' ? `${m.name} ⚑` : m.name}</b>
            <span title={m.waitingFor ?? m.task ?? undefined}>
              {m.activity === 'BLOCKED' && m.waitingFor ? `Waiting: ${m.waitingFor}` : ACTIVITY_TEXT[m.activity]}
              {m.task && m.activity !== 'IDLE' ? <i> · {m.task}</i> : null}
            </span>
          </li>
        ))}
      </ul>
      {berth.trucks.length > 0 && (
        <>
          <div className="crew-subhead">QUAY TRUCKS</div>
          <ul className="crew-list trucks">
            {berth.trucks.map((t) => (
              <li key={t.id} className={t.status.startsWith('Holding') || t.status.startsWith('Waiting for the spreader') ? 'wait' : ''}>
                <b>
                  L{t.lane} · {t.plate}
                </b>
                <span title={t.cargo ?? undefined}>
                  {t.status}
                  {t.cargo ? <i> · {t.cargo}</i> : <i> · {t.mission === 'DISCHARGE' ? 'empty' : 'export'}</i>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={`safety-line ${s.violations ? (s.fines ? 'bad' : 'warn') : 'ok'}`}>
        SAFETY · {s.violations === 0 ? 'No violations' : `${s.violations} violation${s.violations === 1 ? '' : 's'} · ${s.fines ? `fines ${usd(s.fines)}` : 'warnings only'}`}
        {s.last && <div className="safety-last">{s.last}</div>}
      </div>
    </div>
  );
}
