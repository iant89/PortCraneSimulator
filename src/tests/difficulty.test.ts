import { describe, expect, it } from 'vitest';
import { container, makeSim, runFor } from './helpers';
import { applyExpo, DIFFICULTIES, difficultyFromUrl, getDifficulty, payNote, payStep, payTag } from '../gameplay/difficulty/Difficulty';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { ShiftLedger } from '../gameplay/career/ShiftLedger';
import { parseSave } from '../gameplay/career/SaveSystem';
import { CareerSystem, newCareer } from '../gameplay/career/CareerSystem';
import type { DifficultyId } from '../gameplay/difficulty/Difficulty';
import type { OperationsRecord } from '../gameplay/cargo/ShipOperations';

/** Steady wind deflection of a hanging 40 ft box (horizontal offset from below the trolley, m). */
const windOffset = (difficulty?: DifficultyId, crane = getCraneGeneration(1)) => {
  const sim = makeSim({ crane, difficulty, container: container(12000), wind: { meanSpeed: 15, turbulence: 0, directionDeg: 0 }, initialCableLength: 25 });
  runFor(sim, 60);
  const s = sim.state;
  return { offset: Math.hypot(s.load.position.x - s.trolley.position, s.load.position.z - s.gantry.position), windSpeed: s.wind.speed };
};

describe('Test P: difficulty levels', () => {
  it('offers easy, medium, hard and professional', () => {
    expect(DIFFICULTIES.map((d) => d.id)).toEqual(['easy', 'medium', 'hard', 'professional']);
    expect(difficultyFromUrl('?difficulty=pro')).toBe('professional');
    expect(difficultyFromUrl('?difficulty=EASY')).toBe('easy');
    expect(difficultyFromUrl('?difficulty=nope')).toBeNull();
  });

  it('hard is the unmodified simulation', () => {
    const a = makeSim({ wind: { meanSpeed: 12, turbulence: 0.3, directionDeg: 30 } });
    const b = makeSim({ wind: { meanSpeed: 12, turbulence: 0.3, directionDeg: 30 }, difficulty: 'hard' });
    const input = () => ({ trolleyHorizontal: 0, trolleyVertical: 0.7, hoist: 0.2, emergencyStop: false, spreaderLock: false, spreaderUnlock: false });
    a.setInputProvider(input);
    b.setInputProvider(input);
    runFor(a, 15);
    runFor(b, 15);
    expect(b.state.load.position).toEqual(a.state.load.position);
  });

  it('wind still blows at every level, but pushes the spreader far less on easy', () => {
    const results = Object.fromEntries((['easy', 'medium', 'hard', 'professional'] as const).map((d) => [d, windOffset(d)]));
    // Same wind field everywhere (gauges and alarms read the real wind).
    for (const d of ['easy', 'medium', 'professional'] as const) expect(results[d].windSpeed).toBeCloseTo(results.hard.windSpeed, 6);
    expect(results.hard.offset).toBeGreaterThan(0.2);
    expect(results.easy.offset).toBeGreaterThan(0.02);
    expect(results.easy.offset).toBeLessThan(results.hard.offset * 0.35);
    expect(results.medium.offset).toBeLessThan(results.hard.offset * 0.75);
    expect(results.professional.offset).toBeGreaterThan(results.hard.offset * 1.15);
  });

  it('easy damps a swing out faster than hard', () => {
    const swingAfter = (difficulty: DifficultyId) => {
      // Gen 1 with anti-sway fitted at its factory level; push the load and let it swing.
      const sim = makeSim({ difficulty, antiSwayLevel: 0 });
      sim.load.state = { ...sim.load.state, velocity: { x: 1.2, y: 0, z: 0.6 } };
      runFor(sim, 12);
      const s = sim.state;
      return Math.hypot(s.load.swingAngleX, s.load.swingAngleZ);
    };
    expect(swingAfter('easy')).toBeLessThan(swingAfter('hard') * 0.3);
  });

  it('widens or narrows the twistlock tolerance and sets an anti-sway floor', () => {
    const crane = getCraneGeneration(1);
    const easy = makeSim({ crane, difficulty: 'easy' });
    const pro = makeSim({ crane, difficulty: 'professional' });
    expect(easy.config.spreader.alignmentTolerance).toBeCloseTo(crane.spreader.alignmentTolerance * 2.5);
    expect(pro.config.spreader.alignmentTolerance).toBeCloseTo(crane.spreader.alignmentTolerance * 0.75);
    expect(easy.antiSway.params.level).toBeGreaterThanOrEqual(getDifficulty('easy').minAntiSway);
    // Upgrades (a new crane config) keep the level's assistance.
    easy.setCraneConfig(getCraneGeneration(2));
    expect(easy.config.spreader.alignmentTolerance).toBeCloseTo(getCraneGeneration(2).spreader.alignmentTolerance * 2.5);
    expect(easy.antiSway.params.level).toBeGreaterThanOrEqual(3);
    // Switching live back to hard restores the crane as fitted.
    easy.setDifficulty('hard');
    expect(easy.config.spreader.alignmentTolerance).toBeCloseTo(getCraneGeneration(2).spreader.alignmentTolerance);
    expect(easy.antiSway.params.level).toBe(getCraneGeneration(2).antiSwayLevel);
  });

  it('softens small control deflections without limiting full speed', () => {
    expect(applyExpo(1, 0.45)).toBe(1);
    expect(applyExpo(-1, 0.45)).toBe(-1);
    expect(applyExpo(0.3, 0.45)).toBeLessThan(0.3);
    expect(applyExpo(0.3, 0)).toBe(0.3);
  });

  it('scales career pay earned but never penalties, and saves the level with the career', () => {
    const move: OperationsRecord = { type: 'MOVE', containerId: 'A', direction: 'IMPORT', size: '40ft', grossMass: 20000, to: 'TRUCK', landingError: 0.09, landingSpeed: 0.6, collisions: 0 } as OperationsRecord;
    const damage: OperationsRecord = { type: 'DAMAGE', containerId: 'A', impactSpeed: 1.3, cause: 'LANDING' } as OperationsRecord;
    const career = new CareerSystem();
    expect(career.state.difficulty).toBe('medium');
    career.state.difficulty = 'professional';
    expect(career.payMultiplier).toBeCloseTo(1.45);
    career.state.difficulty = 'easy';
    expect(career.payMultiplier).toBeCloseTo(0.75);
    career.state.difficulty = 'professional';
    const plain = new ShiftLedger(3);
    const pro = new ShiftLedger(3, () => 0, undefined, { payMultiplier: () => career.payMultiplier });
    const [m0] = plain.record(move);
    const [m1] = pro.record(move);
    expect(m1.amount).toBe(Math.round(m0.amount * 1.45));
    expect(pro.record(damage)[0].amount).toBe(plain.record(damage)[0].amount);

    const save = (d: unknown) => JSON.stringify({ format: 'pcs-career', version: 1, career: { ...newCareer(), difficulty: d }, shift: null });
    expect(parseSave(save('easy'))?.career.difficulty).toBe('easy');
    expect(parseSave(save('professional'))?.career.difficulty).toBe('professional');
    // Careers saved before the four levels said 'normal': that is Medium now.
    expect(parseSave(save('normal'))?.career.difficulty).toBe('medium');
  });

  it('labels each level with how much more it pays than the level below', () => {
    expect(payStep('easy')).toBeNull();
    expect(payStep('medium')).toBe(33);
    expect(payStep('hard')).toBe(20);
    expect(payStep('professional')).toBe(21);
    expect(payNote('easy')).toBe('Base pay rate');
    expect(payNote('professional')).toBe('Pays 21% more than Hard');
    expect(payTag('medium')).toBe('+33%');
    expect(payTag('easy')).toBe('');
  });
});
