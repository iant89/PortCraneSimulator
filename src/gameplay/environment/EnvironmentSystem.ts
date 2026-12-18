import { SeededRandom } from '../../engine/math/random';
import { clamp, DEG } from '../../engine/math/scalar';
import type { Vec3 } from '../../engine/math/vec3';
import { ENVIRONMENT_CONFIG, WEATHER_CONDITIONS, type EnvironmentConfig, type WeatherCondition, type WeatherParameters } from './EnvironmentConfig';
import type { CraneLightingConfig } from '../crane/CraneConfig';
import { LightingModel, type CranePose, type FixtureSwitches } from './LightingModel';
import type { WindSystem } from './WindSystem';

/**
 * EnvironmentSystem (spec §14, §15, §27): the simulated shift clock, the
 * sun, natural and artificial light, weather and the wind it brings.
 *
 * It advances once per fixed physics step inside CraneSimulation, from a
 * seeded generator, so a shift's weather and lightning are identical at any
 * render frame rate. The renderer and audio only read its state.
 *
 * Two clocks run here: physics time (gusts, lightning) and the shift clock,
 * which runs `timeScale` times faster so a port call sees the day turn.
 * There is no countdown: the clock only tells the time of day.
 */
export type DayPhase = 'NIGHT' | 'SUNRISE' | 'DAY' | 'SUNSET';
export type WeatherMode = 'dynamic' | WeatherCondition;

export interface EnvironmentOptions {
  /** Shift clock at the start, hours (0..24). */
  startHour: number;
  /** Dynamic weather, or hold one condition. */
  weather: WeatherMode;
  /** Condition to start a dynamic shift in. */
  initialWeather: WeatherCondition;
  /** Let the weather set the wind field (off in the sandbox, which sets wind by hand). */
  driveWind: boolean;
  /** Freeze the clock (the sandbox's time-of-day slider). */
  clockRunning: boolean;
  /** Prevailing wind direction, degrees (from). */
  windDirectionDeg: number;
  seed: number;
  config?: EnvironmentConfig;
}

export interface EnvironmentEvent {
  type: 'WEATHER' | 'FLOODLIGHTS' | 'PHASE' | 'LIGHTNING';
  /** Shift clock when it happened, game seconds. */
  clock: number;
  weather?: WeatherCondition;
  on?: boolean;
  phase?: DayPhase;
  /** Lightning strike distance, m, and bearing (from the berth), degrees. */
  distance?: number;
  bearingDeg?: number;
}

export interface EnvironmentState {
  /** Game seconds since midnight of day 0. */
  clock: number;
  /** Hours since midnight, 0..24. */
  timeOfDay: number;
  day: number;
  phase: DayPhase;
  sun: { elevationDeg: number; azimuthDeg: number; direction: Vec3 };
  weather: WeatherParameters & {
    condition: WeatherCondition;
    /** The condition the weather is moving toward. */
    target: WeatherCondition;
    /** How wet the quay, decks and steel are, 0..1. */
    wetness: number;
    /** Thunderstorm strength, 0..1. */
    storminess: number;
  };
  light: {
    /** Direct-beam sun illuminance on the ground, lux. */
    directLux: number;
    /** Diffuse sky (plus moon) illuminance, lux. */
    skyLux: number;
    /** Total natural illuminance on open ground, lux. */
    naturalLux: number;
    floodlights: FixtureSwitches;
    headlights: boolean;
    /** The sun is up and bright enough to cast shadows. */
    sunShadows: boolean;
  };
  /** Significant wave height in the harbour basin, m. */
  waveHeight: number;
  /** Lightning flash brightness, decays in a fraction of a second. */
  flash: number;
}

export const DEFAULT_ENVIRONMENT: EnvironmentOptions = {
  startHour: 12,
  weather: 'CLEAR',
  initialWeather: 'CLEAR',
  driveWind: false,
  clockRunning: true,
  windDirectionDeg: 20,
  seed: 4242,
};

const DAY = 86400;

/** Log-linear interpolation through [x, y] pairs. */
const logInterp = (table: Array<[number, number]>, x: number): number => {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    if (x <= x1) {
      const [x0, y0] = table[i - 1];
      const f = (x - x0) / (x1 - x0);
      return Math.exp(Math.log(y0) + f * (Math.log(y1) - Math.log(y0)));
    }
  }
  return table[table.length - 1][1];
};

/** Solar position for a latitude, day of year and local solar time (hours). */
export const solarPosition = (latitudeDeg: number, dayOfYear: number, hour: number): { elevationDeg: number; azimuthDeg: number } => {
  const decl = -23.44 * DEG * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10));
  const lat = latitudeDeg * DEG;
  const h = (hour - 12) * 15 * DEG;
  const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(h);
  const el = Math.asin(clamp(sinEl, -1, 1));
  const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(lat)) / Math.max(Math.cos(el) * Math.cos(lat), 1e-9);
  let az = Math.acos(clamp(cosAz, -1, 1));
  if (h > 0) az = 2 * Math.PI - az;
  return { elevationDeg: el / DEG, azimuthDeg: az / DEG };
};

export class EnvironmentSystem {
  readonly config: EnvironmentConfig;
  readonly lighting: LightingModel;
  options: EnvironmentOptions;
  state: EnvironmentState;
  private rng: SeededRandom;
  private spellRemaining = 0;
  private directionOffset = 0;
  private crane: CranePose = { gantryZ: 0, trolleyX: 0 };
  private workLights = false;
  private dockOn = false;
  private readonly events: EnvironmentEvent[] = [];
  private lastPhase: DayPhase | null = null;

  constructor(options: Partial<EnvironmentOptions> = {}, craneSuspensionHeight = 38, craneLights?: CraneLightingConfig) {
    this.options = { ...DEFAULT_ENVIRONMENT, ...options };
    this.config = this.options.config ?? ENVIRONMENT_CONFIG;
    this.lighting = new LightingModel(this.config.fixtures, craneSuspensionHeight, craneLights);
    this.rng = new SeededRandom(this.options.seed);
    const initial = this.options.weather === 'dynamic' ? this.options.initialWeather : this.options.weather;
    const p = this.config.weather.conditions[initial];
    this.state = {
      clock: this.options.startHour * 3600,
      timeOfDay: this.options.startHour,
      day: 0,
      phase: 'DAY',
      sun: { elevationDeg: 0, azimuthDeg: 0, direction: { x: 0, y: 1, z: 0 } },
      weather: { condition: initial, target: initial, cloudCover: p.cloudCover, rain: p.rain, visibility: p.visibility, windMean: p.windMean, turbulence: p.turbulence, wetness: p.rain > 0 ? 0.9 : 0, storminess: initial === 'STORM' ? 1 : 0 },
      light: { directLux: 0, skyLux: 0, naturalLux: 0, floodlights: { DOCK: false, CRANE: false, WORK: false, SHIP: false }, headlights: false, sunShadows: true },
      waveHeight: 0,
      flash: 0,
    };
    this.spellRemaining = this.drawSpell(initial);
    this.updateSun();
    this.updateLight(true);
    this.updateSea();
    this.lastPhase = this.state.phase;
  }

  /** Change options mid-shift (menu, sandbox controls). Setting a fixed condition jumps straight to it. */
  configure(options: Partial<EnvironmentOptions>): void {
    const prevWeather = this.options.weather;
    this.options = { ...this.options, ...options };
    if (options.startHour !== undefined) {
      this.state.clock = this.state.day * DAY + options.startHour * 3600;
      this.state.timeOfDay = options.startHour;
      this.updateSun();
      this.updateLight(true);
    }
    if (options.weather !== undefined && options.weather !== prevWeather && options.weather !== 'dynamic') {
      this.jumpTo(options.weather);
    }
  }

  private jumpTo(c: WeatherCondition): void {
    const p = this.config.weather.conditions[c];
    Object.assign(this.state.weather, { condition: c, target: c, cloudCover: p.cloudCover, rain: p.rain, visibility: p.visibility, windMean: p.windMean, turbulence: p.turbulence, storminess: c === 'STORM' ? 1 : 0 });
    this.spellRemaining = this.drawSpell(c);
    this.updateLight(true);
  }

  /** The crane pose, for the crane-mounted floodlights. */
  observeCrane(gantryZ: number, trolleyX: number): void {
    this.crane.gantryZ = gantryZ;
    this.crane.trolleyX = trolleyX;
  }

  get cranePose(): CranePose {
    return this.crane;
  }

  /** The operator's work-light switch (trolley floodlights). */
  setWorkLights(on: boolean): void {
    this.workLights = on;
    this.state.light.floodlights.WORK = on;
  }

  drainEvents(): EnvironmentEvent[] {
    return this.events.splice(0);
  }

  /** One fixed physics step. Writes the weather's wind into `wind` when driving it. */
  step(dt: number, wind?: WindSystem): void {
    const s = this.state;
    const gameDt = this.options.clockRunning ? dt * this.config.clock.timeScale : 0;
    s.clock += gameDt;
    s.day = Math.floor(s.clock / DAY);
    s.timeOfDay = (s.clock - s.day * DAY) / 3600;
    this.updateSun();
    this.stepWeather(dt, gameDt);
    this.updateLight(false);
    if (s.phase !== this.lastPhase) {
      this.lastPhase = s.phase;
      this.events.push({ type: 'PHASE', clock: s.clock, phase: s.phase });
    }
    if (wind && this.options.driveWind) {
      const w = wind.settings;
      w.meanSpeed = s.weather.windMean;
      w.turbulence = s.weather.turbulence;
      w.directionDeg = this.options.windDirectionDeg + this.directionOffset;
    }
  }

  private drawSpell(c: WeatherCondition): number {
    const [a, b] = this.config.weather.conditions[c].spellMinutes;
    return (a + (b - a) * this.rng.next()) * 60;
  }

  private nextCondition(from: WeatherCondition): WeatherCondition {
    const row = this.config.weather.transitions[from];
    const total = WEATHER_CONDITIONS.reduce((sum, c) => sum + (row[c] ?? 0), 0);
    let r = this.rng.next() * total;
    for (const c of WEATHER_CONDITIONS) {
      r -= row[c] ?? 0;
      if (r <= 0 && (row[c] ?? 0) > 0) return c;
    }
    return from;
  }

  private stepWeather(dt: number, gameDt: number): void {
    const w = this.state.weather;
    const cfg = this.config.weather;
    if (this.options.weather === 'dynamic') {
      this.spellRemaining -= gameDt;
      if (this.spellRemaining <= 0) {
        const next = this.nextCondition(w.target);
        this.spellRemaining = this.drawSpell(next);
        if (next !== w.target) {
          w.target = next;
          this.events.push({ type: 'WEATHER', clock: this.state.clock, weather: next });
        }
      }
    } else w.target = this.options.weather;

    // Fronts blend over `blendMinutes` of shift time (≈95% after three time constants).
    const target = cfg.conditions[w.target];
    const k = 1 - Math.exp(-gameDt / ((cfg.blendMinutes * 60) / 3));
    w.cloudCover += (target.cloudCover - w.cloudCover) * k;
    w.rain += (target.rain - w.rain) * k;
    w.windMean += (target.windMean - w.windMean) * k;
    w.turbulence += (target.turbulence - w.turbulence) * k;
    // Visibility blends in log space (fog thickens and lifts over orders of magnitude).
    w.visibility = Math.exp(Math.log(w.visibility) + (Math.log(target.visibility) - Math.log(w.visibility)) * k);
    w.storminess += ((w.target === 'STORM' ? 1 : 0) - w.storminess) * k;
    // The named condition follows the parameters, so the HUD says what you see.
    if (w.condition !== w.target && this.closeTo(target)) w.condition = w.target;

    // Surfaces get wet quickly in rain and dry slowly (faster in sun and wind).
    const wetRate = w.rain > 0.05 ? (w.rain * (1 - w.wetness)) / (cfg.wettingMinutes * 60) : 0;
    const dryRate = w.rain > 0.05 ? 0 : (w.wetness * (1 + this.state.light.directLux / 50000 + w.windMean / 10)) / (cfg.dryingMinutes * 60);
    w.wetness = clamp(w.wetness + (wetRate - dryRate) * gameDt, 0, 1);

    // Prevailing direction wanders slowly through the shift.
    this.directionOffset += (-this.directionOffset / 7200) * gameDt + cfg.directionDriftDeg * Math.sqrt(Math.max(gameDt, 0) / 3600) * (this.rng.next() * 2 - 1) * 0.5;

    this.updateSea();

    // Lightning in thunderstorms: a Poisson process in physics time.
    this.state.flash *= Math.exp(-dt / 0.12);
    if (w.storminess > 0.4 && this.rng.next() < cfg.lightningPerSecondAtStorm * w.storminess * dt) {
      const distance = 800 + this.rng.next() * 7000;
      const bearingDeg = this.rng.next() * 360;
      this.state.flash = Math.max(this.state.flash, clamp(2500 / distance, 0.25, 1));
      this.events.push({ type: 'LIGHTNING', clock: this.state.clock, distance, bearingDeg });
    }
  }

  /** Harbour chop builds with the wind (fetch-limited). */
  private updateSea(): void {
    const sea = this.config.sea;
    const u = this.state.weather.windMean;
    this.state.waveHeight = Math.min(sea.maxWaveHeight, sea.waveHeightPerWindSq * u * u);
  }

  private closeTo(t: WeatherParameters): boolean {
    const w = this.state.weather;
    return Math.abs(w.cloudCover - t.cloudCover) < 0.12 && Math.abs(w.rain - t.rain) < 0.15 && Math.abs(Math.log(w.visibility / t.visibility)) < 0.5;
  }

  private updateSun(): void {
    const c = this.config.clock;
    const { elevationDeg, azimuthDeg } = solarPosition(c.latitudeDeg, c.dayOfYear + this.state.day, this.state.timeOfDay);
    const el = elevationDeg * DEG;
    // Compass azimuth → world: north is −z rotated by northAzimuthDeg, east is +x (the sea).
    const az = (azimuthDeg - c.northAzimuthDeg) * DEG;
    this.state.sun = {
      elevationDeg,
      azimuthDeg,
      direction: { x: Math.sin(az) * Math.cos(el), y: Math.sin(el), z: -Math.cos(az) * Math.cos(el) },
    };
    const morning = this.state.timeOfDay < 12;
    this.state.phase = elevationDeg > 6 ? 'DAY' : elevationDeg < -6 ? 'NIGHT' : morning ? 'SUNRISE' : 'SUNSET';
  }

  private updateLight(initial: boolean): void {
    const s = this.state;
    const L = this.config.light;
    const el = s.sun.elevationDeg;
    const cloud = s.weather.cloudCover;
    // Air mass extinction near the horizon, then cloud.
    const sinEl = Math.max(0, Math.sin(el * DEG));
    const clearDirect = L.sunLux * sinEl * Math.exp(-0.2 / Math.max(sinEl, 0.03));
    const directLux = clearDirect * (1 - cloud * (1 - L.overcastDirectFactor)) * clamp(s.weather.visibility / 2000, 0.15, 1);
    const skyLux = logInterp(L.skyLux, el) * (1 - cloud * (1 - L.overcastSkyFactor)) + L.moonLux * (1 - cloud);
    s.light.directLux = directLux;
    s.light.skyLux = skyLux;
    s.light.naturalLux = directLux + skyLux;
    s.light.sunShadows = el > 0 && directLux > 300;

    // Terminal photocell with hysteresis; thick fog brings the lights on too.
    const fog = s.weather.visibility < L.fogFloodlightsBelowM;
    const wasOn = this.dockOn;
    if (s.light.naturalLux < L.photocellOnLux || fog) this.dockOn = true;
    else if (s.light.naturalLux > L.photocellOffLux) this.dockOn = false;
    const f = s.light.floodlights;
    f.DOCK = this.dockOn;
    f.CRANE = this.dockOn;
    f.SHIP = this.dockOn;
    f.WORK = this.workLights;
    s.light.headlights = s.light.naturalLux < L.headlightsBelowLux || s.weather.rain > 0.3 || s.weather.visibility < 1500;
    if (!initial && wasOn !== this.dockOn) this.events.push({ type: 'FLOODLIGHTS', clock: s.clock, on: this.dockOn });
  }

  /** Total illuminance at a point on a horizontal surface (natural + floodlights), lux. */
  illuminanceAt(p: Vec3): number {
    return this.state.light.naturalLux + this.lighting.artificialLux(p, this.crane, this.state.light.floodlights);
  }

  /**
   * How far the operator can make out an object lit to `lux`, m: the
   * meteorological visibility, cut down in the dark where contrast is lost.
   */
  visibilityAt(lux: number): number {
    const contrast = clamp((Math.log10(Math.max(lux, 1e-4)) + 2) / 5, 0.02, 1);
    return this.state.weather.visibility * contrast;
  }

  /** Copy for telemetry and the UI. */
  snapshot(): EnvironmentState {
    const s = this.state;
    return { ...s, sun: { ...s.sun, direction: { ...s.sun.direction } }, weather: { ...s.weather }, light: { ...s.light, floodlights: { ...s.light.floodlights } } };
  }
}

export const formatClock = (hours: number): string => {
  const m = Math.floor((((hours % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export const WEATHER_LABEL: Record<WeatherCondition, string> = { CLEAR: 'Clear', OVERCAST: 'Overcast', RAIN: 'Rain', FOG: 'Fog', STORM: 'Storm' };
