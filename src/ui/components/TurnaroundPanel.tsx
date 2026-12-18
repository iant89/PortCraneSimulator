import type { TurnaroundReport } from '../../gameplay/cargo/TurnaroundReport';

const hms = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}`;
};

/**
 * Ship turnaround summary (spec §26 steps 34–38): the completion checks the
 * CMS ran over the manifest and the ship, the call's statistics, and the
 * next vessel.
 */
export function TurnaroundPanel({ report, onNextVessel, onClose }: { report: TurnaroundReport; onNextVessel: () => void; onClose: () => void }) {
  const s = report.stats;
  const tiles: Array<[string, string, 'ok' | 'warn' | 'bad' | '']> = [
    ['DISCHARGED', String(s.discharged), ''],
    ['LOADED', String(s.loaded), ''],
    ['CALL TIME', hms(s.totalDuration), ''],
    ['MOVES / H', s.movesPerHour.toFixed(1), ''],
    ['DISCHARGE', hms(s.dischargeDuration), ''],
    ['LOADING', hms(s.loadDuration), ''],
    ['TRUCKS', String(s.trucks), ''],
    ['CREW JOBS', String(s.crewOrders), ''],
    ['HATCH CYCLES', String(s.hatchCycles), ''],
    ['COLLISIONS', String(s.collisions), s.collisions ? 'warn' : 'ok'],
    ['DAMAGED', String(s.damaged), s.damaged ? 'bad' : 'ok'],
    ['SAFETY', s.safetyViolations ? `${s.safetyViolations} · ${s.safetyFines.toLocaleString('en-GB')} cr` : 'Clean', s.safetyViolations ? (s.safetyFines ? 'bad' : 'warn') : 'ok'],
  ];
  return (
    <div className="turnaround-card" role="dialog" aria-label="Turnaround complete">
      <div className="turnaround-head">
        <span>{report.ok ? 'TURNAROUND COMPLETE' : 'TURNAROUND CHECKS FAILED'}</span>
        <b>{report.vessel}</b>
      </div>
      <ul className="turnaround-checks">
        {report.checks.map((c) => (
          <li key={c.id} className={c.ok ? 'ok' : 'bad'}>
            <i>{c.ok ? '✓' : '✗'}</i> {c.label}
            {!c.ok && c.details.length > 0 && <em> · {c.details.join(', ')}</em>}
          </li>
        ))}
      </ul>
      <div className="turnaround-stats">
        {tiles.map(([k, v, tone]) => (
          <div key={k} className={tone}>
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {s.skipped > 0 && <div className="turnaround-note">{s.skipped} container(s) beyond this crane's limits were left for another crane.</div>}
      <div className="turnaround-actions">
        <button onClick={onClose}>Stay at the berth</button>
        <button className="primary" onClick={onNextVessel}>
          Next vessel
        </button>
      </div>
    </div>
  );
}
