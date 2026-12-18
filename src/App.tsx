import { useCallback, useEffect, useMemo, useState } from 'react';
import { SandboxApp } from './environments/physics-sandbox/SandboxApp';
import { BerthApp } from './environments/ship-berth/BerthApp';
import { ArcadeApp } from './environments/arcade/ArcadeApp';
import { MenuBackground } from './ui/menu/MenuBackground';
import { MainMenu } from './ui/menu/MainMenu';
import { PauseMenu } from './ui/menu/PauseMenu';
import { SettingsScreen, type SettingsTab } from './ui/menu/SettingsScreen';
import { applySettings, loadSettings, saveSettings, type UserSettings } from './ui/menu/settingsStore';
import { WorkshopScreen, credits } from './ui/career/WorkshopScreen';
import { CareerStatsScreen } from './ui/career/CareerStatsScreen';
import { CareerSystem, newCareer } from './gameplay/career/CareerSystem';
import { isResumable, SaveSystem, type ShiftRecord } from './gameplay/career/SaveSystem';
import { DebugMenu } from './ui/debug/DebugMenu';
import { DebugStats } from './ui/debug/DebugStats';
import { factoryConfig } from './gameplay/career/CraneCatalogue';

type Route = 'main' | 'sandbox' | 'berth' | 'arcade' | 'workshop' | 'stats';
type Overlay = null | 'pause' | 'settings' | 'debug';

// Apply stored graphics and key bindings before any renderer or input system is created.
const initialSettings = (): UserSettings => {
  const s = loadSettings();
  applySettings(s);
  return s;
};

/**
 * Top-level routing: main menu, career screens, game environments and the
 * pause/settings overlays. The physics sandbox stays a permanent
 * development environment (spec §32.3), reachable from the main menu.
 */
export function App() {
  const params = new URLSearchParams(window.location.search);
  // `?start=berth` / `?start=sandbox` skips the main menu (development and browser tests).
  const [route, setRoute] = useState<Route>(() => {
    const start = params.get('start');
    return start === 'berth' || start === 'sandbox' || start === 'arcade' || start === 'workshop' || start === 'stats' ? start : 'main';
  });
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [tab, setTab] = useState<SettingsTab>('graphics');
  const [settings, setSettings] = useState<UserSettings>(initialSettings);
  const [sceneKey, setSceneKey] = useState(0);
  const [settingsReturn, setSettingsReturn] = useState<'main' | 'pause'>('main');
  // Where the debug menu returns to: the pause menu when opened from it, else straight back.
  const [debugFromPause, setDebugFromPause] = useState(false);

  // Career and saves (spec §23.1, §25): loaded once, saved after every change.
  const saves = useMemo(() => new SaveSystem(), []);
  const [career, setCareer] = useState<CareerSystem | null>(() => {
    const f = saves.load();
    if (f) return new CareerSystem(f.career);
    // Deep links into career screens start a career.
    const start = params.get('start');
    if ((start === 'berth' && !params.has('call')) || start === 'workshop' || params.has('career')) {
      const c = new CareerSystem(newCareer());
      saves.save(c.state, null);
      return c;
    }
    return null;
  });
  const [lastShift, setLastShift] = useState<ShiftRecord | null>(() => saves.load()?.shift ?? null);
  const [resume, setResume] = useState<ShiftRecord | null>(null);
  const [, refresh] = useState(0);
  // URL quick starts (`?call=`) are practice unless `&career` asks for the saved career.
  const practiceQuickStart = params.has('call') && !params.has('career');

  const persist = useCallback(() => {
    if (career) saves.save(career.state, saves.load()?.shift ?? null);
    refresh((n) => n + 1);
  }, [career, saves]);

  const ensureCareer = (): CareerSystem => {
    if (career) return career;
    const c = new CareerSystem(newCareer());
    saves.save(c.state, null);
    setCareer(c);
    return c;
  };

  const change = useCallback((s: UserSettings) => {
    setSettings(s);
    applySettings(s);
    saveSettings(s);
  }, []);

  const inGame = route === 'sandbox' || route === 'berth' || route === 'arcade';
  const menuOpen = inGame && overlay !== null;
  const closeDebug = () => setOverlay(debugFromPause ? 'pause' : null);
  const debugMenu = <DebugMenu career={career} onCareerChange={(c) => { saves.save(c.state, saves.load()?.shift ?? null); refresh((n) => n + 1); }} ensureCareer={ensureCareer} onBack={closeDebug} />;

  useEffect(() => {
    if (!inGame) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.defaultPrevented) return;
      setOverlay((o) => (o === null ? 'pause' : o === 'settings' ? 'pause' : o === 'debug' && debugFromPause ? 'pause' : null));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inGame, debugFromPause]);

  // Backtick opens or closes the debug menu from anywhere (not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Backquote' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      setDebugFromPause(false);
      setOverlay((o) => (o === 'debug' ? null : 'debug'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const goMain = () => {
    setOverlay(null);
    setRoute('main');
    setResume(null);
    // A shift saves as it goes: pick up what it left.
    setLastShift(saves.load()?.shift ?? null);
  };

  const openSettings = (t: SettingsTab, from: 'main' | 'pause') => {
    setTab(t);
    setSettingsReturn(from);
    setOverlay('settings');
  };
  const closeSettings = () => setOverlay(settingsReturn === 'pause' ? 'pause' : null);

  const settingsScreen = (
    <SettingsScreen tab={tab} onTab={setTab} settings={settings} onChange={change} onBack={closeSettings} inGame={inGame} />
  );

  const active = career ? factoryConfig(career.state.activeCraneId) : null;
  const careerLine = career && active ? `${credits(career.balance)} · Gen ${active.generation} ${active.name}` : null;
  const clock = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
  const continueHint = isResumable(lastShift)
    ? `Back to ${lastShift.vessel || 'your ship'} · ${lastShift.progress.discharged.length + lastShift.progress.loaded.length} moves done · ${clock(lastShift.startHour)}`
    : lastShift ? `Next ship after ${lastShift.vessel || 'your last call'} · ${String(Math.floor(lastShift.startHour)).padStart(2, '0')}:${String(Math.floor((lastShift.startHour % 1) * 60)).padStart(2, '0')}` : 'Back to the berth';

  const berthCareer = practiceQuickStart ? null : career;

  return (
    <>
      {route === 'sandbox' && <SandboxApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} />}
      {route === 'arcade' && <ArcadeApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} onExit={goMain} />}
      {route === 'berth' && (
        <BerthApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} onExit={goMain} career={berthCareer} saves={saves} resume={resume} />
      )}

      {!inGame && (
        <div className="menu-root">
          <MenuBackground />
          {overlay === 'debug' ? (
            debugMenu
          ) : overlay === 'settings' ? (
            settingsScreen
          ) : route === 'workshop' && career ? (
            <WorkshopScreen career={career} onChange={persist} onBack={goMain} />
          ) : route === 'stats' ? (
            <CareerStatsScreen
              career={career}
              saves={saves}
              onNewCareer={() => {
                const c = new CareerSystem(newCareer());
                saves.save(c.state, null);
                setCareer(c);
                setLastShift(null);
              }}
              onImported={() => {
                const f = saves.load();
                setCareer(f ? new CareerSystem(f.career) : null);
                setLastShift(f?.shift ?? null);
              }}
              onBack={goMain}
            />
          ) : (
            <MainMenu
              careerLine={careerLine}
              onStartShift={() => {
                ensureCareer();
                setResume(null);
                setOverlay(null);
                setRoute('berth');
              }}
              onContinue={
                career
                  ? () => {
                      setResume(lastShift);
                      setOverlay(null);
                      setRoute('berth');
                    }
                  : null
              }
              continueHint={continueHint}
              onUpgrades={() => {
                ensureCareer();
                setRoute('workshop');
              }}
              onArcade={() => { setOverlay(null); setRoute('arcade'); }}
              onStats={() => setRoute('stats')}
              onSandbox={() => { setOverlay(null); setRoute('sandbox'); }}
              onSettings={() => openSettings('graphics', 'main')}
              onControls={() => openSettings('controls', 'main')}
            />
          )}
        </div>
      )}

      {inGame && overlay === 'pause' && (
        <PauseMenu
          onResume={() => setOverlay(null)}
          onRestart={() => {
            // A resumed call restarts from its latest checkpoint, never an older one (moves already paid stay done).
            if (resume) setResume(saves.load()?.shift ?? null);
            setSceneKey((k) => k + 1);
            setOverlay(null);
          }}
          onSettings={() => openSettings('graphics', 'pause')}
          onControls={() => openSettings('controls', 'pause')}
          onDebug={() => { setDebugFromPause(true); setOverlay('debug'); }}
          onMainMenu={goMain}
        />
      )}
      {inGame && overlay === 'debug' && <div className="menu-root overlay">{debugMenu}</div>}
      <DebugStats />
      {inGame && overlay === 'settings' && <div className="menu-root overlay">{settingsScreen}</div>}
    </>
  );
}
