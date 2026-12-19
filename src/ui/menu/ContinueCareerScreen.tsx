import { useRef, useState } from 'react';
import type { SaveSystem } from '../../gameplay/career/SaveSystem';
import { usd } from '../../gameplay/career/money';
import { useMenuNav } from './useMenuNav';

export interface ContinueCareerScreenProps {
  saves: SaveSystem;
  onBack: () => void;
  onOpen: (id: string) => void;
  onWorkshop: (id: string) => void;
  onStats: (id: string) => void;
  onChanged: () => void;
  onAllDeleted: () => void;
}

/** Every career save, newest first, with independent open/delete actions. */
export function ContinueCareerScreen({ saves, onBack, onOpen, onWorkshop, onStats, onChanged, onAllDeleted }: ContinueCareerScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [items, setItems] = useState(() => saves.list());
  const [confirm, setConfirm] = useState<string | null>(null);

  const remove = (id: string) => {
    if (!saves.delete(id)) return;
    const remaining = saves.list();
    setItems(remaining);
    setConfirm(null);
    if (!remaining.length) onAllDeleted();
    else onChanged();
  };

  return (
    <div className="settings continue-careers screen-in">
      <div className="settings-head">
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        <h2>Continue career</h2>
        <span className="chip static">{items.length} save{items.length === 1 ? '' : 's'}</span>
      </div>
      <div className="settings-body" ref={body}>
        {items.length === 0 ? (
          <div className="empty-careers"><h3>No saved careers</h3><p>Start a new career to create your first save.</p><button className="chip buy" onClick={onBack}>Back to main menu</button></div>
        ) : (
          <div className="save-list">
            {items.map((item) => {
              const ships = item.career.stats.shipsCompleted;
              return (
                <article className="save-card" key={item.id} data-save-id={item.id}>
                  <div className="save-card-main">
                    <div>
                      <span className="save-mode">{item.career.mode === 'free' ? 'FREE TO PLAY' : 'CAMPAIGN'} · {item.career.difficulty.toUpperCase()}</span>
                      <h3>{item.career.name}</h3>
                      <p>{item.shift?.vessel || 'Ready for the next port call'} · {new Date(item.savedAt).toLocaleString()}</p>
                    </div>
                    <div className="save-card-stats">
                      <b>{usd(item.career.balance)}</b>
                      <span>{ships} ship{ships === 1 ? '' : 's'} completed</span>
                      <small>{item.career.stats.turnarounds} turnaround{item.career.stats.turnarounds === 1 ? '' : 's'} · {item.career.stats.containersMoved} containers</small>
                    </div>
                  </div>
                  {confirm === item.id ? (
                    <div className="delete-confirm" role="alert">
                      <span>Delete <b>{item.career.name}</b>? This cannot be undone.</span>
                      <button className="chip danger" onClick={() => remove(item.id)}>Yes, delete save</button>
                      <button className="chip" onClick={() => setConfirm(null)}>Cancel</button>
                    </div>
                  ) : (
                    <div className="save-card-actions">
                      <button className="chip buy" onClick={() => onOpen(item.id)}>Continue</button>
                      <button className="chip" onClick={() => onWorkshop(item.id)}>Workshop</button>
                      <button className="chip" onClick={() => onStats(item.id)}>Statistics</button>
                      <button className="chip danger" onClick={() => setConfirm(item.id)}>Delete</button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
