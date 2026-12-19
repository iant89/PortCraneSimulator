import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { BerthRuntime, type BerthSnapshot } from './BerthRuntime';
import { BERTH_SCENARIOS, type BerthScenario } from './scenarios';
import type { TelemetrySnapshot } from '../shared/CraneRuntime';
import { CAMERA_LABELS, type CameraMode } from '../shared/CraneScene';
import type { RendererPreference } from '../../engine/rendering/createRenderer';
import { CRANE_PRESETS, getCranePreset } from '../../gameplay/crane/cranePresets';
import type { CareerSystem } from '../../gameplay/career/CareerSystem';
import { isResumable, type SaveSystem, type ShiftRecord } from '../../gameplay/career/SaveSystem';
import { factoryConfig } from '../../gameplay/career/CraneCatalogue';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';
import { PayTicker } from '../../ui/components/PayTicker';
import { usd } from '../../ui/career/WorkshopScreen';
import { OperatorHud } from '../../ui/components/OperatorHud';
import { OperatorControls } from '../../ui/components/OperatorControls';
import { ManifestPanel } from '../../ui/components/ManifestPanel';
import { CrewPanel, SignalBadge } from '../../ui/components/CrewPanel';
import { MenuBackground } from '../../ui/menu/MenuBackground';
import { TurnaroundPanel } from '../../ui/components/TurnaroundPanel';
import { AscConsole } from '../../ui/components/AscConsole';
import { conditionsFromUrl, currentDifficulty, DEFAULT_CONDITIONS, onDifficultyChange, setCurrentDifficulty, START_TIMES, WEATHER_MODES, type ShiftConditions } from '../shared/conditions';
import { DIFFICULTIES, getDifficulty, payNote, payTag, type DifficultyId } from '../../gameplay/difficulty/Difficulty';
import { FineTicket } from '../../ui/components/FineTicket';
import { MenuIcon } from '../../ui/components/Icons';

const rendererPreference = (): RendererPreference => {
  const p = new URLSearchParams(window.location.search).get('renderer');
  return p === 'webgl' || p === 'webgpu' ? p : 'auto';
};

export interface BerthAppProps {
  menuOpen?: boolean;
  onOpenMenu?: () => void;
  /** Leave the berth from the setup screen. */
  onExit?: () => void;
  /** The career this shift is worked for (pay banked and saved). Null: practice, no pay. */
  career?: CareerSystem | null;
  saves?: SaveSystem | null;
  /** Continue career: go straight to the next ship after the last saved shift. */
  resume?: ShiftRecord | null;
}

interface Setup {
  scenario: BerthScenario;
  craneId: string;
  conditions: ShiftConditions;
  /** Unfinished call being picked up from the save. */
  resume?: ShiftRecord | null;
}

/** The scenario a saved shift was working, by its base id. */
const scenarioById = (id: string) => BERTH_SCENARIOS.find((s) => s.id === id.replace(/-next$/, '')) ?? BERTH_SCENARIOS[0];

/** Ship berth: choose a port call and crane, then work the ship. */
export function BerthApp(props: BerthAppProps) {
  const params = new URLSearchParams(window.location.search);
  const quick = BERTH_SCENARIOS.find((s) => s.id === params.get('call'));
  const career = props.career ?? null;
  const [setup, setSetup] = useState<Setup | null>(() => {
    if (props.resume && career && isResumable(props.resume)) {
      // An unfinished call: the same ship, with the same crane if it is still owned, at the hour it was left.
      const r = props.resume;
      const base = scenarioById(r.scenarioId);
      const scenario = { ...base, id: r.seed === base.options.seed ? base.id : `${base.id}-next`, options: { ...base.options, seed: r.seed } };
      const craneId = career.state.cranes.some((c) => c.craneId === r.craneId) ? r.craneId : career.state.activeCraneId;
      return { scenario, craneId, conditions: { startHour: r.startHour, weather: r.weather as ShiftConditions['weather'], difficulty: currentDifficulty(career) }, resume: r };
    }
    if (props.resume && career) {
      // The next ship for the same service, alongside at the hour the last shift ended.
      const base = scenarioById(props.resume.scenarioId);
      const scenario = nextVessel({ ...base, options: { ...base.options, seed: props.resume.seed } });
      return { scenario, craneId: career.state.activeCraneId, conditions: { startHour: props.resume.startHour, weather: props.resume.weather as ShiftConditions['weather'], difficulty: currentDifficulty(career) } };
    }
    if (!quick) return null;
    // ?crane=sts-megamax (id prefix) or ?crane=gen4 (generation).
    const wanted = params.get('crane') ?? '__';
    const preset = CRANE_PRESETS.find((c) => c.id.startsWith(wanted) || `gen${c.generation}` === wanted) ?? CRANE_PRESETS[2];
    return { scenario: career ? { ...quick, options: { ...quick.options, portCode: career.state.portId } } : quick, craneId: career ? career.state.activeCraneId : preset.id, conditions: { ...DEFAULT_CONDITIONS, difficulty: currentDifficulty(career), ...conditionsFromUrl() } };
  });
  if (!setup) return <BerthSetup career={career} onStart={(scenario, craneId, conditions) => setSetup({ scenario: career ? { ...scenario, options: { ...scenario.options, portCode: career.state.portId } } : scenario, craneId, conditions })} onBack={props.onExit} />;
  return (
    <BerthShift
      key={`${setup.scenario.id}-${setup.scenario.options.seed}`}
      {...props}
      scenario={setup.scenario}
      craneId={setup.craneId}
      conditions={setup.conditions}
      // The next ship comes alongside at whatever time the last one finished.
      career={props.career}
      saves={props.saves}
      resume={setup.resume ?? null}
      onNextVessel={(hour) => setSetup({ scenario: nextVessel(setup.scenario), craneId: setup.craneId, conditions: { ...setup.conditions, startHour: hour } })}
    />
  );
}

/** The next ship for the same berth service: same kind of call, a different vessel and cargo (spec §26 step 38). */
const nextVessel = (s: BerthScenario): BerthScenario => {
  const seed = (s.options.seed ?? 1) * 7919 + 101;
  return { ...s, id: `${s.id.replace(/-next$/, '')}-next`, options: { ...s.options, seed: seed % 100000 } };
};

function BerthSetup({ career, onStart, onBack }: { career: CareerSystem | null; onStart: (s: BerthScenario, craneId: string, conditions: ShiftConditions) => void; onBack?: () => void }) {
  const availableScenarios = BERTH_SCENARIOS.filter((s) => !career || career.state.mode !== 'free' || career.state.freePlay.shipTypes.includes(s.vesselClassId));
  const [scenario, setScenario] = useState(availableScenarios[0] ?? BERTH_SCENARIOS[0]);
  // Career: the cranes the operator owns. Practice (no career): every generation.
  const cranes: CraneConfig[] = career ? career.state.cranes.map((c) => career.craneConfig(c.craneId)) : [...CRANE_PRESETS];
  const [craneId, setCraneId] = useState(career ? career.state.activeCraneId : CRANE_PRESETS[2].id);
  const [conditions, setConditions] = useState<ShiftConditions>(() => career?.state.mode === 'free'
    ? { startHour: DEFAULT_CONDITIONS.startHour, weather: career.state.freePlay.weather as ShiftConditions['weather'], difficulty: currentDifficulty(career) }
    : { ...DEFAULT_CONDITIONS, difficulty: currentDifficulty(career), ...conditionsFromUrl() });
  const difficulty = getDifficulty(conditions.difficulty);
  const pickDifficulty = (id: DifficultyId) => {
    setConditions({ ...conditions, difficulty: id });
    setCurrentDifficulty(career, id);
  };
  const pick = (id: string) => {
    setCraneId(id);
    career?.setActiveCrane(id);
  };
  return (
    <div className="menu-root">
      <MenuBackground />
      <main className="menu-main berth-setup screen-in">
        <p className="menu-eyebrow">Port Arden · Berth 2{career ? ` · ${usd(career.balance)}` : ' · practice, no pay'}</p>
        <h2>Port call</h2>
        <div className="setup-list" role="radiogroup" aria-label="Port call">
          {availableScenarios.map((s) => (
            <button key={s.id} role="radio" aria-checked={s.id === scenario.id} className={`setup-option ${s.id === scenario.id ? 'on' : ''}`} onClick={() => setScenario(s)}>
              <b>{s.label}</b>
              <span>{s.description}</span>
            </button>
          ))}
        </div>
        <h2>Crane</h2>
        <div className={`setup-list ${career ? '' : 'compact'}`} role="radiogroup" aria-label="Crane">
          {cranes.map((c) => (
            <button key={c.id} role="radio" aria-checked={c.id === craneId} className={`setup-option ${c.id === craneId ? 'on' : ''}`} onClick={() => pick(c.id)}>
              <b>
                Gen {c.generation} · {c.name}
              </b>
              <span>{career ? craneSummary(c) : c.description}</span>
            </button>
          ))}
        </div>
        {career && career.state.cranes.length === 1 && <p className="setup-hint">Earn money to fit upgrades or buy a newer crane in the Crane Workshop.</p>}
        <h2>Difficulty</h2>
        <div className="setup-chips" role="radiogroup" aria-label="Difficulty">
          {DIFFICULTIES.map((d) => (
            <button key={d.id} role="radio" aria-checked={d.id === difficulty.id} className={`chip ${d.id === difficulty.id ? 'on' : ''}`} onClick={() => pickDifficulty(d.id)}>
              {d.label}
              {career && payTag(d.id) && <small className="chip-tag"> {payTag(d.id)}</small>}
            </button>
          ))}
        </div>
        <p className="setup-hint">
          {difficulty.summary}
          {career ? ` ${payNote(difficulty.id)}.` : ''}
        </p>
        <h2>Shift start</h2>
        <div className="setup-chips" role="radiogroup" aria-label="Shift start">
          {START_TIMES.map((t) => (
            <button key={t.id} role="radio" aria-checked={t.hour === conditions.startHour} className={`chip ${t.hour === conditions.startHour ? 'on' : ''}`} onClick={() => setConditions({ ...conditions, startHour: t.hour })}>
              {t.label}
            </button>
          ))}
        </div>
        <h2>Weather</h2>
        <div className="setup-chips" role="radiogroup" aria-label="Weather">
          {WEATHER_MODES.map((w) => (
            <button key={w.id} role="radio" aria-checked={w.id === conditions.weather} className={`chip ${w.id === conditions.weather ? 'on' : ''}`} onClick={() => setConditions({ ...conditions, weather: w.id })}>
              {w.label}
            </button>
          ))}
        </div>
        <div className="setup-actions">
          {onBack && (
            <button className="menu-item" onClick={onBack}>
              <span className="menu-item-label">Back</span>
            </button>
          )}
          <button className="menu-item primary" onClick={() => onStart(scenario, craneId, conditions)} data-autofocus="">
            <span className="menu-item-label">Start shift</span>
          </button>
        </div>
      </main>
    </div>
  );
}

/** One line on what the owned crane is like now, upgrades included. */
const craneSummary = (c: CraneConfig) => {
  const f = factoryConfig(c.id);
  const fitted = c.trolley.maxSpeed !== f.trolley.maxSpeed || c.antiSwayLevel !== f.antiSwayLevel || c.hoist.ratedCapacity !== f.hoist.ratedCapacity || c.spreader.twistlockTime !== f.spreader.twistlockTime || c.trolley.maxBraking !== f.trolley.maxBraking;
  return `${c.trolley.maxSpeed.toFixed(1)} m/s trolley · ${c.hoist.maxRaiseSpeedEmpty.toFixed(2)} m/s hoist · ${Math.round(c.hoist.ratedCapacity / 1000)} t · anti-sway L${c.antiSwayLevel}${fitted ? ' · upgraded' : ''}`;
};

function BerthShift({ menuOpen = false, onOpenMenu, scenario, craneId, conditions, onNextVessel, career, saves, resume }: BerthAppProps & { scenario: BerthScenario; craneId: string; conditions: ShiftConditions; onNextVessel: (hour: number) => void }) {
  const [jobCollapsed, setJobCollapsed] = useState(false);
  const [jobPos, setJobPos] = useState({ x: 0, y: 0 });
  const jobDrag = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const onJobDragStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    jobDrag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: jobPos.x, oy: jobPos.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onJobDragMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = jobDrag.current;
    if (!d || d.id !== e.pointerId) return;
    // Keep the card's header on screen: clamp the offset to the viewport.
    const card = e.currentTarget.parentElement!.getBoundingClientRect();
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    const baseX = card.left - jobPos.x;
    const baseY = card.top - jobPos.y;
    const x = Math.min(Math.max(d.ox + dx, 4 - baseX), window.innerWidth - card.width - 4 - baseX);
    const y = Math.min(Math.max(d.oy + dy, 4 - baseY), window.innerHeight - 40 - baseY);
    setJobPos({ x, y });
  };
  const onJobDragEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (jobDrag.current?.id === e.pointerId) jobDrag.current = null;
  };
  const canvas = useRef<HTMLCanvasElement>(null);
  const [runtime, setRuntime] = useState<BerthRuntime | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [berth, setBerth] = useState<BerthSnapshot | null>(null);
  const [camera, setCamera] = useState<CameraMode>('cab');
  const [paused, setPaused] = useState(false);
  const [showManifest, setShowManifest] = useState(() => window.innerWidth > 1200);
  const [showCrew, setShowCrew] = useState(() => window.innerWidth > 900);
  const [error, setError] = useState<string | null>(null);
  const [reportClosed, setReportClosed] = useState(false);
  const fineTicket = berth?.fines.find((fine) => fine.status === 'pending') ?? null;

  useEffect(() => {
    const crane: CraneConfig = career ? career.craneConfig(craneId) : getCranePreset(craneId);
    if (career?.state.mode === 'free') crane.antiSwayLevel = Math.max(0, Math.min(4, Math.round(career.state.freePlay.swayAmount))) as CraneConfig['antiSwayLevel'];
    const base = scenario.id.replace(/-next$/, '');
    const rt = new BerthRuntime(crane, scenario, conditions, career ? { career, saves: saves ?? null, setup: { scenarioId: base, seed: scenario.options.seed ?? 1, craneId, startHour: conditions.startHour, weather: conditions.weather }, resume } : null);
    rt.mount(canvas.current!, rendererPreference()).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    const unsub = rt.subscribe((t) => {
      setTelemetry(t);
      setBerth(rt.berthSnapshot());
    });
    setRuntime(rt);
    if (new URLSearchParams(window.location.search).has('debug')) (window as unknown as { __pcs: BerthRuntime }).__pcs = rt;
    return () => {
      unsub();
      rt.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- conditions only seed a new shift
  }, [craneId, scenario]);

  // Difficulty changed in Settings mid-shift: the crane follows at once (pay already does).
  const [liveDifficulty, setLiveDifficulty] = useState(conditions.difficulty);
  useEffect(() => onDifficultyChange((d) => {
    runtime?.sim.setDifficulty(d);
    setLiveDifficulty(d);
  }), [runtime]);

  useEffect(() => {
    runtime?.setPaused(menuOpen || paused || !!fineTicket);
  }, [runtime, menuOpen, paused, fineTicket?.id]);

  const onCameraChange = (mode: CameraMode) => {
    runtime?.setAscView(null);
    runtime?.setCameraMode(mode);
    setCamera(mode);
  };
  const ascOn = !!berth?.asc;
  /** Refresh the console straight away after a change (the snapshot otherwise ticks at 10 Hz). */
  const asc = (f: (rt: BerthRuntime) => void) => {
    if (!runtime) return;
    f(runtime);
    setBerth(runtime.berthSnapshot());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'KeyP') setPaused((p) => !p);
      // ASC remote-operator cameras: V opens them / steps the camera, [ ] the crane, Enter approves, Esc leaves.
      if (e.code === 'KeyV') asc((rt) => (rt.ascCameraOn ? rt.cycleAscView() : rt.setAscView()));
      if (ascOn && e.code === 'BracketLeft') asc((rt) => rt.cycleAsc(-1));
      if (ascOn && e.code === 'BracketRight') asc((rt) => rt.cycleAsc(1));
      if (ascOn && (e.code === 'Enter' || e.code === 'NumpadEnter')) asc((rt) => rt.approveAscLanding());
      if (ascOn && e.code === 'Escape') {
        // Leave the yard cameras rather than open the pause menu.
        e.preventDefault();
        asc((rt) => rt.setAscView(null));
      }
      if (e.code === 'KeyC' && ascOn) {
        asc((rt) => rt.setAscView(null));
      } else if (e.code === 'KeyC') {
        const modes = runtime?.cameraModes ?? ['cab', 'orbit', 'side'];
        onCameraChange(modes[(modes.indexOf(camera) + 1) % modes.length]);
      }
      if (e.code === 'KeyM') setShowManifest((m) => !m);
      // K, not G: G is the work-lights switch.
      if (e.code === 'KeyK') setShowCrew((c) => !c);
    };
    // Capture phase, so Esc can leave the yard cameras before the pause menu sees it.
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  });

  const alerts = useMemo(() => {
    if (!telemetry) return [];
    const s = telemetry.state;
    const out: string[] = [];
    if (s.hoist.overload) out.push('OVERLOAD');
    if (s.hoist.slackRope && s.container.attached) out.push('SLACK ROPE');
    if (s.wind.speed > 18) out.push('HIGH WIND');
    const env = telemetry.environment;
    if (env.weather.visibility < 500) out.push('LOW VISIBILITY');
    if (env.weather.storminess > 0.6) out.push('THUNDERSTORM');
    if (telemetry.stats.hiddenPause) out.push('PAUSED (TAB HIDDEN)');
    else if (telemetry.stats.paused) out.push('PAUSED');
    return out;
  }, [telemetry]);

  const op = telemetry?.operator;
  const job = berth?.job;
  const placement = telemetry?.state.placement;

  return (
    <div className={`sandbox berth ${showManifest ? 'manifest-open' : ''} ${ascOn ? 'asc-cams' : ''}`}>
      <canvas ref={canvas} className="viewport" />

      <header className="topbar">
        <div className="brand">
          PORT ARDEN <span>Berth 2 · {runtime?.ops.plan.identity.name} · {getDifficulty(liveDifficulty).label}</span>
        </div>
        <div className="seg">
          {(runtime?.cameraModes ?? (['cab', 'orbit', 'side'] as CameraMode[])).map((m) => (
            <button key={m} className={camera === m && !ascOn ? 'on' : ''} onClick={() => onCameraChange(m)}>
              {CAMERA_LABELS[m]}
            </button>
          ))}
          <button className={ascOn ? 'on' : ''} onClick={() => asc((rt) => rt.setAscView(ascOn ? null : undefined))} title="Automated stacking crane cameras (V)">
            ASC
          </button>
        </div>
        <div className="seg">
          {onOpenMenu && <button className="menu-control" onClick={onOpenMenu} aria-label="Open menu"><MenuIcon /> <span>Menu</span></button>}
          <button className="pause-control" onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
          <button className={showCrew ? 'on' : ''} onClick={() => setShowCrew(!showCrew)}>
            Crew
          </button>
          <button className={showManifest ? 'on' : ''} onClick={() => setShowManifest(!showManifest)}>
            Manifest
          </button>
        </div>
      </header>

      {berth?.asc && telemetry && (
        <AscConsole
          asc={berth.asc}
          timeOfDay={telemetry.environment.timeOfDay}
          onCrane={(id) => asc((rt) => rt.setAscView(id))}
          onView={(v) => asc((rt) => rt.setAscView(undefined, v))}
          onApprove={() => asc((rt) => rt.approveAscLanding())}
          onExit={() => asc((rt) => rt.setAscView(null))}
        />
      )}

      {telemetry && op && !ascOn && (
        <OperatorHud
          state={telemetry.state}
          shiftTime={op.shiftTime}
          containersHandled={runtime?.ops.manifest.summary().completedTransfers ?? 0}
          earnings={berth?.pay ? berth.pay.totals.net : null}
          crewClearance={berth?.crewClearance ?? null}
          shipProgress={berth?.progress ?? null}
          alerts={alerts}
          environment={telemetry.environment}
          careerRecordPenalty={career?.recordPayPenalty ?? 0}
        />
      )}

      {job && !ascOn && (
        <div
          className={`job-card ${berth?.phase === 'COMPLETE' ? 'done' : ''} ${jobCollapsed ? 'collapsed' : ''}`}
          style={{ '--jc-x': `${jobPos.x}px`, '--jc-y': `${jobPos.y}px` } as CSSProperties}
          aria-live="polite"
        >
          <div
            className="job-head"
            onPointerDown={onJobDragStart}
            onPointerMove={onJobDragMove}
            onPointerUp={onJobDragEnd}
            onPointerCancel={onJobDragEnd}
          >
            <span className="job-grip" aria-hidden="true">⠿</span>
            <span className="job-title">{berth?.phase === 'COMPLETE' ? 'PORT CALL COMPLETE' : `CMS · ${berth?.phase}`}</span>
            {job.containerId && <b>{job.containerId}</b>}
            <button
              type="button"
              className="job-toggle"
              aria-label={jobCollapsed ? 'Expand job card' : 'Collapse job card'}
              aria-expanded={!jobCollapsed}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setJobCollapsed((c) => !c)}
            >
              {jobCollapsed ? '▾' : '▴'}
            </button>
          </div>
          {!jobCollapsed && (job.from || job.to) && (
            <div className="job-route">
              {job.from ?? '—'} <i>→</i> {job.to ?? '—'}
            </div>
          )}
          {!jobCollapsed && <div className={`job-status ${placement ? (placement.verdict.ok ? 'ok' : 'bad') : ''}`}>
            {placement ? (placement.verdict.ok ? `Release OK${placement.verdict.label ? `: ${placement.verdict.label}` : ''}` : placement.verdict.reason) : job.status}
          </div>}
          {!jobCollapsed && berth && !showCrew && (
            <div className="job-signal">
              <SignalBadge signal={berth.signal} />
            </div>
          )}
        </div>
      )}

      {berth && showCrew && !ascOn && <CrewPanel berth={berth} />}

      {berth?.pay && <PayTicker pay={berth.pay} />}

      {berth?.report && !reportClosed && <TurnaroundPanel report={berth.report} pay={berth.pay} onNextVessel={() => onNextVessel(runtime?.sim.environment.state.timeOfDay ?? conditions.startHour)} onClose={() => setReportClosed(true)} />}

      {showManifest && runtime && berth && !ascOn && (
        <aside className="side right manifest-side">
          <ManifestPanel manifest={runtime.ops.manifest} version={berth.manifestVersion} jobContainerId={job?.containerId ?? null} onClose={() => setShowManifest(false)} />
        </aside>
      )}

      {!ascOn && <OperatorControls runtime={runtime} telemetry={telemetry} camera={camera} extraHint="M manifest · K crew · V yard cams" alarms={alerts} />}

      {fineTicket && runtime && <FineTicket fine={fineTicket} onPay={(id) => runtime.payFine(id)} onIgnore={(id) => runtime.ignoreFine(id)} />}

      {error && <div className="error">Renderer failed to start: {error}</div>}
    </div>
  );
}
