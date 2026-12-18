import { describe, expect, it } from 'vitest';
import { EnvironmentSystem, solarPosition, type EnvironmentEvent } from '../gameplay/environment/EnvironmentSystem';
import { ENVIRONMENT_CONFIG, type EnvironmentConfig } from '../gameplay/environment/EnvironmentConfig';
import { WindSystem } from '../gameplay/environment/WindSystem';
import { FIXED_DELTA_TIME } from '../engine/simulation/constants';
import { CraneSimulation } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { generatePortCall, getVesselClass } from '../gameplay/cargo/CargoGenerator';
import { BERTH_PLACEMENT, ShipOperations } from '../gameplay/cargo/ShipOperations';
import { VesselGeometry } from '../gameplay/cargo/Vessel';
import { FAST_CREW, FAST_TRUCKS, makeSim, peak, runFor, runWithFrames } from './helpers';
import { PortCallPilot } from './portCallPilot';

const dt = FIXED_DELTA_TIME;

/** Advance an environment by `gameSeconds` of shift clock. */
const advance = (env: EnvironmentSystem, gameSeconds: number, wind?: WindSystem, onStep?: () => void) => {
  const steps = Math.round(gameSeconds / env.config.clock.timeScale / dt);
  for (let i = 0; i < steps; i++) {
    env.step(dt, wind);
    onStep?.();
  }
};

/** A faster shift clock for long weather runs. */
const fastClock = (timeScale: number): EnvironmentConfig => ({ ...ENVIRONMENT_CONFIG, clock: { ...ENVIRONMENT_CONFIG.clock, timeScale } });

describe('Environment: shift clock and sun (spec §14)', () => {
  it('the sun rises over the sea in the east, peaks at solar noon in the south and sets in the west', () => {
    const { latitudeDeg, dayOfYear } = ENVIRONMENT_CONFIG.clock;
    const noon = solarPosition(latitudeDeg, dayOfYear, 12);
    const decl = -23.44 * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10));
    expect(noon.elevationDeg).toBeCloseTo(90 - latitudeDeg + decl, 1);
    expect(noon.azimuthDeg).toBeCloseTo(180, 0);
    const morning = new EnvironmentSystem({ startHour: 7 });
    const evening = new EnvironmentSystem({ startHour: 17 });
    // World +x is the sea (east): the morning sun stands over it, the evening sun behind the terminal.
    expect(morning.state.sun.direction.x).toBeGreaterThan(0.3);
    expect(evening.state.sun.direction.x).toBeLessThan(-0.3);
    expect(new EnvironmentSystem({ startHour: 0 }).state.sun.elevationDeg).toBeLessThan(-15);
  });

  it('a full day passes through sunrise, day, sunset and night with no countdown, and the clock keeps running', () => {
    const env = new EnvironmentSystem({ startHour: 0, config: fastClock(600) });
    const phases: string[] = [];
    let last = '';
    advance(env, 26 * 3600, undefined, () => {
      if (env.state.phase !== last) phases.push((last = env.state.phase));
    });
    expect(phases.slice(0, 5)).toEqual(['NIGHT', 'SUNRISE', 'DAY', 'SUNSET', 'NIGHT']);
    expect(env.state.day).toBe(1);
    expect(env.state.timeOfDay).toBeCloseTo(2, 1);
  });

  it('natural light falls by orders of magnitude from midday to night and the sun stops casting shadows', () => {
    const noon = new EnvironmentSystem({ startHour: 12 });
    const dusk = new EnvironmentSystem({ startHour: 12 });
    dusk.configure({ startHour: 20.2 });
    const night = new EnvironmentSystem({ startHour: 23.5 });
    expect(noon.state.light.naturalLux).toBeGreaterThan(40000);
    expect(noon.state.light.sunShadows).toBe(true);
    expect(dusk.state.light.naturalLux).toBeLessThan(noon.state.light.naturalLux / 100);
    expect(night.state.light.naturalLux).toBeLessThan(1);
    expect(night.state.light.sunShadows).toBe(false);
    // Cloud cover dims the day and softens the sun.
    const overcast = new EnvironmentSystem({ startHour: 12, weather: 'OVERCAST' });
    expect(overcast.state.light.directLux).toBeLessThan(noon.state.light.directLux * 0.3);
  });
});

describe('Environment: floodlights (spec §14.1)', () => {
  it('the photocell switches the terminal, crane and ship lights on at dusk and off after sunrise', () => {
    const env = new EnvironmentSystem({ startHour: 17, config: fastClock(300) });
    expect(env.state.light.floodlights.DOCK).toBe(false);
    const events: EnvironmentEvent[] = [];
    advance(env, 14 * 3600, undefined, () => events.push(...env.drainEvents()));
    const switches = events.filter((e) => e.type === 'FLOODLIGHTS');
    expect(switches.map((e) => e.on)).toEqual([true, false]);
    const onAt = (switches[0].clock / 3600) % 24;
    const offAt = (switches[1].clock / 3600) % 24;
    expect(onAt).toBeGreaterThan(18.5);
    expect(onAt).toBeLessThan(21.5);
    expect(offAt).toBeGreaterThan(4);
    expect(offAt).toBeLessThan(7.5);
  });

  it('floodlights light the working areas while the rest of the terminal stays dark', () => {
    const env = new EnvironmentSystem({ startHour: 23 });
    env.observeCrane(0, 20);
    const f = env.state.light.floodlights;
    expect(f).toMatchObject({ DOCK: true, CRANE: true, SHIP: true, WORK: false });
    const lanes = env.illuminanceAt({ x: 5, y: 0, z: 0 });
    const shipDeckUnderBoom = env.illuminanceAt({ x: 30, y: 10, z: 0 });
    const inland = env.illuminanceAt({ x: -250, y: 0, z: 0 });
    const alongQuayFarFromCrane = env.illuminanceAt({ x: 40, y: 0, z: 200 });
    expect(lanes).toBeGreaterThan(20);
    expect(shipDeckUnderBoom).toBeGreaterThan(20);
    expect(inland).toBeLessThan(1);
    expect(alongQuayFarFromCrane).toBeLessThan(lanes / 5);
    // Work lights under the trolley add light where the spreader works.
    const before = env.illuminanceAt({ x: 20, y: 0, z: 0 });
    env.setWorkLights(true);
    expect(env.illuminanceAt({ x: 20, y: 0, z: 0 })).toBeGreaterThan(before + 20);
    // The boom lights travel with the crane.
    env.observeCrane(120, 20);
    expect(env.illuminanceAt({ x: 30, y: 10, z: 0 })).toBeLessThan(shipDeckUnderBoom / 3);
  });

  it('thick fog brings the floodlights and headlights on in daylight', () => {
    const env = new EnvironmentSystem({ startHour: 11, weather: 'FOG' });
    expect(env.state.weather.visibility).toBeLessThan(400);
    expect(env.state.light.floodlights.DOCK).toBe(true);
    expect(env.state.light.headlights).toBe(true);
  });
});

describe('Environment: weather and wind (spec §15)', () => {
  it('dynamic weather moves between conditions along allowed transitions, blending gradually, deterministic by seed', () => {
    const run = (seed: number) => {
      const env = new EnvironmentSystem({ startHour: 6, weather: 'dynamic', initialWeather: 'CLEAR', seed, config: fastClock(600) });
      const changes: string[] = [];
      let maxStep = 0;
      let lastRain = env.state.weather.rain;
      advance(env, 4 * 24 * 3600, undefined, () => {
        for (const e of env.drainEvents()) if (e.type === 'WEATHER') changes.push(e.weather!);
        maxStep = Math.max(maxStep, Math.abs(env.state.weather.rain - lastRain));
        lastRain = env.state.weather.rain;
      });
      return { changes, maxStep };
    };
    const a = run(11);
    expect(a).toEqual(run(11));
    expect(run(12).changes).not.toEqual(a.changes);
    expect(a.changes.length).toBeGreaterThan(10);
    const seen = new Set(a.changes);
    for (const c of ['OVERCAST', 'RAIN', 'CLEAR'] as const) expect(seen.has(c), c).toBe(true);
    // Only transitions with a non-zero weight in the table.
    const order = ['CLEAR', ...a.changes];
    for (let i = 1; i < order.length; i++) {
      const row = ENVIRONMENT_CONFIG.weather.transitions[order[i - 1] as keyof typeof ENVIRONMENT_CONFIG.weather.transitions];
      expect(row[order[i] as keyof typeof row] ?? 0, `${order[i - 1]} → ${order[i]}`).toBeGreaterThan(0);
    }
    // Rain comes and goes over minutes, not in one step.
    expect(a.maxStep).toBeLessThan(0.01);
  });

  it('weather sets the wind: a storm blows harder and gustier than a clear day', () => {
    const windIn = (weather: 'CLEAR' | 'STORM') => {
      const env = new EnvironmentSystem({ startHour: 12, weather, driveWind: true });
      const wind = new WindSystem();
      const speeds: number[] = [];
      for (let i = 0; i < 120 / dt; i++) {
        env.step(dt, wind);
        wind.step(dt);
        speeds.push(wind.state.speed);
      }
      const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
      return { mean, peak: peak(speeds) };
    };
    const clear = windIn('CLEAR');
    const storm = windIn('STORM');
    expect(clear.mean).toBeGreaterThan(2);
    expect(storm.mean).toBeGreaterThan(clear.mean * 2.5);
    expect(storm.peak).toBeGreaterThan(storm.mean * 1.3);
  });

  it('storm wind swings a hanging container far more than a calm day (wind forces act on the load)', () => {
    const swing = (weather: 'CLEAR' | 'STORM') => {
      const sim = makeSim({ crane: getCraneGeneration(1), initialCableLength: 25, environment: { weather, driveWind: true, startHour: 12 } });
      const angles: number[] = [];
      runFor(sim, 90, (s) => angles.push(Math.hypot(s.state.load.swingAngleX, s.state.load.swingAngleZ)));
      return peak(angles.slice(angles.length / 3));
    };
    expect(swing('STORM')).toBeGreaterThan(swing('CLEAR') * 3);
  });

  it('rain wets the quay and steel; they dry slowly after it stops', () => {
    const env = new EnvironmentSystem({ startHour: 9, weather: 'RAIN' });
    advance(env, 30 * 60);
    expect(env.state.weather.wetness).toBeGreaterThan(0.9);
    env.configure({ weather: 'CLEAR' });
    advance(env, 20 * 60);
    const after20 = env.state.weather.wetness;
    expect(after20).toBeLessThan(0.95);
    expect(after20).toBeGreaterThan(0.3);
    advance(env, 4 * 3600);
    expect(env.state.weather.wetness).toBeLessThan(0.1);
  });

  it('rain and fog cut visibility; darkness cuts it further for anything outside the floodlights', () => {
    const clear = new EnvironmentSystem({ startHour: 12 });
    const rain = new EnvironmentSystem({ startHour: 12, weather: 'RAIN' });
    const fog = new EnvironmentSystem({ startHour: 12, weather: 'FOG' });
    expect(rain.state.weather.visibility).toBeLessThan(clear.state.weather.visibility / 4);
    expect(fog.state.weather.visibility).toBeLessThan(rain.state.weather.visibility / 4);
    const night = new EnvironmentSystem({ startHour: 1 });
    night.observeCrane(0, 20);
    const lit = night.visibilityAt(night.illuminanceAt({ x: 5, y: 0, z: 0 }));
    const unlit = night.visibilityAt(night.illuminanceAt({ x: -250, y: 0, z: 0 }));
    expect(unlit).toBeLessThan(lit / 2);
    expect(lit).toBeLessThan(clear.visibilityAt(clear.illuminanceAt({ x: 5, y: 0, z: 0 })));
  });

  it('lightning only strikes in thunderstorms', () => {
    const strikes = (weather: 'RAIN' | 'STORM') => {
      const env = new EnvironmentSystem({ startHour: 15, weather });
      let n = 0;
      advance(env, 300 * env.config.clock.timeScale, undefined, () => (n += env.drainEvents().filter((e) => e.type === 'LIGHTNING').length));
      return n;
    };
    expect(strikes('RAIN')).toBe(0);
    expect(strikes('STORM')).toBeGreaterThan(3);
  });

  it('the harbour chop builds with the wind', () => {
    expect(new EnvironmentSystem({ weather: 'STORM' }).state.waveHeight).toBeGreaterThan(new EnvironmentSystem({ weather: 'CLEAR' }).state.waveHeight * 4);
  });

  it('default options leave the wind as configured (the sandbox and physics tests set it by hand)', () => {
    const sim = makeSim({ wind: { meanSpeed: 7, directionDeg: 90 } });
    runFor(sim, 5);
    expect(sim.wind.settings.meanSpeed).toBe(7);
    expect(sim.wind.settings.directionDeg).toBe(90);
  });
});

describe('Environment: frame-rate independence (spec §16, Test A)', () => {
  it('the clock, weather, wind and lightning come out identical at 30, 60 and 120 FPS', () => {
    const outcome = (fps: number) => {
      const sim = makeSim({ environment: { startHour: 18, weather: 'dynamic', initialWeather: 'OVERCAST', driveWind: true, seed: 99, config: fastClock(400) } });
      runWithFrames(sim, 60, () => 1 / fps);
      const e = sim.environment.state;
      return { clock: e.clock, weather: { ...e.weather }, wind: sim.wind.state.speed, swing: sim.state.load.swingAngleX };
    };
    const ref = outcome(60);
    for (const fps of [30, 120]) {
      const o = outcome(fps);
      expect(o.clock).toBeCloseTo(ref.clock, 6);
      expect(o.weather).toEqual(ref.weather);
      expect(o.wind).toBeCloseTo(ref.wind, 9);
      expect(o.swing).toBeCloseTo(ref.swing, 9);
    }
  });
});

describe('Test L: night shift', { timeout: 300000 }, () => {
  it('operations continue after sunset with floodlights on, sun shadows gone and visibility changed', () => {
    const vessel = getVesselClass('coastal-feeder');
    const plan = generatePortCall(vessel, new VesselGeometry(vessel, BERTH_PLACEMENT), { seed: 21, importShare: 0.04, exports: 4, hatchWorkBays: 0 });
    const crane = getCraneGeneration(3);
    const ops = new ShipOperations(plan, crane, FAST_CREW, FAST_TRUCKS);
    const [g0, g1] = ops.gantryRange();
    crane.gantry.travelMin = g0;
    crane.gantry.travelMax = g1;
    // Start at dusk; the shift clock runs fast so sunset comes during the test.
    const sim = new CraneSimulation({
      crane,
      world: ops.world,
      initialTrolleyPosition: 5,
      initialCableLength: 24,
      environment: { startHour: 17.9, weather: 'CLEAR', driveWind: true, config: fastClock(40) },
    });
    ops.bindCrane(sim);
    const env = sim.environment;
    const pilot = new PortCallPilot(ops, sim);

    const dayLux = env.illuminanceAt({ x: 5, y: 0, z: 0 });
    const dayUnlitVisibility = env.visibilityAt(env.illuminanceAt({ x: -250, y: 0, z: 0 }));
    expect(env.state.light.sunShadows).toBe(true);
    expect(env.state.light.floodlights.DOCK).toBe(false);

    const events: EnvironmentEvent[] = [];
    let movesAfterDark = 0;
    let movesBefore = 0;
    const deadline = sim.state.time + 4000;
    while (sim.state.time < deadline && ops.phase !== 'COMPLETE') {
      const moved = pilot.step();
      events.push(...env.drainEvents());
      if (!moved) pilot.op.wait(1);
      else if (env.state.phase === 'NIGHT') movesAfterDark++;
      else movesBefore++;
      if (movesAfterDark >= 3) break;
    }
    events.push(...env.drainEvents());
    expect(pilot.log.stalls).toEqual([]);
    expect(env.state.phase).toBe('NIGHT');
    expect(movesAfterDark).toBeGreaterThanOrEqual(3);
    // Sunset was announced and the photocell switched the floodlights on.
    expect(events.some((e) => e.type === 'PHASE' && e.phase === 'SUNSET')).toBe(true);
    expect(events.some((e) => e.type === 'FLOODLIGHTS' && e.on)).toBe(true);
    expect(env.state.light.floodlights).toMatchObject({ DOCK: true, CRANE: true, SHIP: true });
    // Shadows: the sun no longer casts them; outside the floodlights it is dark.
    expect(env.state.light.sunShadows).toBe(false);
    const c = sim.state;
    const underCrane = env.illuminanceAt({ x: c.trolley.position, y: 0, z: c.gantry.position });
    const inland = env.illuminanceAt({ x: -250, y: 0, z: c.gantry.position });
    expect(underCrane).toBeGreaterThan(15);
    expect(underCrane).toBeLessThan(dayLux / 20);
    expect(inland).toBeLessThan(1);
    // Visibility of unlit objects collapses; floodlit work areas stay workable.
    expect(env.visibilityAt(inland)).toBeLessThan(dayUnlitVisibility / 4);
    expect(env.visibilityAt(underCrane)).toBeGreaterThan(env.visibilityAt(inland) * 2);
    // The cargo work itself was unaffected by the dark: no damage, procedures followed.
    expect(ops.safety.count('LIFT_BEFORE_CLEARANCE')).toBe(0);
    expect(movesBefore + movesAfterDark).toBe(pilot.log.moves);
  });
});
