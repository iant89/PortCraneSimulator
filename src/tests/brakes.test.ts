/**
 * Ship-to-shore crane types and standard brakes: every crane has
 * spring-applied holding brakes on the hoist, trolley and gantry, and a hoist
 * emergency (drum) brake. The catalogue offers articulated-boom, raised-boom,
 * Super Post-Panamax and Megamax cranes; old saves keep their cranes.
 */
import { describe, expect, it } from 'vitest';
import { container, makeSim, runFor, scripted } from './helpers';
import { CRANE_PRESETS, getCraneGeneration } from '../gameplay/crane/cranePresets';
import { designOf, holdingBrakeOf, hoistHoldingBrakeOf, validateCraneConfig } from '../gameplay/crane/CraneConfig';
import { LinearDrive } from '../gameplay/crane/LinearDrive';
import { HoistDrive } from '../gameplay/crane/HoistDrive';
import { buildCraneConfig, canonicalCraneId, CRANE_MODELS, STARTING_CRANE } from '../gameplay/career/CraneCatalogue';
import { sanitizeCareer } from '../gameplay/career/SaveSystem';
import { newCareer } from '../gameplay/career/CareerSystem';

const DT = 1 / 120;

describe('STS crane types', () => {
  it('offers articulated-boom, raised-boom, Super Post-Panamax and Megamax cranes in order of size', () => {
    const designs = CRANE_PRESETS.map(designOf);
    expect(designs.map((d) => d.boomConfig)).toEqual(['articulated', 'raised', 'raised', 'raised', 'raised']);
    expect(designs.map((d) => d.sizeClass)).toEqual(['panamax', 'post-panamax', 'super-post-panamax', 'megamax', 'megamax']);
    for (let i = 1; i < CRANE_PRESETS.length; i++) {
      const [a, b] = [CRANE_PRESETS[i - 1], CRANE_PRESETS[i]];
      // Bigger classes reach further across the ship and lift higher.
      expect(b.trolley.travelMax).toBeGreaterThan(a.trolley.travelMax);
      expect(b.structure.suspensionHeight).toBeGreaterThanOrEqual(a.structure.suspensionHeight);
      expect(designOf(b).rowsOutreach).toBeGreaterThan(designOf(a).rowsOutreach);
    }
    expect(CRANE_MODELS.map((m) => m.craneId)).toEqual(CRANE_PRESETS.map((c) => c.id));
    expect(STARTING_CRANE).toBe('sts-articulated-panamax');
  });

  it('every type still reaches the bottom of the deepest hold and clears the deck stacks', () => {
    for (const c of CRANE_PRESETS) {
      expect(validateCraneConfig(c)).toEqual([]);
      // Lowest spreader reach below the quay (hold floors sit about 12 m down).
      expect(c.structure.suspensionHeight - c.hoist.maxCableLength).toBeLessThan(-12);
      // Trolley reaches past the outboard row of the widest ship (≈ x 48).
      expect(c.trolley.travelMax).toBeGreaterThan(50);
    }
  });

  it('moves old saves onto the new crane types, upgrades and all', () => {
    const old = { ...newCareer(), activeCraneId: 'gen3-modern', cranes: [
      { craneId: 'gen1-legacy-mechanical', upgrades: { motors: 2 }, acquiredAt: '2026-01-01' },
      { craneId: 'gen3-modern', upgrades: { braking: 1 }, acquiredAt: '2026-02-01' },
    ] };
    const s = sanitizeCareer(JSON.parse(JSON.stringify(old)))!;
    expect(s.cranes.map((c) => c.craneId)).toEqual(['sts-articulated-panamax', 'sts-super-post-panamax']);
    expect(s.cranes[0].upgrades).toEqual({ motors: 2 });
    expect(s.activeCraneId).toBe('sts-super-post-panamax');
    expect(canonicalCraneId('sts-megamax-24')).toBe('sts-megamax-24');
  });
});

describe('holding brakes on the travel drives', () => {
  const trolley = () => {
    const cfg = getCraneGeneration(3).trolley;
    return { cfg, drive: new LinearDrive(cfg, 0) };
  };

  it('waits for the brake to open before moving, and sets it once stopped', () => {
    const { cfg, drive } = trolley();
    const brake = holdingBrakeOf(cfg);
    let t = 0;
    while (drive.state.velocity === 0 && t < 2) {
      drive.step({ dt: DT, velocityReference: 2, externalForce: 0, emergencyStop: false });
      t += DT;
    }
    // Held for the release time (no rollback, no lurch), then away.
    expect(t).toBeGreaterThanOrEqual(brake.releaseTime);
    expect(t).toBeLessThan(brake.releaseTime + 0.1);
    expect(drive.state.brake).toBe('RELEASED');
    for (let i = 0; i < 240; i++) drive.step({ dt: DT, velocityReference: 2, externalForce: 0, emergencyStop: false });
    for (let i = 0; i < 1200 && drive.state.brake !== 'SET'; i++) drive.step({ dt: DT, velocityReference: 0, externalForce: 0, emergencyStop: false });
    expect(drive.state.velocity).toBe(0);
    expect(drive.state.brake).toBe('SET');
    expect(drive.state.brakeEngaged).toBe(true);
  });

  it('holds against a pull it can take and slips under one it cannot', () => {
    const { cfg, drive } = trolley();
    const brake = holdingBrakeOf(cfg);
    for (let i = 0; i < 120; i++) drive.step({ dt: DT, velocityReference: 0, externalForce: brake.force * 0.9, emergencyStop: false });
    expect(drive.state.position).toBe(0);
    expect(drive.state.brakeSlipping).toBe(false);
    for (let i = 0; i < 120; i++) drive.step({ dt: DT, velocityReference: 0, externalForce: brake.force * 1.5, emergencyStop: false });
    expect(drive.state.position).toBeGreaterThan(0.05);
    expect(drive.state.brakeSlipping).toBe(true);
  });

  it('an emergency stop coasts while the brake sets, then stops on the brake', () => {
    const { cfg, drive } = trolley();
    for (let i = 0; i < 1200; i++) drive.step({ dt: DT, velocityReference: cfg.maxSpeed, externalForce: 0, emergencyStop: false });
    const v0 = drive.state.velocity;
    const brake = holdingBrakeOf(cfg);
    let t = 0;
    let coast = 0;
    while (drive.state.velocity > 0 && t < 10) {
      drive.step({ dt: DT, velocityReference: cfg.maxSpeed, externalForce: 0, emergencyStop: true });
      t += DT;
      if (drive.state.velocity >= v0 - 1e-9) coast = t;
    }
    expect(coast).toBeGreaterThanOrEqual(brake.setTime - DT * 1.5);
    expect(coast).toBeLessThan(brake.setTime + DT * 2);
    // Then no harder than the emergency braking rating.
    expect(t).toBeGreaterThanOrEqual(brake.setTime + v0 / cfg.emergencyBraking - DT * 3);
    expect(drive.state.motorState).toBe('EMERGENCY_STOP');
    expect(drive.state.brakeEngaged).toBe(true);
  });

  it('a quick reversal does not slam the brake on', () => {
    const { drive } = trolley();
    for (let i = 0; i < 240; i++) drive.step({ dt: DT, velocityReference: 1, externalForce: 0, emergencyStop: false });
    let gripped = false;
    for (let i = 0; i < 240; i++) {
      drive.step({ dt: DT, velocityReference: i < 1 ? 0 : -1, externalForce: 0, emergencyStop: false });
      if (drive.state.brakeEngaged && drive.state.velocity !== 0) gripped = true;
    }
    expect(gripped).toBe(false);
    expect(drive.state.velocity).toBeLessThan(0);
  });
});

describe('hoist holding and emergency brakes', () => {
  const crane = getCraneGeneration(3);
  const sm = crane.structure.spreaderMass;
  const weight = (25000 + sm) * 9.81;
  const hoist = () => new HoistDrive(crane.hoist, 30);
  const step = (h: HoistDrive, command: number, tension = weight, emergencyStop = false) =>
    h.step({ dt: DT, command, emergencyStop, cableTension: tension, slackLength: 0, spreaderMass: sm });

  it('holds the rated load at rest and is rated well above it', () => {
    const h = hoist();
    for (let i = 0; i < 240; i++) step(h, 0);
    expect(h.state.cableLength).toBe(30);
    expect(h.state.brake).toBe('SET');
    expect(hoistHoldingBrakeOf(crane.hoist, sm).force).toBeGreaterThan((crane.hoist.ratedCapacity + sm) * 9.81 * 1.5);
  });

  it('slips under a load beyond the holding brake, and the drum brake catches it', () => {
    const h = hoist();
    const over = hoistHoldingBrakeOf(crane.hoist, sm).force * 1.3;
    let slipped = false;
    for (let i = 0; i < 360; i++) {
      step(h, 0, over);
      slipped ||= h.state.brakeSlipping;
    }
    expect(slipped).toBe(true);
    expect(h.state.emergencyBrake).toBe('SET');
    expect(h.state.emergencyBrakeTrip).toBe('BRAKE_SLIP');
    // Both brakes together stop it and hold it.
    for (let i = 0; i < 600 && h.state.cableVelocity !== 0; i++) step(h, 0, over);
    expect(h.state.cableVelocity).toBe(0);
    const len = h.state.cableLength;
    for (let i = 0; i < 120; i++) step(h, 0, over);
    expect(h.state.cableLength).toBeCloseTo(len, 6);
  });

  it('an emergency stop sets the drum brake, which stays set until the stop is released and the lever is neutral', () => {
    const h = hoist();
    for (let i = 0; i < 600; i++) step(h, -1);
    expect(h.state.cableVelocity).toBeGreaterThan(0.5);
    for (let i = 0; i < 600; i++) step(h, 0, weight, true);
    expect(h.state.cableVelocity).toBe(0);
    expect(h.state.emergencyBrake).toBe('SET');
    expect(h.state.emergencyBrakeTrip).toBe('EMERGENCY_STOP');
    // Lever still pushed after the stop is released: stays braked.
    for (let i = 0; i < 60; i++) step(h, -1);
    expect(h.state.cableVelocity).toBe(0);
    for (let i = 0; i < 2; i++) step(h, 0);
    expect(h.state.emergencyBrake).toBe('OPEN');
    for (let i = 0; i < 240; i++) step(h, -1);
    expect(h.state.cableVelocity).toBeGreaterThan(0.3);
  });

  it('the whole crane stops and holds on an emergency stop', () => {
    const sim = makeSim({ crane: getCraneGeneration(2), container: container(30000), initialCableLength: 20 });
    let stop = false;
    sim.setInputProvider(scripted(() => ({ trolleyVertical: 1, hoist: -1, emergencyStop: stop })));
    runFor(sim, 4);
    stop = true;
    runFor(sim, 5);
    const s = sim.state;
    expect(s.trolley.velocity).toBe(0);
    expect(s.hoist.cableVelocity).toBe(0);
    expect(s.trolley.brakeEngaged && s.hoist.brakeEngaged).toBe(true);
    expect(s.hoist.emergencyBrake).toBe('SET');
  });

  it('every crane type comes with brakes, and brake upgrades make them set faster and grip harder', () => {
    for (const m of CRANE_MODELS) {
      const base = buildCraneConfig(m.craneId);
      expect(base.trolley.holdingBrake && base.gantry.holdingBrake && base.hoist.holdingBrake && base.hoist.emergencyBrake).toBeTruthy();
      const up = buildCraneConfig(m.craneId, { braking: 3 });
      expect(up.trolley.holdingBrake!.setTime).toBeLessThan(base.trolley.holdingBrake!.setTime);
      expect(up.hoist.holdingBrake!.force).toBeGreaterThan(base.hoist.holdingBrake!.force);
      expect(up.hoist.emergencyBrake!.setTime).toBeLessThan(base.hoist.emergencyBrake!.setTime);
    }
  });
});
