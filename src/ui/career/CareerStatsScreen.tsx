import { useRef, useState } from 'react';
import { factoryConfig } from '../../gameplay/career/CraneCatalogue';
import { handlingAccuracy, type CareerSystem } from '../../gameplay/career/CareerSystem';
import type { SaveSystem } from '../../gameplay/career/SaveSystem';
import { useMenuNav } from '../menu/useMenuNav';
import { usd } from './WorkshopScreen';

const hours = (s: number) => `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;

export interface CareerStatsScreenProps {
  career: CareerSystem | null;
  saves: SaveSystem;
  onNewCareer: () => void;
  /** After an import replaced the save. */
  onImported: () => void;
  onBack: () => void;
}

/** Career statistics (spec §25) and save management (export, import, new career). */
export function CareerStatsScreen({ career, saves, onNewCareer, onImported, onBack }: CareerStatsScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [confirmNew, setConfirmNew] = useState(false);
  const [transfer, setTransfer] = useState<null | 'export' | 'import'>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const s = career?.state.stats;
  const acc = s ? handlingAccuracy(s) : null;
  const tiles: Array<[string, string, string?]> = s
    ? [
        ['Containers moved', s.containersMoved.toLocaleString('en-GB'), `${s.discharged} off · ${s.loaded} on`],
        ['Ships unloaded', String(s.shipsUnloaded)],
        ['Ships loaded', String(s.shipsLoaded)],
        ['Ships completed', String(s.shipsCompleted)],
        ['Ship turnarounds', String(s.turnarounds), `${s.shifts} shift${s.shifts === 1 ? '' : 's'} worked`],
        ['Total earnings', usd(s.totalEarnings)],
        ['Damage costs', usd(s.damageCosts), `${s.damagedContainers} damaged · ${s.collisions} contacts`],
        ['Fines', usd(s.fines), `${s.overloads} overload trip${s.overloads === 1 ? '' : 's'}`],
        ['Safety violations', String(s.safetyViolations)],
        ...(career?.state.cheated ? ([['Cheats used', 'Yes', 'Developer cheats were applied']] as Array<[string, string, string?]>) : []),
        ['Operating hours', hours(s.operatingSeconds)],
        ['Handling accuracy', acc === null ? '—' : `${Math.round(acc * 100)} %`, s.measuredMoves ? `avg ${((s.landingErrorSum / s.measuredMoves) * 100).toFixed(1)} cm off target` : 'no moves yet'],
        ['Best pace', s.bestMovesPerHour ? `${s.bestMovesPerHour.toFixed(1)} moves/h` : '—'],
        ['Equipment bought', usd(s.spent)],
      ]
    : [];

  const exportSave = () => {
    const t = saves.exportText();
    setText(t ?? '');
    setTransfer('export');
    setNote(t ? 'Copy this text somewhere safe. Import it on any device to restore the career.' : 'Nothing saved yet.');
    if (t) navigator.clipboard?.writeText(t).then(() => setNote('Copied to the clipboard. Keep it somewhere safe; import it to restore the career.'), () => undefined);
  };

  const importSave = () => {
    if (saves.importText(text)) {
      setNote('Career imported.');
      setTransfer(null);
      onImported();
    } else setNote('That is not a Port Crane Simulator save.');
  };

  return (
    <div className="settings career-stats screen-in">
      <div className="settings-head">
        <h2>Career statistics</h2>
        {career && <span className="chip static balance">{usd(career.balance)}</span>}
        <button className="back-btn" onClick={onBack}>
          Back
        </button>
      </div>
      <div className="settings-body" ref={body}>
        {career ? (
          <>
            <p className="note">
              Operator since {new Date(career.state.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} · crane in service: Gen {factoryConfig(career.state.activeCraneId).generation} {factoryConfig(career.state.activeCraneId).name} · {career.state.cranes.length} crane{career.state.cranes.length === 1 ? '' : 's'} owned
            </p>
            <div className="career-tiles">
              {tiles.map(([k, v, sub]) => (
                <div key={k}>
                  <span>{k}</span>
                  <b>{v}</b>
                  {sub && <small>{sub}</small>}
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="note">No career yet. Start a shift to begin on the old mechanical crane.</p>
        )}
        {saves.lastError && <p className="note warn">{saves.lastError}</p>}

        <h3>Saved career</h3>
        <div className="chips">
          <button className="chip" onClick={exportSave} disabled={!career}>
            Export save
          </button>
          <button className="chip" onClick={() => { setTransfer('import'); setText(''); setNote('Paste an exported save below.'); }}>
            Import save
          </button>
          {confirmNew ? (
            <>
              <button className="chip danger" onClick={() => { setConfirmNew(false); onNewCareer(); }}>
                Create another career
              </button>
              <button className="chip" onClick={() => setConfirmNew(false)}>
                Keep my career
              </button>
            </>
          ) : (
            <button className="chip" onClick={() => setConfirmNew(true)} disabled={!career}>
              New career…
            </button>
          )}
        </div>
        {confirmNew && <p className="note warn">Create a new career in a separate save? Your existing saves remain available in Continue. Export this save first if you might want a backup.</p>}
        {note && <p className="note">{note}</p>}
        {transfer && (
          <div className="save-transfer">
            <textarea value={text} readOnly={transfer === 'export'} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false} aria-label="Save text" />
            {transfer === 'import' && (
              <button className="chip" onClick={importSave} disabled={!text.trim()}>
                Import
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
