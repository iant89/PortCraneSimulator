import { CRANE_PRESETS } from '../../gameplay/crane/cranePresets';
import { ANTI_SWAY_LEVELS } from '../../gameplay/antisway/AntiSwaySystem';
import { CONTAINER_TYPES } from '../../gameplay/cargo/ContainerTypes';
import type { AntiSwayLevel, CraneConfig } from '../../gameplay/crane/CraneConfig';
import type { WindSettings } from '../../gameplay/environment/WindSystem';
import type { FrameRateMode } from './SandboxRuntime';
import type { WeatherMode } from '../../gameplay/environment/EnvironmentSystem';
import { formatClock } from '../../gameplay/environment/EnvironmentSystem';
import { WEATHER_MODES } from '../shared/conditions';

export interface SandboxEnvironment {
  hour: number;
  weather: WeatherMode;
  clockRunning: boolean;
  /** Let the weather set the wind instead of the wind sliders. */
  weatherWind: boolean;
}
import { Group, Panel, Select, Slider } from '../../ui/components/Panel';
import { DIFFICULTIES, getDifficulty, type DifficultyId } from '../../gameplay/difficulty/Difficulty';

export interface SandboxSettings {
  craneId: string;
  crane: CraneConfig;
  antiSwayLevel: AntiSwayLevel;
  difficulty: DifficultyId;
  containerTypeId: string;
  grossMass: number;
  centreOfPressureOffset: number;
  targetCableLength: number;
  wind: WindSettings;
  environment: SandboxEnvironment;
  frameRate: FrameRateMode;
  joystickSensitivity: number;
}

export interface ControlPanelProps {
  settings: SandboxSettings;
  onCrane: (id: string) => void;
  onCraneParam: (mutate: (c: CraneConfig) => void) => void;
  onAntiSway: (level: AntiSwayLevel) => void;
  onDifficulty: (id: DifficultyId) => void;
  onContainer: (patch: Partial<Pick<SandboxSettings, 'containerTypeId' | 'grossMass' | 'centreOfPressureOffset'>>) => void;
  onCableLength: (len: number) => void;
  onHang: () => void;
  onWind: (patch: Partial<WindSettings>) => void;
  onEnvironment: (patch: Partial<SandboxEnvironment>) => void;
  /** Live time of day, hours. */
  timeOfDay: number;
  onFrameRate: (mode: FrameRateMode) => void;
  onStall: (ms: number) => void;
  onResetToPad: (lashed: boolean) => void;
  onClearLashings: () => void;
  containerLashed: boolean;
  onSensitivity: (v: number) => void;
}

const frameModes: Array<{ value: FrameRateMode; label: string }> = [
  { value: 'native', label: 'Native (display rate)' },
  { value: 120, label: '120 FPS' },
  { value: 90, label: '90 FPS' },
  { value: 60, label: '60 FPS' },
  { value: 30, label: '30 FPS' },
  { value: 20, label: '20 FPS' },
  { value: 'variable', label: 'Variable (15–120 FPS)' },
];

/** Sandbox controls: crane, anti-sway, container, cable, wind, frame-rate simulation and live balancing. */
export function ControlPanel(p: ControlPanelProps) {
  const { settings: s } = p;
  const type = CONTAINER_TYPES.find((t) => t.id === s.containerTypeId)!;
  const c = s.crane;
  return (
    <Panel title="Sandbox controls" className="controls">
      <Group title="Crane">
        <Select
          label="Generation"
          value={s.craneId}
          options={CRANE_PRESETS.map((x) => ({ value: x.id, label: `Gen ${x.generation}: ${x.name}` }))}
          onChange={p.onCrane}
        />
        <p className="note">{c.description}</p>
      </Group>

      <Group title="Spreader practice">
        <div className="btn-row wrap">
          <button className="btn" onClick={() => p.onResetToPad(false)}>
            Container on pad
          </button>
          <button className="btn" onClick={() => p.onResetToPad(true)}>
            On pad, lashed
          </button>
          {p.containerLashed && (
            <button className="btn" onClick={p.onClearLashings}>
              Clear lashings
            </button>
          )}
        </div>
        <p className="note">Lower onto the container, line up the corner castings, lock (L), hoist, move, land, unlock (U).</p>
      </Group>

      <Group title="Anti-sway">
        <Select
          label="Installed level"
          value={s.antiSwayLevel}
          options={ANTI_SWAY_LEVELS.map((l) => ({ value: l.level, label: `L${l.level}: ${l.name}` }))}
          onChange={(v) => p.onAntiSway(v as AntiSwayLevel)}
        />
      </Group>

      <Group title="Difficulty">
        <Select label="Level" value={s.difficulty} options={DIFFICULTIES.map((d) => ({ value: d.id, label: d.label }))} onChange={(v) => p.onDifficulty(v as DifficultyId)} />
        <p className="note">{getDifficulty(s.difficulty).summary}</p>
      </Group>

      <Group title="Container">
        <Select label="Type" value={s.containerTypeId} options={CONTAINER_TYPES.map((t) => ({ value: t.id, label: t.label }))} onChange={(v) => p.onContainer({ containerTypeId: v })} />
        <Slider label="Gross mass" value={s.grossMass / 1000} min={type.tareMass / 1000} max={45} step={0.1} unit=" t" digits={1} onChange={(v) => p.onContainer({ grossMass: v * 1000 })} />
        {s.grossMass > type.maxGrossMass && <p className="note warn">Above ISO max gross ({type.maxGrossMass / 1000} t)</p>}
        {s.grossMass > c.hoist.ratedCapacity && <p className="note warn">Above crane rated capacity ({c.hoist.ratedCapacity / 1000} t): hoist will trip</p>}
        <Slider label="Off-centre cargo" value={s.centreOfPressureOffset} min={-2} max={2} step={0.05} unit=" m" onChange={(v) => p.onContainer({ centreOfPressureOffset: v })} />
      </Group>

      <Group title="Cable">
        <Slider label="Cable length" value={s.targetCableLength} min={c.hoist.minCableLength} max={c.hoist.maxCableLength} step={0.5} unit=" m" digits={1} onChange={p.onCableLength} />
        <button className="btn" onClick={p.onHang}>
          Hang container locked on at this length
        </button>
      </Group>

      <Group title="Controls">
        <Slider label="Joystick sensitivity" value={s.joystickSensitivity} min={0.3} max={1.5} step={0.05} unit="×" onChange={p.onSensitivity} />
        <p className="note">Key bindings: Menu → Controls.</p>
      </Group>

      <Group title="Time and weather">
        <Slider label={`Time of day (${formatClock(p.timeOfDay)})`} value={p.timeOfDay} min={0} max={23.75} step={0.25} digits={2} unit=" h" onChange={(v) => p.onEnvironment({ hour: v })} />
        <Select label="Shift clock" value={s.environment.clockRunning ? 'run' : 'hold'} options={[{ value: 'run', label: 'Running' }, { value: 'hold', label: 'Held' }]} onChange={(v) => p.onEnvironment({ clockRunning: v === 'run' })} />
        <Select label="Weather" value={s.environment.weather} options={WEATHER_MODES.map((m) => ({ value: m.id, label: m.label }))} onChange={(v) => p.onEnvironment({ weather: v })} />
        <Select label="Wind source" value={s.environment.weatherWind ? 'weather' : 'manual'} options={[{ value: 'manual', label: 'Sliders below' }, { value: 'weather', label: 'Weather' }]} onChange={(v) => p.onEnvironment({ weatherWind: v === 'weather' })} />
      </Group>
      <Group title="Wind">
        <Slider label="Mean speed @10 m" value={s.wind.meanSpeed} min={0} max={25} step={0.5} unit=" m/s" digits={1} onChange={(v) => p.onWind({ meanSpeed: v })} />
        <Slider label="From direction" value={s.wind.directionDeg} min={0} max={359} step={1} unit="°" digits={0} onChange={(v) => p.onWind({ directionDeg: v })} />
        <Slider label="Gustiness" value={s.wind.turbulence} min={0} max={0.5} step={0.01} onChange={(v) => p.onWind({ turbulence: v })} />
        <p className="note">0° = from the sea (pushes toward land), 90° = along the quay.</p>
      </Group>

      <Group title="Frame-rate simulation">
        <Select label="Render rate" value={s.frameRate} options={frameModes} onChange={p.onFrameRate} />
        <div className="btn-row">
          <button className="btn" onClick={() => p.onStall(500)}>
            Stall 0.5 s
          </button>
          <button className="btn" onClick={() => p.onStall(3000)}>
            Stall 3 s
          </button>
        </div>
        <p className="note">Physics runs at 120 Hz whatever the render rate. Stalls are clamped, never caught up.</p>
      </Group>

      <Panel title="Live crane parameters" className="nested" defaultOpen={false}>
        <Slider label="Trolley max speed" value={c.trolley.maxSpeed} min={0.5} max={6} step={0.05} unit=" m/s" onChange={(v) => p.onCraneParam((x) => void (x.trolley.maxSpeed = v))} />
        <Slider label="Trolley acceleration" value={c.trolley.maxAcceleration} min={0.05} max={1.5} step={0.01} unit=" m/s²" onChange={(v) => p.onCraneParam((x) => void (x.trolley.maxAcceleration = v))} />
        <Slider
          label="Trolley braking"
          value={c.trolley.maxBraking}
          min={0.05}
          max={2}
          step={0.01}
          unit=" m/s²"
          onChange={(v) =>
            p.onCraneParam((x) => {
              x.trolley.maxBraking = v;
              x.trolley.emergencyBraking = Math.max(x.trolley.emergencyBraking, v);
            })
          }
        />
        <Slider label="Trolley motor force" value={c.trolley.motorMaxForce / 1000} min={5} max={250} step={1} unit=" kN" digits={0} onChange={(v) => p.onCraneParam((x) => void (x.trolley.motorMaxForce = v * 1000))} />
        <Slider label="Motor response" value={c.trolley.motorResponseTime} min={0} max={1} step={0.01} unit=" s" onChange={(v) => p.onCraneParam((x) => void (x.trolley.motorResponseTime = v))} />
        <Slider label="Hoist speed (empty)" value={c.hoist.maxRaiseSpeedEmpty} min={0.1} max={2} step={0.01} unit=" m/s" onChange={(v) => p.onCraneParam((x) => void (x.hoist.maxRaiseSpeedEmpty = v))} />
        <Slider label="Lowering speed" value={c.hoist.maxLowerSpeed} min={0.1} max={2.5} step={0.01} unit=" m/s" onChange={(v) => p.onCraneParam((x) => void (x.hoist.maxLowerSpeed = v))} />
        <Slider label="Rated capacity" value={c.hoist.ratedCapacity / 1000} min={10} max={80} step={1} unit=" t" digits={0} onChange={(v) => p.onCraneParam((x) => void (x.hoist.ratedCapacity = v * 1000))} />
        <Slider label="Rope stiffness EA" value={c.cable.axialStiffness / 1e6} min={50} max={600} step={10} unit=" MN" digits={0} onChange={(v) => p.onCraneParam((x) => void (x.cable.axialStiffness = v * 1e6))} />
        <Slider label="Rope spread" value={c.cable.ropeSpread} min={0.5} max={4} step={0.1} unit=" m" digits={1} onChange={(v) => p.onCraneParam((x) => void (x.cable.ropeSpread = v))} />
        <Slider label="Gantry max speed" value={c.gantry.maxSpeed} min={0.1} max={1.5} step={0.05} unit=" m/s" onChange={(v) => p.onCraneParam((x) => void (x.gantry.maxSpeed = v))} />
      </Panel>
    </Panel>
  );
}
