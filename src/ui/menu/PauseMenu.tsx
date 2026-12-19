import { useRef, useState } from 'react';
import { useMenuNav } from './useMenuNav';

export interface PauseMenuProps {
  onResume: () => void;
  onRestart: () => void;
  onSettings: () => void;
  onControls: () => void;
  onDebug: () => void;
  onMainMenu: () => void;
}

export function PauseMenu({ onResume, onRestart, onSettings, onControls, onDebug, onMainMenu }: PauseMenuProps) {
  const list = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState(false);
  useMenuNav(list);
  return (
    <div className="pause-scrim screen-in" role="dialog" aria-modal="true" aria-label="Paused">
      <div className="pause-card">
        <p className="menu-eyebrow">Simulation paused</p>
        <h2>Paused</h2>
        <div className="menu-rule" />
        <div className="menu-list" ref={list}>
          {confirm ? (
            <>
              <p className="pause-confirm">Leave to the main menu? Career pay is saved as you work; the ship's progress and sandbox state are not.</p>
              <button className="menu-item" onClick={() => setConfirm(false)} data-autofocus>
                <span className="menu-item-label">Stay</span>
              </button>
              <button className="menu-item danger" onClick={onMainMenu}>
                <span className="menu-item-label">Leave</span>
              </button>
            </>
          ) : (
            <>
              <button className="menu-item primary" onClick={onResume} data-autofocus>
                <span className="menu-item-label">Resume</span>
                <span className="menu-item-hint">Esc</span>
              </button>
              <button className="menu-item" onClick={onRestart}>
                <span className="menu-item-label">Restart</span>
                <span className="menu-item-hint">Reload the scene</span>
              </button>
              <button className="menu-item" onClick={onSettings}>
                <span className="menu-item-label">Settings</span>
              </button>
              <button className="menu-item" onClick={onControls}>
                <span className="menu-item-label">Controls</span>
              </button>
              <button className="menu-item" onClick={onDebug}>
                <span className="menu-item-label">Debug &amp; cheats</span>
                <span className="menu-item-hint">`</span>
              </button>
              <button className="menu-item" onClick={() => setConfirm(true)}>
                <span className="menu-item-label">Main Menu</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
