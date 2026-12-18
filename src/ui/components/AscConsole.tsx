import { useEffect, useState } from 'react';
import type { AscConsoleSnapshot } from '../../environments/ship-berth/BerthRuntime';
import { ASC_VIEWS, ASC_VIEW_LABELS, type AscCameraView } from '../../environments/ship-berth/ascVisuals';
import './AscConsole.css';

const PHASE_LABEL: Record<AscConsoleSnapshot['phase'], string> = {
  IDLE: 'Idle',
  PARK: 'Parking',
  RAISE: 'Hoisting',
  TRAVEL: 'Travelling',
  WAIT_INTERLOCK: 'Interlock wait',
  REMOTE: 'Remote assist',
  LOWER: 'Lowering',
  LOCK: 'Twistlocks locking',
  UNLOCK: 'Twistlocks opening',
};

export interface AscConsoleProps {
  asc: AscConsoleSnapshot;
  /** Simulated time of day (hours) for the feed timestamp. */
  timeOfDay: number;
  onCrane: (id: string) => void;
  onView: (view: AscCameraView) => void;
  onApprove: () => void;
  onExit: () => void;
}

const clock = (h: number) => {
  const s = Math.floor((((h % 24) + 24) % 24) * 3600);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

/**
 * Remote operator station for the automated stacking cranes: the camera
 * feed fills the screen (with a CCTV look and its caption burned in),
 * with the crane list, camera selector, drive readouts and the remote
 * assist request over it.
 */
export function AscConsole({ asc, timeOfDay, onCrane, onView, onApprove, onExit }: AscConsoleProps) {
  const [compact, setCompact] = useState(() => window.innerWidth < 760);
  useEffect(() => {
    const r = () => setCompact(window.innerWidth < 760);
    window.addEventListener('resize', r);
    return () => window.removeEventListener('resize', r);
  }, []);
  const camNo = ASC_VIEWS.indexOf(asc.view) + 1;
  const downView = asc.view === 'TROLLEY' || asc.view === 'SPREADER';
  return (
    <div className="asc-console" aria-label="ASC remote operator console">
      <div className="asc-feed-frame" aria-hidden="true">
        <div className="asc-scan" />
        {downView && <div className={`asc-reticle ${asc.view === 'SPREADER' ? 'corner' : ''}`} />}
        <div className="asc-caption tl">
          {asc.craneId} · CAM {camNo} {ASC_VIEW_LABELS[asc.view].toUpperCase()}
        </div>
        <div className="asc-caption tr">
          <span className="asc-rec">●</span> {clock(timeOfDay)}
        </div>
        <div className="asc-caption bl">
          {asc.position} · H {asc.hoistHeight.toFixed(1)} m · X {asc.gantryX.toFixed(1)}
        </div>
      </div>

      <section className="asc-panel asc-status">
        <header>
          <b>{asc.craneId}</b>
          <span className={`asc-phase ${asc.remoteWaiting ? 'warn' : asc.phase === 'WAIT_INTERLOCK' ? 'hold' : ''}`}>{PHASE_LABEL[asc.phase]}</span>
          <button className="asc-exit" onClick={onExit} aria-label="Leave ASC cameras">
            ✕
          </button>
        </header>
        <div className="asc-job">{asc.job ?? 'No job · waiting for the yard system'}</div>
        <dl className="asc-readouts">
          <div>
            <dt>Gantry</dt>
            <dd>{asc.gantrySpeed.toFixed(1)} m/s</dd>
          </div>
          <div>
            <dt>Trolley</dt>
            <dd>{asc.trolleySpeed.toFixed(2)} m/s</dd>
          </div>
          <div>
            <dt>Hoist</dt>
            <dd>{asc.hoistHeight.toFixed(1)} m</dd>
          </div>
          <div>
            <dt>Load</dt>
            <dd>{asc.loadTonnes === null ? '—' : `${asc.loadTonnes.toFixed(0)} t`}</dd>
          </div>
          <div>
            <dt>Locks</dt>
            <dd className={asc.locked ? 'on' : ''}>{asc.locked ? 'LOCKED' : 'OPEN'}</dd>
          </div>
          <div>
            <dt>Moves</dt>
            <dd>{asc.moves}</dd>
          </div>
        </dl>
        {!compact && (
          <ul className="asc-log">
            {asc.log.map((l, i) => (
              <li key={`${i}-${l}`}>{l}</li>
            ))}
          </ul>
        )}
        <div className="asc-yard">
          Yard: {asc.yardBoxes} boxes · {asc.yardMoves} ASC moves this shift
        </div>
      </section>

      {asc.remoteWaiting && (
        <div className="asc-remote" role="alert">
          <div>
            <b>Remote assist requested</b>
            <span>{asc.remoteLabel}. Check the clearance on the cameras, then approve.</span>
          </div>
          <button onClick={onApprove}>Approve landing (Enter)</button>
        </div>
      )}

      <section className="asc-panel asc-picker">
        <div className="asc-views" role="radiogroup" aria-label="Camera">
          {ASC_VIEWS.map((v, i) => (
            <button key={v} role="radio" aria-checked={v === asc.view} className={v === asc.view ? 'on' : ''} onClick={() => onView(v)}>
              {i + 1} · {compact ? v.toLowerCase() : ASC_VIEW_LABELS[v]}
            </button>
          ))}
        </div>
        <div className="asc-cranes" role="radiogroup" aria-label="Crane">
          {asc.cranes.map((c) => (
            <button key={c.id} role="radio" aria-checked={c.id === asc.craneId} className={`${c.id === asc.craneId ? 'on' : ''} ${c.remote ? 'remote' : ''}`} onClick={() => onCrane(c.id)} title={PHASE_LABEL[c.phase]}>
              {c.id.replace('ASC ', '')}
            </button>
          ))}
        </div>
        {!compact && <div className="asc-hint">V camera · [ ] crane · Enter approve · Esc leave</div>}
      </section>
    </div>
  );
}
