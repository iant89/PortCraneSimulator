import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PRESET_VALUES, detectAutoPreset, effectiveGraphics, type FrameCap, type GraphicsSettings, type PresetValues, type QualityPreset, type ShadowQuality } from '../../engine/rendering/graphicsQuality';
import { KEY_ACTION_LABELS, type KeyAction } from '../../gameplay/input/InputSystem';
import { TEXT_SCALE_MAX, TEXT_SCALE_MIN, type AccessibilitySettings } from '../../engine/accessibility/accessibility';
import type { ControlSettings } from '../../gameplay/input/controlSettings';
import { factoryBindings, type AudioSettings, type UserSettings } from './settingsStore';
import { useMenuNav } from './useMenuNav';

export type SettingsTab = 'graphics' | 'audio' | 'controls' | 'accessibility';
const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'graphics', label: 'Graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'controls', label: 'Controls' },
  { id: 'accessibility', label: 'Accessibility' },
];

const PRESETS: { id: QualityPreset; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'ultra', label: 'Ultra' },
];

const ACTION_LABELS: Record<KeyAction, string> = KEY_ACTION_LABELS;

const prettyKey = (code: string): string => {
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  return arrows[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '');
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function Toggle({ label, on, onChange, hint }: { label: string; on: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <div className="row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <button role="switch" aria-checked={on} aria-label={label} className={`toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
        {on ? 'On' : 'Off'}
      </button>
    </div>
  );
}

export function Slider({ label, value, min, max, step, onChange, format = pct, hint }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string; hint?: string }) {
  return (
    <label className="row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{format(value)}</output>
    </label>
  );
}

export function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ id: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="row">
      <span>{label}</span>
      <div className="chips compact" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={String(o.id)} role="radio" aria-checked={value === o.id} className={`chip${value === o.id ? ' on' : ''}`} onClick={() => onChange(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h3>{title}</h3>
      {children}
    </>
  );
}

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
  // Changing a preset-controlled knob turns the preset into Custom, starting from what it showed.
  const manual = (patch: Partial<PresetValues>) =>
    setGraphics({ renderScale: eff.renderScale, shadows: eff.shadows, shadowQuality: eff.shadowQuality, antialias: eff.antialias, reflections: eff.reflections, bloom: eff.bloom, ...patch, preset: 'custom' });
  const setAudio = (patch: Partial<AudioSettings>) => onChange({ ...settings, audio: { ...settings.audio, ...patch } });
  const setControls = (patch: Partial<ControlSettings>) => onChange({ ...settings, controls: { ...settings.controls, ...patch } });
  const setA11y = (patch: Partial<AccessibilitySettings>) => onChange({ ...settings, accessibility: { ...settings.accessibility, ...patch } });
  const a = settings.accessibility;
  const c = settings.controls;

  return (
    <div className="settings screen-in">
      <header className="settings-head">
        <button className="back-btn" onClick={onBack} aria-label="Back">
          ‹ Back
        </button>
        <h2>Settings</h2>
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => onTab(t.id)}>
              {t.label}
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

            <Section title="Image">
              <Slider label="Render resolution" value={eff.renderScale} min={0.5} max={1} step={0.05} onChange={(v) => manual({ renderScale: v })} />
              <Toggle label="Adaptive resolution" hint="Lowers resolution briefly to hold the frame rate" on={g.adaptiveResolution} onChange={(v) => setGraphics({ adaptiveResolution: v })} />
              <Choice<FrameCap>
                label="Frame rate limit"
                value={g.frameCap}
                options={[
                  { id: 0, label: 'Display' },
                  { id: 60, label: '60' },
                  { id: 30, label: '30 (battery)' },
                ]}
                onChange={(v) => setGraphics({ frameCap: v })}
              />
              <Toggle label="Anti-aliasing" on={eff.antialias} onChange={(v) => manual({ antialias: v })} />
            </Section>

            <Section title="Lighting">
              <Toggle label="Shadows" on={eff.shadows} onChange={(v) => manual({ shadows: v })} />
              <Choice<ShadowQuality>
                label="Shadow detail"
                value={eff.shadowQuality}
                options={[
                  { id: 'low', label: 'Low' },
                  { id: 'medium', label: 'Medium' },
                  { id: 'high', label: 'High' },
                ]}
                onChange={(v) => manual({ shadowQuality: v })}
              />
              <Toggle label="Sky reflections" hint="Wet decks, glass and paint reflect the sky" on={eff.reflections} onChange={(v) => manual({ reflections: v })} />
              <Toggle label="Bloom" hint="Glow round floodlights and lamps" on={eff.bloom} onChange={(v) => manual({ bloom: v })} />
            </Section>

            <Section title="Display">
              <Toggle label="Show frame rate" on={g.showFps} onChange={(v) => setGraphics({ showFps: v })} />
            </Section>
            {inGame && <p className="note warn">Most changes apply at once. Anti-aliasing and shadows on/off apply when the scene restarts (Restart in the pause menu).</p>}
          </section>
        )}

        {tab === 'audio' && (
          <section>
            <h3>Mixer</h3>
            <Slider label="Master" value={settings.audio.master} min={0} max={1} step={0.05} onChange={(v) => setAudio({ master: v })} />
            <Slider label="Machinery" hint="Drives, brakes, twistlocks, impacts, ropes" value={settings.audio.machinery} min={0} max={1} step={0.05} onChange={(v) => setAudio({ machinery: v })} />
            <Slider label="Alerts" hint="Horn, warning tones, gantry alarm" value={settings.audio.alerts} min={0} max={1} step={0.05} onChange={(v) => setAudio({ alerts: v })} />
            <Slider label="Ambience" hint="Wind, rain, water, trucks, harbour" value={settings.audio.ambience} min={0} max={1} step={0.05} onChange={(v) => setAudio({ ambience: v })} />
            <Toggle label="Mute in background" on={settings.audio.muteInBackground} onChange={(v) => setAudio({ muteInBackground: v })} />
            <p className="note">Every sound is generated live from the crane's drives and the weather. Captions for sounds are in Accessibility.</p>
          </section>
        )}

        {tab === 'controls' && (
          <section>
            <h3>Keyboard</h3>
            <div className="bindings">
              {(Object.keys(ACTION_LABELS) as KeyAction[]).map((act) => (
                <div className="binding" key={act}>
                  <span>{ACTION_LABELS[act]}</span>
                  <div className="keys">
                    {[0, 1].map((slot) => {
                      const code = settings.bindings[act][slot];
                      const on = listening?.action === act && listening.slot === slot;
                      return (
                        <button
                          key={slot}
                          className={`keycap${on ? ' listening' : ''}${code ? '' : ' empty'}`}
                          aria-label={`${ACTION_LABELS[act]} key ${slot + 1}: ${code ? prettyKey(code) : 'none'}`}
                          onClick={() => setListening(on ? null : { action: act, slot })}
                        >
                          {on ? 'Press key…' : code ? prettyKey(code) : '—'}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <p className="note">Click a key, then press the new one. Esc cancels. Reserved: P pause, C camera, M manifest, K crew, Esc menu.</p>
            <button className="chip" onClick={() => onChange({ ...settings, bindings: factoryBindings() })}>
              Reset to defaults
            </button>

            <h3>Touch</h3>
            <Slider label="Joystick size" value={c.stickSize} min={0.8} max={1.4} step={0.05} onChange={(v) => setControls({ stickSize: v })} />
            <Slider label="Dead zone" hint="Larger ignores small, unintended movements" value={c.touchDeadZone} min={0.02} max={0.25} step={0.01} onChange={(v) => setControls({ touchDeadZone: v })} />
            <Toggle label="Left-handed layout" hint="Trolley stick on the left, hoist on the right" on={c.swapSticks} onChange={(v) => setControls({ swapSticks: v })} />
            <Toggle label="Joystick direction labels" on={c.touchHints} onChange={(v) => setControls({ touchHints: v })} />
            <Toggle label="Vibration" hint="On lock, landing and impacts, where supported" on={c.haptics} onChange={(v) => setControls({ haptics: v })} />

            <h3>Camera</h3>
            <Toggle label="Camera cut scenes" hint="Cut to a truck as it pulls out; controls are locked while it plays" on={c.cutscenes} onChange={(v) => setControls({ cutscenes: v })} />

            <h3>Cab view</h3>
            <Slider label="Look sensitivity" value={c.lookSensitivity} min={0.4} max={2} step={0.1} onChange={(v) => setControls({ lookSensitivity: v })} format={(v) => `${v.toFixed(1)}×`} />
            <Toggle label="Invert vertical look" on={c.invertLook} onChange={(v) => setControls({ invertLook: v })} />
            <p className="note">Gamepads work automatically when connected: left stick hoist, right stick trolley and gantry, A lock, B unlock, Start emergency stop.</p>
          </section>
        )}

        {tab === 'accessibility' && (
          <section>
            <h3>Vision</h3>
            <Slider label="Text size" value={a.textScale} min={TEXT_SCALE_MIN} max={TEXT_SCALE_MAX} step={0.05} onChange={(v) => setA11y({ textScale: v })} />
            <Toggle label="High contrast" hint="Solid panels, brighter text and outlines" on={a.highContrast} onChange={(v) => setA11y({ highContrast: v })} />
            <Toggle label="Colour-blind safe lamps" hint="Blue locked, yellow landed, orange unlocked, with shapes and labels" on={a.colorBlindSafe} onChange={(v) => setA11y({ colorBlindSafe: v })} />
            <div className={`lamp-preview${a.colorBlindSafe ? ' safe' : ''}`} aria-hidden="true">
              <span className="lamp on green" data-shape="●">LOCKED</span>
              <span className="lamp on amber" data-shape="▲">LANDED</span>
              <span className="lamp on red" data-shape="■">UNLOCKED</span>
            </div>

            <h3>Motion</h3>
            <Toggle label="Reduce motion and flashing" hint="No cab sway, dimmed lightning flashes, no screen transitions" on={a.reducedMotion} onChange={(v) => setA11y({ reducedMotion: v })} />

            <h3>Hearing</h3>
            <Toggle label="Sound captions" hint="Shows twistlocks, horn, alarms, impacts and thunder as text" on={a.captions} onChange={(v) => setA11y({ captions: v })} />

            <h3>Screen reader</h3>
            <Toggle label="Announce radio and alarms" on={a.announceRadio} onChange={(v) => setA11y({ announceRadio: v })} />
            <p className="note">Defaults follow your system's reduced-motion and contrast preferences.</p>
          </section>
        )}
      </div>
    </div>
  );
}
