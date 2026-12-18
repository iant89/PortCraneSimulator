/**
 * Automated physics tests (spec §28, Stage 1 subset: tests A–G),
 * run against the production simulation modules.
 */
import { describe, expect, it } from 'vitest';
import { container, makeSim, peak, RAD, runFor, runWithFrames, scripted, zeroCrossings, type Script } from './helpers';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { GRAVITY, MAX_STEPS_PER_FRAME } from '../engine/simulation/constants';
import { SeededRandom } from '../engine/math/random';
import type { CraneSimulation } from '../gameplay/simulation/CraneSimulation';

/** A typical operator manoeuvre: travel, hoist, lateral move, release. */
const manoeuvre: Script = (t) => ({
  trolleyVertical: t < 7 ? 1 : t < 9 ? -0.5 : 0,
  hoist: t > 2 && t < 6 ? 1 : t > 10 && t < 12 ? -1 : 0,
  trolleyHorizontal: t > 3 && t < 6 ? 0.8 : 0,
});

const swingAfterStop = (sim: CraneSimulation, observe: number) => {
  const angles: number[] = [];
  const times: number[] = [];
  runFor(sim, observe, (s) => {
    angles.push(s.state.load.swingAngleX);
    times.push(s.state.time);
  });
  return { angles, times };
};

const rms = (v: number[]) => Math.sqrt(v.reduce((a, x) => a + x * x, 0) / v.length);

describe('Test A: frame rate independence', () => {
  const run = (frameDelta: (i: number) => number) => {
    const sim = makeSim({ wind: { meanSpeed: 10, turbulence: 0.3, directionDeg: 30 } });
    sim.setInputProvider(scripted(manoeuvre));
    const { render } = runWithFrames(sim, 20, frameDelta);
    return { sim, render };
  };

  const reference = run(() => 1 / 60);

  it.each([30, 90, 120])('gives identical physics at %i FPS as at 60 FPS', (fps) => {
    const { sim } = run(() => 1 / fps);
    expect(sim.state.stepCount).toBe(reference.sim.state.stepCount);
    expect(sim.state.load.position).toEqual(reference.sim.state.load.position);
    expect(sim.state.trolley.position).toEqual(reference.sim.state.trolley.position);
    expect(sim.state.hoist.cableLength).toEqual(reference.sim.state.hoist.cableLength);
  });

  it('gives equivalent rendered outcomes at a variable frame rate', () => {
    const rng = new SeededRandom(7);
    const { render } = run(() => 0.006 + rng.next() * 0.05);
    expect(Math.abs(render.containerPosition.x - reference.render.containerPosition.x)).toBeLessThan(0.02);
    expect(Math.abs(render.containerPosition.y - reference.render.containerPosition.y)).toBeLessThan(0.02);
    expect(Math.abs(render.containerPosition.z - reference.render.containerPosition.z)).toBeLessThan(0.02);
    expect(Math.abs(render.trolleyPosition - reference.render.trolleyPosition)).toBeLessThan(0.02);
  });

  it('rejects any timestep other than the fixed one', () => {
    const sim = makeSim();
    expect(() => sim.step(1 / 30)).toThrow();
  });
});

describe('Test B: suspended load keeps swinging after the trolley stops', () => {
  it('preserves momentum instead of following the trolley', () => {
    const sim = makeSim({ crane: getCraneGeneration(2), antiSwayLevel: 0 });
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 8 ? 1 : 0 })));
    runFor(sim, 8);
    // Run until the trolley has braked to a standstill.
    let guard = 0;
    while (!(sim.state.trolley.velocity === 0 && sim.state.trolley.brakeEngaged) && guard++ < 120 * 20) runFor(sim, sim.dt);
    expect(sim.state.trolley.velocity).toBe(0);
    const trolleyX = sim.state.trolley.position;

    const { angles } = swingAfterStop(sim, 10);
    expect(peak(angles) * RAD).toBeGreaterThan(1);
    // Trolley held by its brake while the load keeps moving.
    expect(sim.state.trolley.position).toBe(trolleyX);
    expect(Math.abs(sim.state.load.velocity.x) + Math.abs(sim.state.load.swingRateX)).toBeGreaterThan(0.01);
    // Swing decays only slowly (aerodynamic drag), it is not damped away artificially.
    const late = swingAfterStop(sim, 10).angles;
    expect(peak(late)).toBeGreaterThan(0.8 * peak(angles));
  });

  it('hangs at static equilibrium with tension equal to its weight', () => {
    const sim = makeSim();
    runFor(sim, 2);
    expect(sim.state.cable.tension).toBeCloseTo(sim.load.properties.mass * GRAVITY, -2);
    expect(Math.abs(sim.state.load.swingAngleX)).toBeLessThan(1e-6);
  });
});

describe('Test C: anti-sway reduces oscillation through trolley movement', () => {
  const trial = (level: 0 | 1 | 2 | 3 | 4) => {
    const sim = makeSim({ crane: getCraneGeneration(3), antiSwayLevel: level });
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 6 ? 1 : 0 })));
    let maxAccel = 0;
    let maxSpeed = 0;
    let trolleyMovedAfterRelease = 0;
    runFor(sim, 6);
    runFor(sim, 40, (s) => {
      // The drive's accelerations (not the instant the mechanical holding brake grabs).
      if (!s.state.trolley.brakeEngaged) maxAccel = Math.max(maxAccel, Math.abs(s.state.trolley.acceleration));
      maxSpeed = Math.max(maxSpeed, Math.abs(s.state.trolley.velocity));
      if (s.state.time > 15) trolleyMovedAfterRelease = Math.max(trolleyMovedAfterRelease, Math.abs(s.state.trolley.velocity));
    });
    const { angles } = swingAfterStop(sim, 10);
    return { residual: rms(angles), maxAccel, maxSpeed, trolleyMovedAfterRelease };
  };

  const manual = trial(0);

  it.each([1, 2, 3, 4] as const)('level %i measurably reduces residual sway', (level) => {
    const assisted = trial(level);
    expect(assisted.residual).toBeLessThan(manual.residual * (level === 1 ? 0.7 : 0.2));
  });

  it('works by moving the trolley, within the drive limits', () => {
    const cfg = getCraneGeneration(3).trolley;
    const assisted = trial(2);
    expect(manual.trolleyMovedAfterRelease).toBe(0);
    expect(assisted.trolleyMovedAfterRelease).toBeGreaterThan(0.01);
    expect(assisted.maxSpeed).toBeLessThanOrEqual(cfg.maxSpeed + 1e-9);
    expect(assisted.maxAccel).toBeLessThanOrEqual(Math.max(cfg.maxAcceleration, cfg.maxBraking) + 1e-6);
  });

  it('cannot exceed what a weak crane can physically deliver', () => {
    // Premium electronics on a legacy crane are limited by its slow drives.
    const run = (gen: number) => {
      const sim = makeSim({ crane: getCraneGeneration(gen), antiSwayLevel: 2, initialCableLength: 15 });
      sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 1.5 ? 1 : t < 3 ? -1 : 0 })));
      runFor(sim, 3);
      runFor(sim, 15);
      return rms(swingAfterStop(sim, 8).angles);
    };
    expect(run(1)).toBeGreaterThan(run(3));
  });
});

describe('Test D: container mass, dimensions and wind exposure', () => {
  const windDeflection = (grossMass: number, typeId = '40GP', directionDeg = 0) => {
    const sim = makeSim({
      container: container(grossMass, typeId),
      wind: { meanSpeed: 15, turbulence: 0, directionDeg },
      initialCableLength: 25,
    });
    runFor(sim, 60);
    const s = sim.state.load;
    return { angle: Math.hypot(s.swingAngleX, s.swingAngleZ), exposure: s.windExposure, tension: sim.state.cable.tension };
  };

  it('deflects light containers further than heavy ones in the same wind', () => {
    const light = windDeflection(5000);
    const heavy = windDeflection(30000);
    expect(light.angle).toBeGreaterThan(heavy.angle * 1.8);
  });

  it('carries tension proportional to hoisted mass', () => {
    const a = makeSim({ container: container(5000) });
    const b = makeSim({ container: container(30000) });
    runFor(a, 2);
    runFor(b, 2);
    expect(a.state.cable.tension).toBeCloseTo((11500 + 5000) * GRAVITY, -2);
    expect(b.state.cable.tension).toBeCloseTo((11500 + 30000) * GRAVITY, -2);
  });

  it('exposes more area broadside than end-on', () => {
    const broadside = windDeflection(15000, '40GP', 0);
    const endOn = windDeflection(15000, '40GP', 90);
    expect(broadside.exposure).toBeGreaterThan(endOn.exposure * 3);
    expect(broadside.angle).toBeGreaterThan(endOn.angle * 3);
  });

  it('is pushed less when smaller (20 ft vs 40 ft at equal mass)', () => {
    expect(windDeflection(15000, '40GP').angle).toBeGreaterThan(windDeflection(15000, '20GP').angle * 1.5);
  });

  it('heavy loads take longer to accelerate on a crane with limited motor force', () => {
    const timeTo = (mass: number) => {
      const sim = makeSim({ container: container(mass) });
      sim.setInputProvider(scripted(() => ({ trolleyVertical: 1 })));
      let t = 0;
      while (sim.state.trolley.velocity < 1.4 && t < 60) {
        runFor(sim, sim.dt);
        t += sim.dt;
      }
      return t;
    };
    expect(timeTo(30000)).toBeGreaterThan(timeTo(3000));
  });
});

describe('Test E: cable length changes the pendulum', () => {
  const period = (cableLength: number) => {
    const sim = makeSim({ crane: getCraneGeneration(3), initialCableLength: cableLength, antiSwayLevel: 0 });
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 1 ? 1 : 0 })));
    runFor(sim, 4);
    const { angles, times } = swingAfterStop(sim, 40);
    const crossings = zeroCrossings(times, angles);
    const n = crossings.length - 1;
    return { measured: (crossings[n] - crossings[0]) / n, expected: 2 * Math.PI * Math.sqrt(sim.state.cable.pendulumLength / GRAVITY) };
  };

  it.each([8, 20, 35])('matches 2π√(L/g) at cable length %i m', (len) => {
    const { measured, expected } = period(len);
    expect(Math.abs(measured - expected) / expected).toBeLessThan(0.03);
  });

  it('swings more slowly on a longer cable', () => {
    expect(period(35).measured).toBeGreaterThan(period(10).measured * 1.5);
  });

  it('excites swing when hoisting during travel', () => {
    const sim = makeSim();
    sim.setInputProvider(scripted((t) => ({ hoist: t < 8 ? 1 : 0 })));
    runFor(sim, 10);
    expect(sim.state.cable.length).toBeLessThan(20 - 1);
  });
});

describe('Test F: frame-time interruption', () => {
  it('survives a long frame stall without a large step or unlimited catch-up', () => {
    const sim = makeSim();
    sim.setInputProvider(scripted(manoeuvre));
    const { runner } = runWithFrames(sim, 4, () => 1 / 60);
    const before = { ...sim.state.load.velocity };
    const stepsBefore = sim.state.stepCount;
    const stall = runner.frame(5); // a 5 s hitch, e.g. a backgrounded tab
    expect(stall.clamped).toBe(true);
    expect(stall.steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
    expect(sim.state.stepCount - stepsBefore).toBe(stall.steps);
    expect(Math.abs(sim.state.load.velocity.x - before.x)).toBeLessThan(0.5);
    for (let i = 0; i < 300; i++) runner.frame(1 / 60);
    const p = sim.state.load.position;
    expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
    expect(sim.state.cable.tension).toBeLessThan(sim.load.properties.mass * GRAVITY * 2);
  });

  it('does not simulate time while paused', () => {
    const sim = makeSim();
    const { runner } = runWithFrames(sim, 1, () => 1 / 60);
    const steps = sim.state.stepCount;
    runner.pause();
    for (let i = 0; i < 600; i++) runner.frame(1 / 60);
    expect(sim.state.stepCount).toBe(steps);
    runner.resume();
    runner.frame(1 / 60);
    expect(sim.state.stepCount).toBe(steps + 2);
  });
});

describe('Test G: crane upgrades change the simulation', () => {
  const measure = (gen: number) => {
    const sim = makeSim({ crane: getCraneGeneration(gen), antiSwayLevel: 0, initialTrolleyPosition: -15 });
    let releaseAt = Infinity;
    let timeToSpeed = Infinity;
    const cfg = sim.config.trolley;
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < releaseAt ? 1 : 0 })));
    while (sim.state.trolley.velocity < cfg.maxSpeed * 0.95) runFor(sim, sim.dt);
    timeToSpeed = sim.state.time;
    runFor(sim, 3);
    const topSpeed = sim.state.trolley.velocity;
    releaseAt = sim.state.time;
    const x0 = sim.state.trolley.position;
    while (sim.state.trolley.velocity > 0) runFor(sim, sim.dt);
    const brakingDistance = sim.state.trolley.position - x0;

    // Hoist: raise with an empty-ish load for 4 s.
    const hoistSim = makeSim({ crane: getCraneGeneration(gen), container: container(4000) });
    hoistSim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(hoistSim, 6);
    const hoistSpeed = -hoistSim.state.hoist.cableVelocity;
    return { timeToSpeed, topSpeed, brakingDistance, brakingDecel: topSpeed ** 2 / (2 * brakingDistance), hoistSpeed, cfg };
  };

  const old = measure(1);
  const modern = measure(3);

  it('reaches the configured top speeds', () => {
    expect(old.topSpeed).toBeCloseTo(old.cfg.maxSpeed, 1);
    expect(modern.topSpeed).toBeCloseTo(modern.cfg.maxSpeed, 1);
    expect(modern.topSpeed).toBeGreaterThan(old.topSpeed * 2);
  });

  it('accelerates and brakes according to its configuration', () => {
    expect(old.timeToSpeed / (old.cfg.maxSpeed / old.cfg.maxAcceleration)).toBeGreaterThan(0.9);
    expect(modern.brakingDecel).toBeGreaterThan(old.brakingDecel * 2);
    expect(old.brakingDecel).toBeLessThanOrEqual(old.cfg.maxBraking * 1.05);
  });

  it('hoists faster on better equipment', () => {
    expect(old.hoistSpeed).toBeLessThanOrEqual(getCraneGeneration(1).hoist.maxRaiseSpeedEmpty + 1e-9);
    expect(modern.hoistSpeed).toBeGreaterThan(old.hoistSpeed * 2);
  });

  it('applies a new configuration live to a running simulation', () => {
    const sim = makeSim({ crane: getCraneGeneration(1), initialTrolleyPosition: -15 });
    sim.setInputProvider(scripted(() => ({ trolleyVertical: 1 })));
    runFor(sim, 12);
    expect(sim.state.trolley.velocity).toBeCloseTo(1.5, 1);
    sim.setCraneConfig(getCraneGeneration(3));
    runFor(sim, 7);
    expect(sim.state.trolley.velocity).toBeGreaterThan(3.5);
  });
});

describe('Hoist, cable constraint and safety behaviour', () => {
  const lowerToGround = (sim: CraneSimulation) => {
    sim.setInputProvider(scripted(() => ({ hoist: -1 })));
    runFor(sim, 120);
  };

  it('lands the container: the cable goes slack and slack-rope protection stops paying out', () => {
    const sim = makeSim({ initialCableLength: 38 });
    lowerToGround(sim);
    expect(sim.state.load.contact).toBe('GROUNDED');
    expect(sim.state.cable.tension).toBe(0);
    expect(sim.state.hoist.slackRope).toBe(true);
    expect(sim.state.load.position.y).toBeCloseTo(sim.container.type.dimensions.height / 2, 3);
    expect(sim.state.hoist.cableVelocity).toBe(0);
    // Slack stays bounded: detection limit plus the hoist's stopping distance.
    const h = sim.config.hoist;
    const slack = -sim.state.cable.extension;
    expect(slack).toBeLessThan(h.slackRopeLimit + h.maxLowerSpeed ** 2 / (2 * h.maxDeceleration) + 0.3);
  });

  it('lifts the container off the ground again when hoisting', () => {
    const sim = makeSim({ initialCableLength: 38 });
    lowerToGround(sim);
    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 15);
    expect(sim.state.load.contact).toBe('SUSPENDED');
    expect(sim.state.loadClearance).toBeGreaterThan(1);
  });

  it('refuses to raise a container heavier than its rated capacity', () => {
    const sim = makeSim({ crane: getCraneGeneration(1), container: container(40000), initialCableLength: 38 });
    lowerToGround(sim);
    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 20);
    expect(sim.state.hoist.overload).toBe(true);
    // The trip stops the hoist within a few tens of centimetres of lift-off.
    expect(sim.state.loadClearance).toBeLessThan(0.4);
    expect(sim.state.hoist.cableVelocity).toBe(0);
  });

  it('raises heavier loads more slowly', () => {
    const speed = (mass: number) => {
      const sim = makeSim({ container: container(mass) });
      sim.setInputProvider(scripted(() => ({ hoist: 1 })));
      runFor(sim, 8);
      return -sim.state.hoist.cableVelocity;
    };
    expect(speed(3000)).toBeGreaterThan(speed(28000) * 1.2);
  });

  it('emergency stop brakes every motion at emergency deceleration', () => {
    const sim = makeSim({ crane: getCraneGeneration(3) });
    let stop = false;
    sim.setInputProvider(scripted(() => ({ trolleyVertical: 1, hoist: 1, emergencyStop: stop })));
    runFor(sim, 8);
    const v = sim.state.trolley.velocity;
    stop = true;
    runFor(sim, 3);
    expect(sim.state.trolley.velocity).toBe(0);
    expect(sim.state.hoist.cableVelocity).toBe(0);
    expect(sim.state.trolley.motorState).toBe('EMERGENCY_STOP');
    expect(v).toBeGreaterThan(1);
  });

  it('returns to neutral when controls are released', () => {
    const sim = makeSim();
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t < 2 ? 1 : 0 })));
    runFor(sim, 2.5);
    expect(sim.state.input.trolleyVertical).toBe(0);
  });

  it('wind gusts are deterministic for a given seed', () => {
    const a = makeSim({ wind: { meanSpeed: 12, turbulence: 0.4, seed: 99 } });
    const b = makeSim({ wind: { meanSpeed: 12, turbulence: 0.4, seed: 99 } });
    runFor(a, 10);
    runFor(b, 10);
    expect(a.state.load.position).toEqual(b.state.load.position);
    expect(a.state.wind.speed).not.toBe(12);
  });

  it('wind twists a container whose cargo is off-centre', () => {
    const sim = makeSim({ container: container(15000, '40GP', 1.5), wind: { meanSpeed: 14, turbulence: 0.3 } });
    runFor(sim, 30);
    expect(Math.abs(sim.state.load.yaw)).toBeGreaterThan(0.005);
  });
});

describe('Stage 2+ scenarios (spec §28 H–L)', () => {
  it.todo('Test I: removing a lower container with cargo above is rejected (Stage 3)');
  it.todo('Test J: container placed on trailer, released, truck departs, manifest updates (Stage 5)');
  it.todo('Test K: complete ship turnaround respects dependencies and securing (Stage 6)');
  it.todo('Test L: night shift lighting and visibility (Stage 7)');
});

describe('premium crane release', () => {
  it('settles shortly after the operator releases the stick (no shaper tail)', async () => {
    const { makeSim, runFor } = await import('./helpers');
    const { getCraneGeneration } = await import('../gameplay/crane/cranePresets');
    const { NEUTRAL_INPUT } = await import('../gameplay/input/CraneInput');
    const sim = makeSim({ crane: getCraneGeneration(5), initialCableLength: 30, initialTrolleyPosition: 10 });
    let cmd = 0.8;
    sim.setInputProvider(() => ({ ...NEUTRAL_INPUT, trolleyVertical: cmd }));
    runFor(sim, 8);
    cmd = 0;
    runFor(sim, 20);
    expect(Math.abs(sim.trolley.state.velocity)).toBeLessThan(0.1);
  });
});
