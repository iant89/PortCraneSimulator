import { describe, expect, it } from 'vitest';
import { CraneSimulation, type ContainerPlacement } from '../gameplay/simulation/CraneSimulation';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { GRAVITY } from '../engine/simulation/constants';
import {
  canTransition,
  ContainerLifecycle,
  CONTAINER_LIFECYCLE_STATES,
  CONTAINER_TRANSITIONS,
  InvalidTransitionError,
} from '../gameplay/cargo/ContainerLifecycle';
import { computeAlignment } from '../gameplay/spreader/SpreaderSystem';
import { container, runFor, scripted } from './helpers';
import type { CraneInput } from '../gameplay/input/CraneInput';
import type { SpreaderEvent } from '../gameplay/spreader/SpreaderSystem';

/** A container resting on the ground under the trolley, with the empty spreader a few metres above it. */
const groundSim = (placement: Partial<ContainerPlacement> = {}, generation = 1, mass = 25000) =>
  new CraneSimulation({
    crane: getCraneGeneration(generation),
    container: container(mass),
    initialTrolleyPosition: 0,
    // Spreader 6 m below the sheaves, whatever the crane's lift height.
    initialCableLength: getCraneGeneration(generation).structure.suspensionHeight - 6,
    containerPlacement: { x: 0, z: 0, ...placement },
  });

/** Pulse a one-shot request for a single physics step, then hold `rest`. */
const pulse = (sim: CraneSimulation, request: Partial<CraneInput>, rest: Partial<CraneInput> = {}) => {
  let sent = false;
  sim.setInputProvider(
    scripted(() => {
      if (sent) return rest;
      sent = true;
      return { ...rest, ...request };
    }),
  );
};

const collect = (sim: CraneSimulation, seconds: number): SpreaderEvent[] => {
  const events: SpreaderEvent[] = [];
  runFor(sim, seconds, (s) => events.push(...s.drainEvents()));
  return events;
};

const land = (sim: CraneSimulation) => {
  sim.setInputProvider(scripted(() => ({ hoist: -1 })));
  return collect(sim, 20);
};

const lockAndWait = (sim: CraneSimulation) => {
  pulse(sim, { spreaderLock: true });
  return collect(sim, sim.config.spreader.twistlockTime + 0.5);
};

describe('container lifecycle state machine (spec §32.1)', () => {
  it('defines transitions for every canonical state and nothing else', () => {
    expect(CONTAINER_LIFECYCLE_STATES).toHaveLength(16);
    for (const s of CONTAINER_LIFECYCLE_STATES) {
      expect(CONTAINER_TRANSITIONS[s]).toBeDefined();
      for (const to of CONTAINER_TRANSITIONS[s]) expect(CONTAINER_LIFECYCLE_STATES).toContain(to);
    }
  });

  it('validates every transition', () => {
    const c = new ContainerLifecycle('SECURED');
    expect(() => c.transition('HOOKING')).toThrow(InvalidTransitionError);
    c.transition('UNLASHING');
    c.transition('CLEARED');
    expect(c.record.lashing).toBe('UNLASHED');
    expect(c.tryTransition('PLACED')).toBe(false);
    expect(c.state).toBe('CLEARED');
  });

  it('keeps placement and spreader release separate', () => {
    expect(canTransition('IN_TRANSIT', 'PLACED')).toBe(true);
    expect(canTransition('IN_TRANSIT', 'RELEASED')).toBe(false);
    expect(canTransition('PLACED', 'RELEASED')).toBe(true);
  });
});

describe('spreader alignment geometry', () => {
  it('measures corner error from offset and twist', () => {
    const cfg = getCraneGeneration(1).spreader;
    const dims = { length: 12.192, width: 2.438 };
    expect(computeAlignment(cfg, { x: 0, z: 0 }, 0, { x: 0, z: 0 }, 0, dims).cornerError).toBeCloseTo(0, 6);
    expect(computeAlignment(cfg, { x: 0.1, z: 0 }, 0, { x: 0, z: 0 }, 0, dims).cornerError).toBeCloseTo(0.1, 6);
    // A 1° twist moves the corners of a 40 ft frame by roughly half-length × angle.
    const twisted = computeAlignment(cfg, { x: 0, z: 0 }, Math.PI / 180, { x: 0, z: 0 }, 0, dims);
    expect(twisted.cornerError).toBeGreaterThan(0.1);
    // End-for-end is the same fit.
    expect(computeAlignment(cfg, { x: 0, z: 0 }, Math.PI, { x: 0, z: 0 }, 0, dims).cornerError).toBeCloseTo(0, 6);
  });
});

describe('spreader operation (spec §6)', () => {
  it('lands on the container roof, locks after the twistlock time and lifts the container', () => {
    const sim = groundSim();
    const events = land(sim);
    expect(events.some((e) => e.type === 'LANDED')).toBe(true);
    expect(sim.state.spreader.landed).toBe(true);
    expect(sim.state.spreader.alignment?.withinTolerance).toBe(true);

    pulse(sim, { spreaderLock: true });
    runFor(sim, 1);
    expect(sim.state.spreader.twistlockState).toBe('LOCKING');
    expect(sim.state.container.record.state).toBe('HOOKING');
    runFor(sim, sim.config.spreader.twistlockTime);
    expect(sim.state.spreader.twistlockState).toBe('LOCKED');
    expect(sim.state.container.record.state).toBe('HOOKED');
    expect(sim.state.container.record.spreader).toBe('CONNECTED');

    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 15);
    expect(sim.state.container.record.state).toBe('SUSPENDED');
    expect(sim.state.container.position.y).toBeGreaterThan(sim.container.type.dimensions.height / 2 + 1);
    sim.setInputProvider(scripted(() => ({})));
    runFor(sim, 5);
    const weight = (sim.config.structure.spreaderMass + sim.container.grossMass) * GRAVITY;
    expect(sim.state.cable.tension).toBeCloseTo(weight, -4);
  });

  it('never lifts a container without twistlock engagement', () => {
    const sim = groundSim();
    land(sim);
    const before = { ...sim.state.container.position };
    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 15);
    expect(sim.state.container.position).toEqual(before);
    expect(sim.state.container.record.state).toBe('CLEARED');
    expect(sim.state.loadClearance).toBeGreaterThan(3);
    expect(sim.state.hoist.measuredPayload).toBeLessThan(500);
  });

  it('Test H: refuses to lock onto a container that is still lashed', () => {
    const sim = groundSim({ state: 'SECURED' });
    land(sim);
    const events = lockAndWait(sim);
    expect(events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'NOT_CLEARED' });
    expect(sim.state.spreader.twistlockState).toBe('UNLOCKED');
    expect(sim.state.container.record.state).toBe('SECURED');

    expect(sim.clearLashings()).toBe(true);
    lockAndWait(sim);
    expect(sim.state.spreader.twistlockState).toBe('LOCKED');
  });

  it('refuses to lock in the air', () => {
    const sim = groundSim();
    const events = lockAndWait(sim);
    expect(events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'NOT_LANDED' });
  });

  it('refuses to lock when misaligned beyond what the guides absorb', () => {
    const sim = groundSim({ x: 0.3 }, 1);
    land(sim);
    expect(sim.state.spreader.landed).toBe(true);
    const events = lockAndWait(sim);
    expect(events).toContainEqual({ type: 'LOCK_REFUSED', reason: 'MISALIGNED' });
  });

  it('flipper-equipped spreaders seat themselves onto a near miss', () => {
    const sim = groundSim({ x: 0.2 }, 3);
    land(sim);
    runFor(sim, 3);
    expect(sim.state.spreader.alignment!.cornerError).toBeLessThan(sim.config.spreader.alignmentTolerance);
    lockAndWait(sim);
    expect(sim.state.spreader.twistlockState).toBe('LOCKED');
  });

  it('inhibits hoisting while the twistlocks turn', () => {
    const sim = groundSim();
    land(sim);
    pulse(sim, { spreaderLock: true }, { hoist: 1 });
    runFor(sim, 1);
    expect(sim.state.spreader.twistlockState).toBe('LOCKING');
    expect(sim.state.spreader.hoistInhibited).toBe(true);
    expect(sim.state.hoist.cableVelocity).toBeGreaterThanOrEqual(0);
    expect(sim.state.spreader.landed).toBe(true);
  });

  it('cannot release under load; placement and release are separate operations', () => {
    const sim = groundSim();
    land(sim);
    lockAndWait(sim);
    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 10);

    pulse(sim, { spreaderUnlock: true });
    let events = collect(sim, 1);
    expect(events).toContainEqual({ type: 'UNLOCK_REFUSED', reason: 'UNDER_LOAD' });
    expect(sim.state.spreader.twistlockState).toBe('LOCKED');

    // Move toward the dock and set the container down: PLACED, still connected.
    const t0 = sim.state.time;
    sim.setInputProvider(scripted((t) => ({ trolleyVertical: t - t0 < 20 ? -0.6 : 0 })));
    runFor(sim, 4);
    expect(sim.state.container.record.state).toBe('IN_TRANSIT');
    runFor(sim, 40);
    sim.setInputProvider(scripted(() => ({ hoist: -1 })));
    events = collect(sim, 30);
    expect(events.some((e) => e.type === 'PLACED')).toBe(true);
    expect(sim.state.container.record.state).toBe('PLACED');
    expect(sim.state.container.record.spreader).toBe('CONNECTED');
    const placedAt = { ...sim.state.container.position };

    pulse(sim, { spreaderUnlock: true });
    events = collect(sim, sim.config.spreader.twistlockTime + 0.5);
    expect(events.some((e) => e.type === 'UNLOCKED')).toBe(true);
    expect(sim.state.container.record.state).toBe('RELEASED');

    sim.setInputProvider(scripted(() => ({ hoist: 1 })));
    runFor(sim, 10);
    expect(sim.state.container.position.x).toBeCloseTo(placedAt.x, 6);
    expect(sim.state.container.position.y).toBeCloseTo(placedAt.y, 6);
    // Clearance is measured to whatever is below: here the released container roof.
    expect(sim.state.loadClearance + sim.state.supportHeight).toBeGreaterThan(3);
  });

  it('connects without teleporting the container', () => {
    const sim = groundSim();
    land(sim);
    const before = sim.snapshot();
    lockAndWait(sim);
    const after = sim.snapshot();
    expect(Math.hypot(after.containerPosition.x - before.containerPosition.x, after.containerPosition.y - before.containerPosition.y)).toBeLessThan(0.02);
    expect(Math.abs(after.spreaderPosition.y - before.spreaderPosition.y)).toBeLessThan(0.02);
  });

  it('records a hard landing as damage', () => {
    const sim = new CraneSimulation({ crane: getCraneGeneration(5), container: container(), initialTrolleyPosition: 0, initialCableLength: 30 });
    sim.setInputProvider(scripted(() => ({ hoist: -1 })));
    runFor(sim, 40);
    expect(sim.state.container.record.state).toBe('PLACED');
    expect(sim.state.container.record.damage.worstImpactSpeed).toBeGreaterThan(0);
  });
});
