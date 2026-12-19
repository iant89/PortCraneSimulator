import { useRef } from 'react';
import { useMenuNav } from './useMenuNav';

interface Entry {
  label: string;
  hint?: string;
  badge?: string;
  onSelect: () => void;
  primary?: boolean;
  gapBefore?: boolean;
  separator?: boolean;
}

export interface MainMenuProps {
  /** Continue and its separating gap exist only when at least one save exists. */
  hasSaves: boolean;
  onContinue: () => void;
  onNewCareer: () => void;
  onSettings: () => void;
  onHelp: () => void;
  onArcade: () => void;
  onSandbox: () => void;
  careerLine?: string | null;
}

export function MainMenu({ hasSaves, onContinue, onNewCareer, onSettings, onHelp, onArcade, onSandbox, careerLine }: MainMenuProps) {
  const list = useRef<HTMLDivElement>(null);
  useMenuNav(list);
  const entries: Entry[] = [
    ...(hasSaves ? [{ label: 'Continue', hint: 'Choose a saved career', onSelect: onContinue, primary: true, gapBefore: false }] : []),
    ...(hasSaves ? [{ label: '', hint: '', onSelect: () => undefined, separator: true }] : []),
    { label: 'New Career', hint: 'Name, difficulty, port and mode', onSelect: onNewCareer, primary: !hasSaves },
    { label: 'Settings', hint: 'Graphics, audio, controls and accessibility', onSelect: onSettings },
    { label: 'Help', hint: 'How to play, upgrades and safety tickets', onSelect: onHelp },
    { label: '', hint: '', onSelect: () => undefined, separator: true },
    { label: 'Arcade', hint: 'Arcade Rush score challenge', badge: 'ARCADE', onSelect: onArcade },
    { label: 'Sandbox', hint: 'Physics sandbox and crane tuning', onSelect: onSandbox },
  ];
  const focus = hasSaves ? 'Continue' : 'New Career';
  return (
    <main className="menu-main screen-in">
      <header className="menu-title">
        <p className="menu-eyebrow">Ship-to-shore gantry crane</p>
        <h1>Port Crane <em>Simulator</em></h1>
        <div className="menu-rule" />
        {careerLine && <p className="menu-career">{careerLine}</p>}
      </header>
      <nav className="menu-list" ref={list} aria-label="Main menu">
        {entries.map((entry, index) => entry.separator ? (
          <div className="menu-gap" key={`gap-${index}`} aria-hidden="true" />
        ) : (
          <button
            key={entry.label}
            className={`menu-item${entry.primary ? ' primary' : ''}`}
            onClick={entry.onSelect}
            data-autofocus={entry.label === focus ? '' : undefined}
          >
            <span className="menu-item-label">{entry.label}</span>
            {entry.hint && <span className="menu-item-hint">{entry.hint}</span>}
            {entry.badge && <span className="menu-badge">{entry.badge}</span>}
          </button>
        ))}
      </nav>
      <footer className="menu-footer">v0.9 · Career, arcade and physics sandbox · WebGPU / WebGL2</footer>
    </main>
  );
}
