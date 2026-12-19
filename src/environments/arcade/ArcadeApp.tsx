import { useCallback, useEffect, useRef, useState } from 'react';
import { ArcadeRuntime, type ArcadePopup, type ArcadeSnapshot } from './ArcadeRuntime';
import type { RendererPreference } from '../../engine/rendering/createRenderer';
import { getCraneGeneration } from '../../gameplay/crane/cranePresets';
import { VirtualJoystick } from '../../ui/components/VirtualJoystick';
import { loadArcadeRecord, saveArcadeRecord, type ArcadeRecord } from '../../gameplay/arcade/arcadeRecords';
import { MenuIcon } from '../../ui/components/Icons';

const rendererPreference = (): RendererPreference => {
  const p = new URLSearchParams(window.location.search).get('renderer');
  return p === 'webgl' || p === 'webgpu' ? p : 'auto';
};

const coarsePointer = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

export interface ArcadeAppProps {
  menuOpen?: boolean;
  onOpenMenu?: () => void;
  onExit?: () => void;
}

/** Arcade Rush: one round per mount; "Play again" remounts the round. */
export function ArcadeApp(props: ArcadeAppProps) {
  const [round, setRound] = useState(0);
  return <ArcadeRound key={round} {...props} onAgain={() => setRound((r) => r + 1)} />;
}

function ArcadeRound({ menuOpen, onOpenMenu, onExit, onAgain }: ArcadeAppProps & { onAgain: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [runtime, setRuntime] = useState<ArcadeRuntime | null>(null);
  const [snap, setSnap] = useState<ArcadeSnapshot | null>(null);
  const [popups, setPopups] = useState<ArcadePopup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [record, setRecord] = useState<ArcadeRecord>(() => loadArcadeRecord());
  const [result, setResult] = useState<{ newBest: boolean } | null>(null);
  const [touch] = useState(coarsePointer);
  const [flash, setFlash] = useState<{ id: number; kind: string } | null>(null);

  useEffect(() => {
    // A fast, modern crane look; the arcade drives ignore its real limits.
    const rt = new ArcadeRuntime(getCraneGeneration(5));
    setRuntime(rt);
    const offSnap = rt.subscribe(setSnap);
    const offPop = rt.onPopup((p) => {
      setPopups((list) => [...list.slice(-5), p]);
      window.setTimeout(() => setPopups((list) => list.filter((x) => x.id !== p.id)), p.kind === 'row' ? 2200 : 1300);
      if (p.kind === 'drop' || p.kind === 'hot' || p.kind === 'level' || p.kind === 'row') setFlash({ id: p.id, kind: p.kind });
    });
    rt.mount(canvas.current!, rendererPreference()).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    (window as unknown as { __arcade?: ArcadeRuntime }).__arcade = rt;
    return () => {
      offSnap();
      offPop();
      rt.dispose();
    };
  }, []);

  useEffect(() => {
    if (runtime) runtime.paused = !!menuOpen;
  }, [runtime, menuOpen]);

  // Bank the result once, when the clock runs out.
  const over = !!snap?.over;
  useEffect(() => {
    if (!over || !snap || result) return;
    const prev = loadArcadeRecord();
    const newBest = snap.score > prev.bestScore;
    const next = saveArcadeRecord({ score: snap.score, deliveries: snap.deliveries, multiplier: snap.bestMultiplier });
    setRecord(next);
    setResult({ newBest: newBest && snap.score > 0 });
  }, [over, snap, result]);

  // Enter / Space / gamepad A on the results screen: go again.
  useEffect(() => {
    if (!result) return;
    const armed = performance.now() + 900;
    const onKey = (e: KeyboardEvent) => {
      if (performance.now() < armed) return;
      if (e.code === 'Enter' || e.code === 'Space') onAgain();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [result, onAgain]);

  // VirtualJoystick already reports up as +y: push up = raise / toward the ship.
  const hoist = useCallback((_x: number, y: number) => runtime && (runtime.joysticks.hoist = y), [runtime]);
  const trolley = useCallback(
    (x: number, y: number) => {
      if (!runtime) return;
      runtime.joysticks.trolleyX = x;
      runtime.joysticks.trolleyY = y;
    },
    [runtime],
  );

  const s = snap;
  const time = s ? Math.ceil(s.timeLeft) : 60;
  const hint = !s
    ? ''
    : !s.running
      ? touch
        ? 'Drag the left stick down to grab the box'
        : 'Lower the spreader onto the box: F, Shift or Q (W A S D to move)'
      : s.carrying
        ? s.lined
          ? 'Lower to drop!'
          : 'Swing it over a truck'
        : s.lined
          ? 'Lower to grab!'
          : s.hotCount
            ? 'Clear the lit row, gold boxes pay double'
            : 'Clear the lit row';

  return (
    <div className={`arcade-root${touch ? ' touch' : ''}`}>
      <canvas ref={canvas} className="viewport" />
      {error && <div className="arcade-error">Renderer failed: {error}</div>}

      <header className="arcade-hud" aria-live="off">
        <div className="arcade-score">
          <span className="arcade-label">Score</span>
          <b>{(s?.score ?? 0).toLocaleString()}</b>
          <span className="arcade-best">Best {record.bestScore.toLocaleString()}</span>
        </div>
        <div className={`arcade-time ${time <= 10 && s?.running ? 'hurry' : ''}`}>
          <span className="arcade-label">Time</span>
          <b>{time}</b>
          {s && (
            <span className="arcade-row">
              Row {s.row} · {s.rowLeft} left
            </span>
          )}
        </div>
        <div className={`arcade-multi lvl${Math.min(s?.level ?? 0, 7)}`}>
          <span className="arcade-label">Multiplier</span>
          <b key={s?.multiplier} className="pop">x{s?.multiplier ?? 1}</b>
          {(s?.level ?? 0) >= 4 && <span className="arcade-fire">{(s?.level ?? 0) >= 6 ? 'UNSTOPPABLE' : 'ON FIRE'}</span>}
          <div className="arcade-heat" aria-hidden="true">
            <div style={{ width: `${Math.round((s?.heat ?? 1) * 100)}%` }} className={(s?.heat ?? 1) < 0.3 ? 'low' : ''} />
          </div>
          <div className="arcade-pips" aria-hidden="true">
            {Array.from({ length: (s?.maxLevel ?? 7) + 1 }, (_, i) => (
              <i key={i} className={i <= (s?.level ?? 0) ? 'on' : ''} />
            ))}
          </div>
        </div>
      </header>

      <div className="arcade-buttons">
        <button onClick={() => runtime?.toggleCamera()} title="Camera (C)">
          {s?.camera === 'cab' ? 'Chase cam' : 'Cab view'}
        </button>
        <button className="pause-control" onClick={onOpenMenu} title="Pause (Esc)">
          Pause
        </button>
        <button className="menu-control" onClick={onOpenMenu} title="Menu (Esc)" aria-label="Open menu">
          <MenuIcon /> <span>Menu</span>
        </button>
      </div>

      {s && !s.over && <div className={`arcade-hint ${s.lined ? 'go' : ''} ${!s.running ? 'start' : ''}`}>{hint}</div>}

      {flash && <div key={flash.id} className={`arcade-flash ${flash.kind}`} aria-hidden="true" />}
      <div className="arcade-popups" aria-live="polite">
        {popups.map((p) => (
          <div key={p.id} className={`arcade-popup ${p.kind}`} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}>
            <b>{p.text}</b>
            {p.sub && <span>{p.sub}</span>}
          </div>
        ))}
      </div>

      {touch && !s?.over && (
        <div className="arcade-sticks">
          <VirtualJoystick label="Hoist" axes="vertical" size={140} onChange={hoist} hints={{ up: 'UP', down: 'DOWN' }} />
          <VirtualJoystick label="Move" axes="both" size={150} onChange={trolley} hints={{ up: 'SHIP', down: 'QUAY' }} />
        </div>
      )}

      {s?.over && result && (
        <div className="arcade-over" role="dialog" aria-label="Round over">
          <div className="arcade-card screen-in">
            <p className="menu-eyebrow">Time&apos;s up</p>
            {result.newBest && <p className="arcade-newbest">New best!</p>}
            <h2>{s.score.toLocaleString()}</h2>
            <dl>
              <div>
                <dt>Boxes</dt>
                <dd>{s.deliveries}</dd>
              </div>
              <div>
                <dt>Top multiplier</dt>
                <dd>x{s.bestMultiplier}</dd>
              </div>
              <div>
                <dt>Perfect drops</dt>
                <dd>{s.perfects}</dd>
              </div>
              <div>
                <dt>Rows cleared</dt>
                <dd>{s.rowsCleared}</dd>
              </div>
              <div>
                <dt>Fastest box</dt>
                <dd>{Number.isFinite(s.fastestCycle) ? `${s.fastestCycle.toFixed(1)} s` : '-'}</dd>
              </div>
            </dl>
            <p className="arcade-record">
              Best {record.bestScore.toLocaleString()} · most boxes {record.bestDeliveries} · rounds {record.rounds}
            </p>
            <div className="setup-actions">
              <button className="menu-item" onClick={onExit}>
                <span className="menu-item-label">Main menu</span>
              </button>
              <button className="menu-item primary" onClick={onAgain} autoFocus>
                <span className="menu-item-label">Play again</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
