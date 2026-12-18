import type { TurnaroundReport } from '../../gameplay/cargo/TurnaroundReport';
import type { PaySnapshot } from '../../environments/ship-berth/BerthRuntime';

const cr = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('en-GB')} cr`;

/** The shift's pay slip: what the operator earned and was charged, by kind. */
function PaySlip({ pay }: { pay: PaySnapshot }) {
  const sum = (kinds: string[]) => pay.entries.filter((e) => kinds.includes(e.kind)).reduce((a, e) => a + e.amount, 0);
  const t = pay.totals;
  const rows: Array<[string, number]> = [
    [`Container moves (${t.moves})`, sum(['MOVE'])],
    ['Port call completion', sum(['COMPLETION'])],
    ['Productivity bonus', sum(['PRODUCTIVITY'])],
    [`Damage and collisions (${t.damaged} damaged)`, sum(['DAMAGE', 'COLLISION'])],
    ['Fines and overloads', sum(['FINE', 'OVERLOAD'])],
  ];
  return (
    <div className="pay-slip">
      <div className="pay-slip-head">PAY SLIP</div>
      {rows
        .filter(([, v], i) => v !== 0 || i < 2)
        .map(([k, v]) => (
          <div key={k} className={v < 0 ? 'debit' : ''}>
            <span>{k}</span>
            <b>{cr(v)}</b>
          </div>
        ))}
      <div className="total">
        <span>Net for the shift</span>
        <b>{cr(t.net)}</b>
      </div>
      <div className="balance">
        <span>
          Accuracy {t.measured ? Math.round((t.accurate / t.measured) * 100) : 0}% · balance
        </span>
        <b>{cr(pay.balance)}</b>
      </div>
    </div>
  );
}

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
export function TurnaroundPanel({ report, pay, onNextVessel, onClose }: { report: TurnaroundReport; pay?: PaySnapshot | null; onNextVessel: () => void; onClose: () => void }) {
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
      {pay && <PaySlip pay={pay} />}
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
