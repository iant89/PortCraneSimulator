import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { PRESET_VALUES, detectAutoPreset, effectiveGraphics, type FrameCap, type GraphicsSettings, type PresetValues, type QualityPreset, type ShadowQuality } from '../../engine/rendering/graphicsQuality';
import { KEY_ACTION_LABELS, type KeyAction } from '../../gameplay/input/InputSystem';
import { TEXT_SCALE_MAX, TEXT_SCALE_MIN, type AccessibilitySettings } from '../../engine/accessibility/accessibility';
import type { ControlSettings } from '../../gameplay/input/controlSettings';
import { factoryBindings, type AudioSettings, type UserSettings } from './settingsStore';
import { useMenuNav } from './useMenuNav';
import { CranePreview } from './CranePreview';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, getDifficulty, payNote, payTag, type DifficultyId } from '../../gameplay/difficulty/Difficulty';

export type SettingsTab = 'gameplay' | 'graphics' | 'audio' | 'controls' | 'accessibility';
const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'graphics', label: 'Graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'controls', label: 'Controls' },
  { id: 'accessibility', label: 'Accessibility' },
];

const PRESETS: { id: QualityPreset; label: string }[] = [
  { id: 'auto', label: 'Auto' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'ultra', label: 'Ultra' },
];
const ACTION_LABELS: Record<KeyAction, string> = KEY_ACTION_LABELS;
const pct = (v: number) => `${Math.round(v * 100)}%`;

function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <div className="row setting-row"><span className="setting-copy"><b>{title}</b>{description && <small>{description}</small>}</span><div className="setting-control">{children}</div></div>;
}

export function Toggle({ label, on, onChange, hint }: { label: string; on: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const id = useId();
  return <SettingRow title={label} description={hint}><button id={id} role="switch" aria-checked={on} aria-label={label} className={`toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)}><span aria-hidden="true">{on ? '●' : '○'}</span>{on ? 'On' : 'Off'}</button></SettingRow>;
}

export function Slider({ label, value, min, max, step, onChange, format = pct, hint }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; format?: (v: number) => string; hint?: string }) {
  const id = useId();
  return <SettingRow title={label} description={hint}><div className="slider-control"><input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))} /><output>{format(value)}</output></div></SettingRow>;
}

export function Choice<T extends string | number>({ label, value, options, onChange, hint }: { label: string; value: T; options: Array<{ id: T; label: string }>; onChange: (v: T) => void; hint?: string }) {
  const id = useId();
  return <SettingRow title={label} description={hint}><select id={id} className="setting-select" aria-label={label} value={String(value)} onChange={(e) => { const option = options.find((o) => String(o.id) === e.target.value); if (option) onChange(option.id); }}>{options.map((o) => <option key={String(o.id)} value={String(o.id)}>{o.label}</option>)}</select></SettingRow>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="setting-section"><h3>{title}</h3>{children}</section>;
}

const keyName = (code: string): string => {
  const names: Record<string, string> = { ArrowUp: 'Up arrow', ArrowDown: 'Down arrow', ArrowLeft: 'Left arrow', ArrowRight: 'Right arrow', PageUp: 'Page up', PageDown: 'Page down', ShiftLeft: 'Left shift', ShiftRight: 'Right shift', Space: 'Space' };
  return names[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '');
};

/** SVG glyphs keep arrows and page keys looking like real keyboard keys. */
function KeyGlyph({ code }: { code: string }) {
  if (code.startsWith('Arrow') || code === 'PageUp' || code === 'PageDown') {
    const up = code === 'ArrowUp' || code === 'PageUp';
    const down = code === 'ArrowDown' || code === 'PageDown';
    const left = code === 'ArrowLeft';
    const rotation = up ? 0 : down ? 180 : left ? -90 : 90;
    return <span className="key-glyph-wrap">{code.startsWith('Page') && <small>{code === 'PageUp' ? 'PgUp' : 'PgDn'}</small>}<svg className="key-glyph" viewBox="0 0 24 24" aria-hidden="true"><g transform={`rotate(${rotation} 12 12)`}><path d="M12 19V5m-5 5 5-5 5 5" /><path d="M5 21h14" /></g></svg></span>;
  }
  return <span>{code.replace(/^Key/, '').replace(/^Digit/, '')}</span>;
}

type DeviceKind = 'keyboard' | 'touch';
const detectDevice = (): DeviceKind => {
  if (typeof window === 'undefined') return 'keyboard';
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  // A touchscreen laptop has a fine pointer too; it is not a touch-only
  // phone. A physical keyboard can also switch the page from touch to
  // keyboard mode through the listener below.
  const finePointer = window.matchMedia?.('(any-pointer: fine)').matches || window.matchMedia?.('(pointer: fine)').matches;
  const touchOnly = coarse && !finePointer && (typeof navigator !== 'undefined' ? navigator.maxTouchPoints > 0 : true);
  return touchOnly ? 'touch' : 'keyboard';
};

function useDeviceKind(): DeviceKind {
  const [device, setDevice] = useState<DeviceKind>(detectDevice);
  useEffect(() => {
    const media = window.matchMedia?.('(pointer: coarse)');
    const update = () => setDevice(detectDevice());
    const physicalKeyboard = () => setDevice('keyboard');
    media?.addEventListener?.('change', update);
    window.addEventListener('keydown', physicalKeyboard);
    return () => { media?.removeEventListener?.('change', update); window.removeEventListener('keydown', physicalKeyboard); };
  }, []);
  return device;
}

export interface SettingsScreenProps {
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  settings: UserSettings;
  onChange: (s: UserSettings) => void;
  onBack: () => void;
  /** True when a running scene exists, so renderer changes need a restart. */
  inGame: boolean;
  craneId?: string;
  /** Difficulty in force (the loaded career's, or the practice default). */
  difficulty?: DifficultyId;
  onDifficulty?: (d: DifficultyId) => void;
  /** A career is loaded (pay follows the level). */
  hasCareer?: boolean;
}

export function SettingsScreen({ tab, onTab, settings, onChange, onBack, inGame, craneId, difficulty = DEFAULT_DIFFICULTY, onDifficulty, hasCareer = false }: SettingsScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const device = useDeviceKind();
  const [listening, setListening] = useState<{ action: KeyAction; slot: number } | null>(null);

  useEffect(() => {
    if (!listening || device === 'touch') return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopImmediatePropagation();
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
  }, [listening, settings, onChange, device]);

  const g = settings.graphics;
  const setGraphics = (patch: Partial<GraphicsSettings>) => onChange({ ...settings, graphics: { ...g, ...patch } });
  const pickPreset = (preset: QualityPreset) => {
    if (preset === 'auto' || preset === 'custom') return setGraphics({ preset });
    setGraphics({ preset, ...PRESET_VALUES[preset] });
  };
  const eff = effectiveGraphics(g);
  const manual = (patch: Partial<PresetValues>) => setGraphics({ renderScale: eff.renderScale, shadows: eff.shadows, shadowQuality: eff.shadowQuality, antialias: eff.antialias, reflections: eff.reflections, bloom: eff.bloom, ...patch, preset: 'custom' });
  const setAudio = (patch: Partial<AudioSettings>) => onChange({ ...settings, audio: { ...settings.audio, ...patch } });
  const setControls = (patch: Partial<ControlSettings>) => onChange({ ...settings, controls: { ...settings.controls, ...patch } });
  const setA11y = (patch: Partial<AccessibilitySettings>) => onChange({ ...settings, accessibility: { ...settings.accessibility, ...patch } });
  const a = settings.accessibility;
  const c = settings.controls;
  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const index = TABS.findIndex((t) => t.id === tab);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
    onTab(TABS[next].id);
    const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[next]?.focus();
  };

  return (
    <div className="settings screen-in">
      <header className="settings-head">
        <button className="back-btn" onClick={onBack} aria-label="Back">‹ Back</button>
        <h2>Settings</h2>
        <div className="tabs" role="tablist" aria-label="Settings categories" onKeyDown={onTabKey}>
          {TABS.map((t) => <button key={t.id} id={`tab-${t.id}`} role="tab" aria-selected={tab === t.id} tabIndex={tab === t.id ? 0 : -1} className={tab === t.id ? 'on' : ''} onClick={() => onTab(t.id)}>{t.label}</button>)}
        </div>
      </header>

      <div className="settings-body" ref={body} key={tab}>
        {tab === 'gameplay' && <Section title="Difficulty">
          <Choice<DifficultyId> label="Difficulty" hint={`${getDifficulty(difficulty).summary}${hasCareer ? ` ${payNote(difficulty)}.` : ''}`} value={difficulty} options={DIFFICULTIES.map((d) => ({ id: d.id, label: hasCareer && payTag(d.id) ? `${d.label} (${payTag(d.id)})` : d.label }))} onChange={(d) => onDifficulty?.(d)} />
          <p className="note">The wind blows the same at every level; the level sets how hard it pushes the spreader, how much help you get with swing and alignment, and the pay rate.{inGame ? ' A change applies straight away.' : ''}</p>
        </Section>}

        {tab === 'graphics' && <>
          <Section title="Quality">
            <Choice label="Quality preset" hint={g.preset === 'auto' ? `Auto picked ${detectAutoPreset()} for this device.` : 'WebGL may reduce effects without changing the simulation.'} value={g.preset} options={[...PRESETS, ...(g.preset === 'custom' ? [{ id: 'custom' as QualityPreset, label: 'Custom' }] : [])]} onChange={pickPreset} />
            <Slider label="Render resolution" hint="Lower values improve performance on mobile and older GPUs." value={eff.renderScale} min={0.5} max={1} step={0.05} onChange={(v) => manual({ renderScale: v })} />
            <Toggle label="Adaptive resolution" hint="Lowers resolution briefly to hold the frame rate." on={g.adaptiveResolution} onChange={(v) => setGraphics({ adaptiveResolution: v })} />
            <Choice<FrameCap> label="Frame rate limit" hint="Choose a steady rate or follow the display." value={g.frameCap} options={[{ id: 0, label: 'Display' }, { id: 60, label: '60 FPS' }, { id: 30, label: '30 FPS (battery)' }]} onChange={(v) => setGraphics({ frameCap: v })} />
            <Toggle label="Anti-aliasing" hint="Smooths crane edges and container corners." on={eff.antialias} onChange={(v) => manual({ antialias: v })} />
          </Section>
          <Section title="Lighting and display">
            <Toggle label="Shadows" hint="Real-time shadows from the crane and cargo." on={eff.shadows} onChange={(v) => manual({ shadows: v })} />
            <Choice<ShadowQuality> label="Shadow detail" hint="Higher detail uses more GPU memory." value={eff.shadowQuality} options={[{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }]} onChange={(v) => manual({ shadowQuality: v })} />
            <Toggle label="Sky reflections" hint="Wet decks, glass and paint reflect the sky." on={eff.reflections} onChange={(v) => manual({ reflections: v })} />
            <Toggle label="Bloom" hint="Glow around floodlights and lamps." on={eff.bloom} onChange={(v) => manual({ bloom: v })} />
            <Toggle label="Show frame rate" hint="Display FPS, CPU time and renderer statistics." on={g.showFps} onChange={(v) => setGraphics({ showFps: v })} />
          </Section>
          {inGame && <p className="note warn">Anti-aliasing and shadow on/off changes apply when the scene restarts.</p>}
        </>}

        {tab === 'audio' && <Section title="Mixer">
          <Slider label="Master" hint="Overall game volume." value={settings.audio.master} min={0} max={1} step={0.05} onChange={(v) => setAudio({ master: v })} />
          <Slider label="Machinery" hint="Drives, brakes, twistlocks, impacts and ropes." value={settings.audio.machinery} min={0} max={1} step={0.05} onChange={(v) => setAudio({ machinery: v })} />
          <Slider label="Alerts" hint="Horn, warning tones and gantry alarm." value={settings.audio.alerts} min={0} max={1} step={0.05} onChange={(v) => setAudio({ alerts: v })} />
          <Slider label="Ambience" hint="Wind, rain, water, trucks and harbour." value={settings.audio.ambience} min={0} max={1} step={0.05} onChange={(v) => setAudio({ ambience: v })} />
          <Toggle label="Mute in background" hint="Silence audio when this tab is hidden." on={settings.audio.muteInBackground} onChange={(v) => setAudio({ muteInBackground: v })} />
          <p className="note">Every sound is synthesized live. Captions for sounds are in Accessibility.</p>
        </Section>}

        {tab === 'controls' && <>
          <CranePreview craneId={craneId} />
          {device === 'keyboard' ? <Section title="Keyboard controls">
            <p className="note">Select a key, then press its replacement. Esc cancels. Arrow and page keys use keyboard-style icons.</p>
            <div className="bindings">{(Object.keys(ACTION_LABELS) as KeyAction[]).map((act) => <div className="binding setting-row" key={act}><span className="setting-copy"><b>{ACTION_LABELS[act]}</b><small>Primary and alternate key</small></span><div className="keys">{[0, 1].map((slot) => { const code = settings.bindings[act][slot]; const on = listening?.action === act && listening.slot === slot; return <button key={slot} className={`keycap${on ? ' listening' : ''}${code ? '' : ' empty'}`} aria-label={`${ACTION_LABELS[act]} key ${slot + 1}: ${code ? keyName(code) : 'none'}`} onClick={() => setListening(on ? null : { action: act, slot })}>{on ? <span>Press key…</span> : code ? <KeyGlyph code={code} /> : <span>—</span>}</button>; })}</div></div>)}</div>
            <button className="chip" onClick={() => onChange({ ...settings, bindings: factoryBindings() })}>Reset to defaults</button>
          </Section> : <Section title="Touch controls">
            <div className="touch-control-cards"><div><i className="touch-stick" /><b>Hoist</b><span>Left joystick · raise / lower</span></div><div><i className="touch-stick" /><b>Trolley / gantry</b><span>Right joystick · travel and lateral</span></div><div><b>LOCK / UNLOCK</b><span>Icon buttons beside the spreader</span></div></div>
            <p className="note">This device uses touch controls, so keyboard bindings cannot be modified. Connect a physical keyboard or press a key to enable them.</p>
          </Section>}
          <Section title="Touch and camera">
            <Slider label="Joystick size" hint="Scale the on-screen control bases." value={c.stickSize} min={0.8} max={1.4} step={0.05} onChange={(v) => setControls({ stickSize: v })} format={(v) => `${v.toFixed(2)}×`} />
            <Slider label="Dead zone" hint="Larger ignores small, unintended movements." value={c.touchDeadZone} min={0.02} max={0.25} step={0.01} onChange={(v) => setControls({ touchDeadZone: v })} />
            <Toggle label="Left-handed layout" hint="Swap the hoist and horizontal joysticks." on={c.swapSticks} onChange={(v) => setControls({ swapSticks: v })} />
            <Toggle label="Joystick direction labels" hint="Show SHIP, DOCK and direction hints." on={c.touchHints} onChange={(v) => setControls({ touchHints: v })} />
            <Toggle label="Vibration" hint="Haptic feedback on lock, landing and impacts." on={c.haptics} onChange={(v) => setControls({ haptics: v })} />
            <Toggle label="Camera cut scenes" hint="Cut to a truck as it pulls out." on={c.cutscenes} onChange={(v) => setControls({ cutscenes: v })} />
            <Slider label="Look sensitivity" hint="Cab drag-to-look sensitivity." value={c.lookSensitivity} min={0.4} max={2} step={0.1} onChange={(v) => setControls({ lookSensitivity: v })} format={(v) => `${v.toFixed(1)}×`} />
            <Toggle label="Invert vertical look" hint="Reverse drag-to-look vertically." on={c.invertLook} onChange={(v) => setControls({ invertLook: v })} />
          </Section>
          <p className="note">Gamepads work automatically: left stick hoist, right stick trolley/gantry, A lock, B unlock, Start emergency stop.</p>
        </>}

        {tab === 'accessibility' && <>
          <Section title="Vision">
            <Slider label="Text size" hint="Scale interface text throughout the game." value={a.textScale} min={TEXT_SCALE_MIN} max={TEXT_SCALE_MAX} step={0.05} onChange={(v) => setA11y({ textScale: v })} />
            <Toggle label="High contrast" hint="Solid panels, brighter text and outlines." on={a.highContrast} onChange={(v) => setA11y({ highContrast: v })} />
            <Toggle label="Colour-blind safe lamps" hint="Blue locked, yellow landed, orange unlocked, with shapes and labels." on={a.colorBlindSafe} onChange={(v) => setA11y({ colorBlindSafe: v })} />
            <div className={`lamp-preview${a.colorBlindSafe ? ' safe' : ''}`} aria-hidden="true"><span className="lamp on green" data-shape="●">LOCKED</span><span className="lamp on amber" data-shape="▲">LANDED</span><span className="lamp on red" data-shape="■">UNLOCKED</span></div>
          </Section>
          <Section title="Motion and hearing">
            <Toggle label="Reduce motion and flashing" hint="No cab sway, dimmed lightning and no screen transitions." on={a.reducedMotion} onChange={(v) => setA11y({ reducedMotion: v })} />
            <Toggle label="Sound captions" hint="Show twistlocks, horn, alarms, impacts and thunder as text." on={a.captions} onChange={(v) => setA11y({ captions: v })} />
            <Toggle label="Announce radio and alarms" hint="Read important radio messages to screen readers." on={a.announceRadio} onChange={(v) => setA11y({ announceRadio: v })} />
          </Section>
        </>}
      </div>
    </div>
  );
}
