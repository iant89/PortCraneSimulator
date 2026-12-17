import { useCallback, useEffect, useState } from 'react';
import { SandboxApp } from './environments/physics-sandbox/SandboxApp';
import { BerthApp } from './environments/ship-berth/BerthApp';
import { MenuBackground } from './ui/menu/MenuBackground';
import { MainMenu } from './ui/menu/MainMenu';
import { PauseMenu } from './ui/menu/PauseMenu';
import { SettingsScreen, type SettingsTab } from './ui/menu/SettingsScreen';
import { applySettings, loadSettings, saveSettings, type UserSettings } from './ui/menu/settingsStore';

type Route = 'main' | 'sandbox' | 'berth';
type Overlay = null | 'pause' | 'settings';

// Apply stored graphics and key bindings before any renderer or input system is created.
const initialSettings = (): UserSettings => {
  const s = loadSettings();
  applySettings(s);
  return s;
};

/**
 * Top-level routing: main menu, game environments and the pause/settings
 * overlays. The physics sandbox stays a permanent development environment
 * (spec §32.3), reachable from the main menu.
 */
export function App() {
  // `?start=berth` / `?start=sandbox` skips the main menu (development and browser tests).
  const [route, setRoute] = useState<Route>(() => {
    const start = new URLSearchParams(window.location.search).get('start');
    return start === 'berth' || start === 'sandbox' ? start : 'main';
  });
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [tab, setTab] = useState<SettingsTab>('graphics');
  const [settings, setSettings] = useState<UserSettings>(initialSettings);
  const [sceneKey, setSceneKey] = useState(0);
  const [settingsReturn, setSettingsReturn] = useState<'main' | 'pause'>('main');

  const change = useCallback((s: UserSettings) => {
    setSettings(s);
    applySettings(s);
    saveSettings(s);
  }, []);

  const inGame = route !== 'main';
  const menuOpen = inGame && overlay !== null;

  useEffect(() => {
    if (!inGame) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.defaultPrevented) return;
      setOverlay((o) => (o === null ? 'pause' : o === 'settings' ? 'pause' : null));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inGame]);

  const openSettings = (t: SettingsTab, from: 'main' | 'pause') => {
    setTab(t);
    setSettingsReturn(from);
    setOverlay('settings');
  };
  const closeSettings = () => setOverlay(settingsReturn === 'pause' ? 'pause' : null);

  const settingsScreen = (
    <SettingsScreen tab={tab} onTab={setTab} settings={settings} onChange={change} onBack={closeSettings} inGame={inGame} />
  );

  return (
    <>
      {route === 'sandbox' && <SandboxApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} />}
      {route === 'berth' && <BerthApp key={sceneKey} menuOpen={menuOpen} onOpenMenu={() => setOverlay('pause')} onExit={() => { setOverlay(null); setRoute('main'); }} />}

      {!inGame && (
        <div className="menu-root">
          <MenuBackground />
          {overlay === 'settings' ? (
            settingsScreen
          ) : (
            <MainMenu onStartShift={() => { setOverlay(null); setRoute('berth'); }} onSandbox={() => { setOverlay(null); setRoute('sandbox'); }} onSettings={() => openSettings('graphics', 'main')} onControls={() => openSettings('controls', 'main')} />
          )}
        </div>
      )}

      {inGame && overlay === 'pause' && (
        <PauseMenu
          onResume={() => setOverlay(null)}
          onRestart={() => { setSceneKey((k) => k + 1); setOverlay(null); }}
          onSettings={() => openSettings('graphics', 'pause')}
          onControls={() => openSettings('controls', 'pause')}
          onMainMenu={() => { setOverlay(null); setRoute('main'); }}
        />
      )}
      {inGame && overlay === 'settings' && <div className="menu-root overlay">{settingsScreen}</div>}
    </>
  );
}
