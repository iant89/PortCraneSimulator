import { useRef } from 'react';
import { useMenuNav } from './useMenuNav';

interface Entry {
  label: string;
  hint?: string;
  badge?: string;
  disabled?: boolean;
  onSelect?: () => void;
  dev?: boolean;
}

export interface MainMenuProps {
  onStartShift: () => void;
  onSandbox: () => void;
  onSettings: () => void;
  onControls: () => void;
}

export function MainMenu({ onStartShift, onSandbox, onSettings, onControls }: MainMenuProps) {
  const list = useRef<HTMLDivElement>(null);
  useMenuNav(list);
  const entries: Entry[] = [
    { label: 'Start Shift', hint: 'Work a container ship at the berth', badge: 'Stage 3', onSelect: onStartShift },
    { label: 'Continue Career', hint: 'Resume your progress', badge: 'Stage 8', disabled: true },
    { label: 'Crane Upgrades', hint: 'Cabs, spreaders, anti-sway', badge: 'Stage 8', disabled: true },
    { label: 'Career Statistics', hint: 'Containers, earnings, safety', badge: 'Stage 8', disabled: true },
    { label: 'Settings', hint: 'Graphics quality, audio', onSelect: onSettings },
    { label: 'Controls', hint: 'Key bindings and touch', onSelect: onControls },
    { label: 'Physics Sandbox', hint: 'Development environment', badge: 'DEV', onSelect: onSandbox, dev: true },
  ];
  return (
    <main className="menu-main screen-in">
      <header className="menu-title">
        <p className="menu-eyebrow">Ship-to-shore gantry crane</p>
        <h1>
          Port Crane <em>Simulator</em>
        </h1>
        <div className="menu-rule" />
      </header>
      <nav className="menu-list" ref={list} aria-label="Main menu">
        {entries.map((e) => (
          <button
            key={e.label}
            className={`menu-item${e.dev ? ' dev' : ''}`}
            disabled={e.disabled}
            aria-disabled={e.disabled}
            onClick={e.onSelect}
            data-autofocus={e.label === 'Start Shift' ? '' : undefined}
          >
            <span className="menu-item-label">{e.label}</span>
            <span className="menu-item-hint">{e.hint}</span>
            {e.badge && <span className={`menu-badge${e.dev ? ' dev' : ''}`}>{e.badge}</span>}
          </button>
        ))}
      </nav>
      <footer className="menu-footer">v0.3 · Stage 3 build · WebGPU / WebGL2</footer>
    </main>
  );
}
