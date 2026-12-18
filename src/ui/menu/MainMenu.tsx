import { useRef } from 'react';
import { useMenuNav } from './useMenuNav';

interface Entry {
  label: string;
  hint?: string;
  badge?: string;
  disabled?: boolean;
  onSelect?: () => void;
  dev?: boolean;
  primary?: boolean;
}

export interface MainMenuProps {
  onStartShift: () => void;
  /** Null when there is no saved career to continue. */
  onContinue: (() => void) | null;
  continueHint?: string;
  onUpgrades: () => void;
  onStats: () => void;
  onArcade: () => void;
  onSandbox: () => void;
  onSettings: () => void;
  onControls: () => void;
  /** e.g. "12,400 cr · Gen 1 Legacy Mechanical" */
  careerLine?: string | null;
}

export function MainMenu({ onStartShift, onContinue, continueHint, onUpgrades, onStats, onArcade, onSandbox, onSettings, onControls, careerLine }: MainMenuProps) {
  const list = useRef<HTMLDivElement>(null);
  useMenuNav(list);
  const entries: Entry[] = [
    { label: 'Start Shift', hint: careerLine ? 'Choose a port call, crane and conditions' : 'Begin your career on an old mechanical crane', onSelect: onStartShift, primary: !onContinue },
    { label: 'Continue Career', hint: onContinue ? continueHint : 'No saved career yet', disabled: !onContinue, onSelect: onContinue ?? undefined, primary: !!onContinue },
    { label: 'Arcade Rush', hint: 'Fast crane, auto grab and drop, chase the multiplier', badge: 'NEW', onSelect: onArcade },
    { label: 'Crane Upgrades', hint: 'Motors, brakes, ropes, spreader, anti-sway, new cranes', onSelect: onUpgrades },
    { label: 'Career Statistics', hint: 'Containers, earnings, safety, saves', onSelect: onStats },
    { label: 'Settings', hint: 'Graphics quality, audio', onSelect: onSettings },
    { label: 'Controls', hint: 'Key bindings and touch', onSelect: onControls },
    { label: 'Physics Sandbox', hint: 'Development environment', badge: 'DEV', onSelect: onSandbox, dev: true },
  ];
  const focus = onContinue ? 'Continue Career' : 'Start Shift';
  return (
    <main className="menu-main screen-in">
      <header className="menu-title">
        <p className="menu-eyebrow">Ship-to-shore gantry crane</p>
        <h1>
          Port Crane <em>Simulator</em>
        </h1>
        <div className="menu-rule" />
        {careerLine && <p className="menu-career">{careerLine}</p>}
      </header>
      <nav className="menu-list" ref={list} aria-label="Main menu">
        {entries.map((e) => (
          <button
            key={e.label}
            className={`menu-item${e.dev ? ' dev' : ''}`}
            disabled={e.disabled}
            aria-disabled={e.disabled}
            onClick={e.onSelect}
            data-autofocus={e.label === focus ? '' : undefined}
          >
            <span className="menu-item-label">{e.label}</span>
            <span className="menu-item-hint">{e.hint}</span>
            {e.badge && <span className={`menu-badge${e.dev ? ' dev' : ''}`}>{e.badge}</span>}
          </button>
        ))}
      </nav>
      <footer className="menu-footer">v0.8 · Stage 8 build · WebGPU / WebGL2</footer>
    </main>
  );
}
