import { useEffect, useRef, useState } from 'react';
import { debugBridge, liveDebug, setDebug, TIME_SCALES } from '../../engine/debug/debugSettings';
import { CRANE_MODELS, getModel, UPGRADES } from '../../gameplay/career/CraneCatalogue';
import type { CareerSystem } from '../../gameplay/career/CareerSystem';
import { WEATHER_CONDITIONS, type WeatherCondition } from '../../gameplay/environment/EnvironmentConfig';
import { Choice, Section, Slider, Toggle } from '../menu/SettingsScreen';
import { useMenuNav } from '../menu/useMenuNav';
import { credits } from '../career/WorkshopScreen';

type Tab = 'debug' | 'cheats';

export interface DebugMenuProps {
  /** The career cheats act on; null before one exists (menus, practice). */
  career: CareerSystem | null;
  /** Called after a cheat changes the career, so it is saved. */
  onCareerChange: (career: CareerSystem) => void;
  /** Create a career so cheats can be used before the first shift. */
  ensureCareer: () => CareerSystem;
  onBack: () => void;
}

const MONEY = [1_000, 10_000, 100_000, 1_000_000];
const hhmm = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

/**
 * Developer menu (backtick, or Pause > Debug & cheats): debug options that
 * change what is shown and how fast time runs, scene overrides (time of day,
 * weather, wind) and career cheats (credits, every crane, fully upgraded).
 * Cheats flag the career as cheated; they are for testing the game.
 */
export function DebugMenu({ career, onCareerChange, ensureCareer, onBack }: DebugMenuProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [tab, setTab] = useState<Tab>('debug');
  const [debug, setLocal] = useState(liveDebug.value);
  const [, bump] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  useEffect(() => liveDebug.subscribe(setLocal), []);

  const scene = debugBridge.active;
  const env = scene?.sim.environment.state;
  const [hour, setHour] = useState(() => env?.timeOfDay ?? 12);
  const [weather, setWeather] = useState<WeatherCondition>('CLEAR');
  const [wind, setWind] = useState(0);

  const cheat = (fn: (c: CareerSystem) => void, text: string) => {
    const c = career ?? ensureCareer();
    fn(c);
    onCareerChange(c);
    bump((n) => n + 1);
    setNote(text);
  };

  const customAmount = Number(custom.replace(/[, ]/g, ''));

  return (
    <div className="settings screen-in" role="dialog" aria-modal="true" aria-label="Debug and cheats">
      <header className="settings-head">
        <button className="back-btn" onClick={onBack} aria-label="Back">
          ‹ Back
        </button>
        <h2>Debug &amp; cheats</h2>
        <div className="tabs" role="tablist">
          {(['debug', 'cheats'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'debug' ? 'Debug' : 'Cheats'}
            </button>
          ))}
        </div>
      </header>

      <div className="settings-body" ref={body} key={tab}>
        {tab === 'debug' && (
          <section>
            <Section title="Display">
              <Toggle label="Performance overlay" hint="Frame rate, CPU time, draw calls, triangles" on={debug.showStats} onChange={(v) => setDebug({ showStats: v })} />
              <Toggle label="Expose scene to console" hint="window.__pcs, takes effect on the next scene load" on={debug.exposeRuntime} onChange={(v) => setDebug({ exposeRuntime: v })} />
            </Section>
            <Section title="Time">
              <Choice<number> label="Simulation speed" value={debug.timeScale} options={TIME_SCALES.map((s) => ({ id: s, label: `${s}×` }))} onChange={(v) => setDebug({ timeScale: v })} />
              <p className="note">Runs the same fixed physics step more or less often. Fast speeds may drop frames on slow devices.</p>
            </Section>
            <Section title="Scene">
              {scene ? (
                <>
                  <Slider label="Time of day" value={hour} min={0} max={23.75} step={0.25} format={hhmm} onChange={(v) => { setHour(v); scene.setEnvironment({ startHour: v }); }} />
                  <Choice<WeatherCondition>
                    label="Weather"
                    value={weather}
                    options={WEATHER_CONDITIONS.map((w) => ({ id: w, label: w[0] + w.slice(1).toLowerCase() }))}
                    onChange={(v) => { setWeather(v); scene.setEnvironment({ weather: v }); }}
                  />
                  <Slider label="Wind speed" value={wind} min={0} max={30} step={1} format={(v) => `${v} m/s`} onChange={(v) => { setWind(v); scene.setWind({ meanSpeed: v }); }} hint="Weather may take the wind back over" />
                </>
              ) : (
                <p className="note">Start a shift or the sandbox to change time of day, weather and wind.</p>
              )}
            </Section>
          </section>
        )}

        {tab === 'cheats' && (
          <section>
            <p className="note warn">Cheats are for testing. They flag the career as cheated, and nothing here counts toward earnings statistics.</p>
            <Section title={`Credits${career ? ` · ${credits(career.balance)}` : ' · no career yet'}`}>
              <div className="chips">
                {MONEY.map((m) => (
                  <button key={m} className="chip" onClick={() => cheat((c) => c.cheatAddMoney(m), `Added ${credits(m)}.`)}>
                    +{m.toLocaleString('en-GB')}
                  </button>
                ))}
              </div>
              <div className="row">
                <span>Set exact balance</span>
                <input type="text" inputMode="numeric" aria-label="Balance in credits" placeholder="e.g. 250000" value={custom} onChange={(e) => setCustom(e.target.value)} />
                <button className="chip" disabled={!Number.isFinite(customAmount) || custom.trim() === ''} onClick={() => cheat((c) => c.setBalance(customAmount), `Balance set to ${credits(customAmount)}.`)}>
                  Set
                </button>
              </div>
            </Section>
            <Section title="Cranes and upgrades">
              <div className="chips">
                <button className="chip" onClick={() => cheat((c) => c.cheatUnlockCranes(), `Unlocked all ${CRANE_MODELS.length} crane models.`)}>
                  Unlock every crane
                </button>
                <button className="chip" onClick={() => cheat((c) => c.cheatMaxUpgrades(), `Fitted every upgrade (${UPGRADES.length} categories) to the active crane.`)}>
                  Max upgrades on active crane
                </button>
                <button className="chip" onClick={() => cheat((c) => c.cheatClearUpgrades(), 'Removed all upgrades from the active crane.')}>
                  Strip upgrades
                </button>
              </div>
              {career && <p className="note">Active crane: {getModel(career.state.activeCraneId).craneId}. Models are still held to their own limits.</p>}
              <p className="note">Tip: use "+100,000", then buy upgrades in the Crane Workshop to test the real purchase flow.</p>
            </Section>
          </section>
        )}
        {note && (
          <p className="note" role="status">
            {note}
          </p>
        )}
      </div>
    </div>
  );
}
