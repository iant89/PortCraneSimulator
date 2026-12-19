import { useCallback, useEffect, useMemo, useState } from 'react';
import { SandboxApp } from './environments/physics-sandbox/SandboxApp';
import { BerthApp } from './environments/ship-berth/BerthApp';
import { ArcadeApp } from './environments/arcade/ArcadeApp';
import { ModelViewerApp } from './environments/model-viewer/ModelViewerApp';
import { MenuBackground } from './ui/menu/MenuBackground';
import { MainMenu } from './ui/menu/MainMenu';
import { ContinueCareerScreen } from './ui/menu/ContinueCareerScreen';
import { NewCareerScreen } from './ui/menu/NewCareerScreen';
import { HelpScreen } from './ui/menu/HelpScreen';
import { PauseMenu } from './ui/menu/PauseMenu';
import { SettingsScreen, type SettingsTab } from './ui/menu/SettingsScreen';
import { currentDifficulty, setCurrentDifficulty } from './environments/shared/conditions';
import { applySettings, loadSettings, saveSettings, type UserSettings } from './ui/menu/settingsStore';
import { WorkshopScreen, usd } from './ui/career/WorkshopScreen';
import { CareerStatsScreen } from './ui/career/CareerStatsScreen';
import { CareerSystem, careerFromSetup, newCareer, type CareerSetup } from './gameplay/career/CareerSystem';
import { SaveSystem, type ShiftRecord } from './gameplay/career/SaveSystem';
import { DebugMenu } from './ui/debug/DebugMenu';
import { DebugStats } from './ui/debug/DebugStats';
import { factoryConfig } from './gameplay/career/CraneCatalogue';

type Route = 'main' | 'continue' | 'new-career' | 'help' | 'sandbox' | 'berth' | 'arcade' | 'workshop' | 'stats' | 'models';
type Overlay = null | 'pause' | 'settings' | 'debug';

// Apply stored graphics and key bindings before any renderer or input system is created.
const initialSettings = (): UserSettings => {
  const s = loadSettings();
  applySettings(s);
  return s;
};

/** Top-level routing for careers, game environments and menu overlays. */
export function App() {
  const params = new URLSearchParams(window.location.search);
  const saves = useMemo(() => {
    const system = new SaveSystem();
    system.list(); // migrate the original single save before selecting a career
    return system;
  }, []);
  const [route, setRoute] = useState<Route>(() => {
    const start = params.get('start');
    return start === 'berth' || start === 'sandbox' || start === 'arcade' || start === 'workshop' || start === 'stats' || start === 'models' ? start : 'main';
  });
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [tab, setTab] = useState<SettingsTab>('graphics');
  const [settings, setSettings] = useState<UserSettings>(initialSettings);
  const [sceneKey, setSceneKey] = useState(0);
  const [settingsReturn, setSettingsReturn] = useState<'main' | 'pause'>('main');
  const [debugFromPause, setDebugFromPause] = useState(false);
  const [tour, setTour] = useState(false);

  const [career, setCareer] = useState<CareerSystem | null>(() => {
    const file = saves.load();
    if (file) return new CareerSystem(file.career);
    const start = params.get('start');
    // Deep links into a career shift/workshop start a career as before.
    if ((start === 'berth' && !params.has('call')) || start === 'workshop' || params.has('career')) {
      const created = new CareerSystem(newCareer());
      saves.create(created.state, null);
      return created;
    }
    return null;
  });
  const [activeSaveId, setActiveSaveId] = useState<string | null>(() => saves.currentSaveId);
  const [resume, setResume] = useState<ShiftRecord | null>(null);
  const [saveCount, setSaveCount] = useState(() => saves.list().length);
  const [, refresh] = useState(0);
  const practiceQuickStart = params.has('call') && !params.has('career');

  const refreshSaves = useCallback(() => {
    setSaveCount(saves.list().length);
    refresh((n) => n + 1);
  }, [saves]);

  const persist = useCallback(() => {
    if (!career) return;
    let id = activeSaveId;
    if (!id) {
      id = saves.create(career.state, saves.load()?.shift ?? null);
      setActiveSaveId(id);
    } else saves.save(career.state, saves.load(id)?.shift ?? null, id);
    refreshSaves();
  }, [career, activeSaveId, saves, refreshSaves]);

  const ensureCareer = (setup?: CareerSetup): CareerSystem => {
    if (career) return career;
    const created = new CareerSystem(setup ? careerFromSetup(setup) : newCareer());
    const id = saves.create(created.state, null);
    setActiveSaveId(id);
    setCareer(created);
    refreshSaves();
    return created;
  };

  const change = useCallback((s: UserSettings) => {
    setSettings(s);
    applySettings(s);
    saveSettings(s);
  }, []);

  const inGame = route === 'sandbox' || route === 'berth' || route === 'arcade';
  const menuOpen = inGame && overlay !== null;
  const closeDebug = () => setOverlay(debugFromPause ? 'pause' : null);
  const debugMenu = <DebugMenu career={career} onCareerChange={(c) => {
    setCareer(c);
    if (activeSaveId) saves.save(c.state, saves.load(activeSaveId)?.shift ?? null, activeSaveId);
    else {
      const id = saves.create(c.state, null);
      if (id) setActiveSaveId(id);
    }
    refreshSaves();
  }} ensureCareer={() => ensureCareer()} onBack={closeDebug} />;

  useEffect(() => {
    if (!inGame) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.defaultPrevented) return;
      setOverlay((o) => (o === null ? 'pause' : o === 'settings' ? 'pause' : o === 'debug' && debugFromPause ? 'pause' : null));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inGame, debugFromPause]);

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
    setTour(false);
    refreshSaves();
  };

  const openSave = (id: string, destination: 'berth' | 'workshop' | 'stats' = 'berth') => {
    const file = saves.load(id);
    if (!file) return;
    saves.activate(id);
    setActiveSaveId(id);
    setCareer(new CareerSystem(file.career));
    setResume(file.shift);
    setOverlay(null);
    setRoute(destination);
  };

  const openSettings = (t: SettingsTab, from: 'main' | 'pause') => {
    setTab(t);
    setSettingsReturn(from);
    setOverlay('settings');
  };
  const closeSettings = () => setOverlay(settingsReturn === 'pause' ? 'pause' : null);
  const [, bumpDifficulty] = useState(0);
  const settingsScreen = (
    <SettingsScreen
      tab={tab}
      onTab={setTab}
      settings={settings}
      onChange={change}
      onBack={closeSettings}
      inGame={inGame}
      craneId={career?.state.activeCraneId}
      difficulty={currentDifficulty(career)}
      hasCareer={!!career}
      onDifficulty={(d) => {
        setCurrentDifficulty(career, d);
        persist();
        bumpDifficulty((n) => n + 1);
      }}
    />
  );

  const active = career ? factoryConfig(career.state.activeCraneId) : null;
  const careerLine = career && active ? `${usd(career.balance)} · Gen ${active.generation} ${active.name}` : null;
  const berthCareer = practiceQuickStart ? null : career;

  const createCareer = (setup: CareerSetup) => {
    const created = new CareerSystem(careerFromSetup(setup));
    const id = saves.create(created.state, null);
    setActiveSaveId(id);
    setCareer(created);
    setResume(null);
    setOverlay(null);
    setTour(setup.guidedTour);
    setRoute(setup.guidedTour ? 'help' : 'berth');
    refreshSaves();
  };

  return (
    <>
      {route === 'sandbox' && <SandboxApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} />}
      {route === 'arcade' && <ArcadeApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} onExit={goMain} />}
      {route === 'models' && <ModelViewerApp onExit={goMain} />}
      {route === 'berth' && <BerthApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} onExit={goMain} career={berthCareer} saves={saves} resume={resume} />}

      {!inGame && route !== 'models' && (
        <div className="menu-root">
          <MenuBackground />
          {overlay === 'debug' ? debugMenu : overlay === 'settings' ? settingsScreen : route === 'continue' ? (
            <ContinueCareerScreen
              saves={saves}
              onBack={goMain}
              onOpen={(id) => openSave(id, 'berth')}
              onWorkshop={(id) => openSave(id, 'workshop')}
              onStats={(id) => openSave(id, 'stats')}
              onChanged={() => {
                const file = saves.load();
                if (file) {
                  setActiveSaveId(saves.currentSaveId);
                  setCareer(new CareerSystem(file.career));
                } else {
                  setCareer(null);
                  setActiveSaveId(null);
                }
                refreshSaves();
              }}
              onAllDeleted={() => { setCareer(null); setActiveSaveId(null); goMain(); }}
            />
          ) : route === 'new-career' ? <NewCareerScreen onBack={goMain} onCreate={createCareer} /> : route === 'help' ? (
            <HelpScreen tour={tour} onBack={goMain} onStartTour={() => { setTour(false); setRoute('berth'); }} />
          ) : route === 'workshop' && career ? (
            <WorkshopScreen career={career} onChange={persist} onBack={goMain} />
          ) : route === 'stats' ? (
            <CareerStatsScreen
              career={career}
              saves={saves}
              onNewCareer={() => setRoute('new-career')}
              onImported={() => {
                const file = saves.load();
                setCareer(file ? new CareerSystem(file.career) : null);
                setActiveSaveId(saves.currentSaveId);
              }}
              onBack={goMain}
            />
          ) : (
            <MainMenu
              hasSaves={saveCount > 0}
              careerLine={careerLine}
              onContinue={() => setRoute('continue')}
              onNewCareer={() => setRoute('new-career')}
              onSettings={() => openSettings('graphics', 'main')}
              onHelp={() => { setTour(false); setRoute('help'); }}
              onArcade={() => { setOverlay(null); setRoute('arcade'); }}
              onSandbox={() => { setOverlay(null); setRoute('sandbox'); }}
            />
          )}
        </div>
      )}

      {inGame && overlay === 'pause' && (
        <PauseMenu
          onResume={() => setOverlay(null)}
          onRestart={() => {
            if (resume) setResume(saves.load(activeSaveId ?? undefined)?.shift ?? null);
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
