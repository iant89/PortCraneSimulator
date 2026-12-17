import { useState } from 'react';
import { DEFAULT_KEY_BINDINGS, KEY_ACTION_LABELS, keyLabel, rebindKey, type KeyAction, type KeyBindings } from '../../gameplay/input/InputSystem';
import { Panel } from './Panel';

export interface KeyBindingsPanelProps {
  bindings: KeyBindings;
  onChange: (bindings: KeyBindings) => void;
  /** Ask the input system to capture the next key press; undefined cancels. */
  capture: (cb: ((code: string) => void) | undefined) => void;
}

/** Configurable key bindings (spec §5.3, §24.4). */
export function KeyBindingsPanel({ bindings, onChange, capture }: KeyBindingsPanelProps) {
  const [listening, setListening] = useState<KeyAction | null>(null);

  const listen = (action: KeyAction) => {
    if (listening === action) {
      capture(undefined);
      setListening(null);
      return;
    }
    setListening(action);
    capture((code) => {
      setListening(null);
      if (code === 'Escape') return;
      onChange(rebindKey(bindings, action, code));
    });
  };

  return (
    <Panel title="Key bindings" className="nested" defaultOpen={false}>
      <div className="bindings">
        {(Object.keys(KEY_ACTION_LABELS) as KeyAction[]).map((a) => (
          <div key={a} className="binding">
            <span>{KEY_ACTION_LABELS[a]}</span>
            <button className={`btn key ${listening === a ? 'listening' : ''}`} onClick={() => listen(a)}>
              {listening === a ? 'Press a key…' : (bindings[a] ?? []).map(keyLabel).join(' / ') || 'unbound'}
            </button>
          </div>
        ))}
      </div>
      <button className="btn" onClick={() => onChange(structuredClone(DEFAULT_KEY_BINDINGS))}>
        Restore defaults
      </button>
    </Panel>
  );
}
