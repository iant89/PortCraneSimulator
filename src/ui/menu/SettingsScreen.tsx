import { useEffect, useRef, useState } from 'react';
import { PRESET_VALUES, detectAutoPreset, effectiveGraphics, type GraphicsSettings, type QualityPreset } from '../../engine/rendering/graphicsQuality';
import type { KeyAction } from '../../gameplay/input/InputSystem';
import { factoryBindings, type UserSettings } from './settingsStore';
import { useMenuNav } from './useMenuNav';

export type SettingsTab = 'graphics' | 'audio' | 'controls';

const PRESETS: { id: QualityPreset; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'ultra', label: 'Ultra' },
];

const ACTION_LABELS: Record<KeyAction, string> = {
  trolleyForward: 'Trolley toward ship',
  trolleyBack: 'Trolley toward dock',
  gantryLeft: 'Gantry left',
  gantryRight: 'Gantry right',
  hoistRaise: 'Hoist raise',
  hoistLower: 'Hoist lower',
  emergencyStop: 'Emergency stop',
  spreaderLock: 'Spreader lock',
  spreaderUnlock: 'Spreader unlock',
};

const prettyKey = (code: string): string => {
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  return arrows[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '');
};

export interface SettingsScreenProps {
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  settings: UserSettings;
  onChange: (s: UserSettings) => void;
  onBack: () => void;
  /** True when a running scene exists, so renderer changes need a restart. */
  inGame: boolean;
}

export function SettingsScreen({ tab, onTab, settings, onChange, onBack, inGame }: SettingsScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [listening, setListening] = useState<{ action: KeyAction; slot: number } | null>(null);

  // Rebinding: capture the next key press before any game handler sees it.
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') return setListening(null);
      const bindings = { ...settings.bindings };
      for (const a of Object.keys(bindings) as KeyAction[]) bindings[a] = bindings[a].filter((k) => k !== e.code);
      const slots = [...bindings[listening.action]];
      slots.splice(Math.min(listening.slot, slots.length), 0, e.code);
      bindings[listening.action] = slots.slice(0, 2);
      onChange({ ...settings, bindings });
      setListening(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening, settings, onChange]);

  const g = settings.graphics;
  const setGraphics = (patch: Partial<GraphicsSettings>) => onChange({ ...settings, graphics: { ...g, ...patch } });
  const pickPreset = (preset: QualityPreset) => {
    if (preset === 'auto' || preset === 'custom') return setGraphics({ preset });
    setGraphics({ preset, ...PRESET_VALUES[preset] });
  };
  const eff = effectiveGraphics(g);
  const manual = (patch: Partial<GraphicsSettings>) => setGraphics({ ...eff, ...patch, preset: 'custom' });
  const setAudio = (k: keyof UserSettings['audio'], v: number) => onChange({ ...settings, audio: { ...settings.audio, [k]: v } });

  return (
    <div className="settings screen-in">
      <header className="settings-head">
        <button className="back-btn" onClick={onBack} aria-label="Back">
          ‹ Back
        </button>
        <h2>Settings</h2>
        <div className="tabs" role="tablist">
          {(['graphics', 'audio', 'controls'] as SettingsTab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => onTab(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </header>

      <div className="settings-body" ref={body} key={tab}>
        {tab === 'graphics' && (
          <section>
            <h3>Quality preset</h3>
            <div className="chips" role="radiogroup" aria-label="Quality preset">
              {PRESETS.map((p) => (
                <button key={p.id} role="radio" aria-checked={g.preset === p.id} className={`chip${g.preset === p.id ? ' on' : ''}`} onClick={() => pickPreset(p.id)}>
                  {p.label}
                </button>
              ))}
              {g.preset === 'custom' && <span className="chip on static">Custom</span>}
            </div>
            <p className="note">
              {g.preset === 'auto'
                ? `Auto picked ${detectAutoPreset()} for this device. WebGPU is used where available, with WebGL2 as the compatibility renderer. Both run identical simulation.`
                : 'WebGL may reduce shadows, resolution and effects, but never changes the simulation.'}
            </p>

            <label className="row">
              <span>Render resolution</span>
              <input type="range" min={0.5} max={1} step={0.05} value={eff.renderScale} onChange={(e) => manual({ renderScale: Number(e.target.value) })} />
              <output>{Math.round(eff.renderScale * 100)}%</output>
            </label>
            <label className="row">
              <span>Shadows</span>
              <button role="switch" aria-checked={eff.shadows} className={`toggle${eff.shadows ? ' on' : ''}`} onClick={() => manual({ shadows: !eff.shadows })}>
                {eff.shadows ? 'On' : 'Off'}
              </button>
            </label>
            <label className="row">
              <span>Anti-aliasing</span>
              <button role="switch" aria-checked={eff.antialias} className={`toggle${eff.antialias ? ' on' : ''}`} onClick={() => manual({ antialias: !eff.antialias })}>
                {eff.antialias ? 'On' : 'Off'}
              </button>
            </label>
            {inGame && <p className="note warn">Graphics changes apply when the scene restarts. Choose Restart in the pause menu.</p>}
          </section>
        )}

        {tab === 'audio' && (
          <section>
            <h3>Volume</h3>
            {(['master', 'music', 'effects'] as const).map((k) => (
              <label className="row" key={k}>
                <span>{k[0].toUpperCase() + k.slice(1)}</span>
                <input type="range" min={0} max={1} step={0.05} value={settings.audio[k]} onChange={(e) => setAudio(k, Number(e.target.value))} />
                <output>{Math.round(settings.audio[k] * 100)}%</output>
              </label>
            ))}
            <p className="note">Audio playback arrives in a later stage. Your levels are saved now.</p>
          </section>
        )}

        {tab === 'controls' && (
          <section>
            <h3>Keyboard</h3>
            <div className="bindings">
              {(Object.keys(ACTION_LABELS) as KeyAction[]).map((a) => (
                <div className="binding" key={a}>
                  <span>{ACTION_LABELS[a]}</span>
                  <div className="keys">
                    {[0, 1].map((slot) => {
                      const code = settings.bindings[a][slot];
                      const on = listening?.action === a && listening.slot === slot;
                      return (
                        <button key={slot} className={`keycap${on ? ' listening' : ''}${code ? '' : ' empty'}`} onClick={() => setListening(on ? null : { action: a, slot })}>
                          {on ? 'Press key…' : code ? prettyKey(code) : '—'}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <p className="note">Click a key, then press the new one. Esc cancels. Reserved: P pause, C camera, Esc menu.</p>
            <button className="chip" onClick={() => onChange({ ...settings, bindings: factoryBindings() })}>
              Reset to defaults
            </button>
            <h3>Touch</h3>
            <p className="note">Two on-screen joysticks: left for hoist, right for trolley and gantry. Multi-touch is supported so both can be used at once. Gamepads work automatically when connected.</p>
          </section>
        )}
      </div>
    </div>
  );
}
