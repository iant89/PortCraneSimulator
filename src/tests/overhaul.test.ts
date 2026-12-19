import { describe, expect, it } from 'vitest';
import { AxisInterlock } from '../gameplay/input/AxisInterlock';
import { CareerSystem, FINE_IGNORE_GRACE_MS, newCareer } from '../gameplay/career/CareerSystem';
import { MemoryStorage, SAVE_KEY, SaveSystem } from '../gameplay/career/SaveSystem';
import { signedUsd, usd } from '../gameplay/career/money';

 describe('requested overhaul rules', () => {
  it('formats USD with the nine-digit, comma-grouped mask', () => {
    expect(usd(0)).toBe('$000,000,000');
    expect(usd(1250000)).toBe('$001,250,000');
    expect(usd(-42)).toBe('-$000,000,042');
    expect(signedUsd(42)).toBe('+$000,000,042');
    expect(signedUsd(-42)).toBe('-$000,000,042');
  });

  it('pays or ignores a fine once, then escalates and marks the record once', () => {
    const career = new CareerSystem();
    career.state.balance = 100000;
    const paid = career.issueFine({ violationId: 1, kind: 'IGNORED_STOP', reason: 'STOP signal ignored', amount: 1000, containerId: null }, 1000);
    expect(career.balance).toBe(100000);
    career.payFine(paid.id, 2000);
    expect(career.balance).toBe(99000);
    expect(career.state.careerRecord.permanentMarks).toBe(0);

    const ignored = career.issueFine({ violationId: 2, kind: 'LOAD_OVER_CREW', reason: 'Load moved over crew', amount: 2000, containerId: null }, 3000);
    career.ignoreFine(ignored.id, 4000);
    expect(career.state.fines.find((f) => f.id === ignored.id)?.dueAt).toBe(4000 + FINE_IGNORE_GRACE_MS);
    expect(career.updateFines(4000 + FINE_IGNORE_GRACE_MS - 1)).toEqual([]);
    const due = career.updateFines(4000 + FINE_IGNORE_GRACE_MS);
    expect(due).toHaveLength(1);
    expect(due[0].amount).toBe(6000);
    expect(career.balance).toBe(93000);
    expect(career.state.careerRecord.permanentMarks).toBe(1);
    expect(career.payMultiplier).toBeCloseTo(0.98);
    expect(career.updateFines(4000 + FINE_IGNORE_GRACE_MS * 2)).toEqual([]);
    expect(career.balance).toBe(93000);
  });

  it('restores the newest save after reload and selects a remaining save after deletion', () => {
    const storage = new MemoryStorage();
    const saves = new SaveSystem(storage);
    const older = newCareer(new Date('2024-01-01T00:00:00Z'));
    const newer = newCareer(new Date('2024-02-01T00:00:00Z'));
    older.name = 'Older';
    newer.name = 'Newer';
    const olderId = saves.create(older);
    const newerId = saves.create(newer);
    expect(saves.list().map((s) => s.id)).toEqual([newerId, olderId]);

    const reloaded = new SaveSystem(storage);
    expect(reloaded.list()).toHaveLength(2);
    expect(reloaded.load()?.career.name).toBe('Newer');
    expect(reloaded.delete(newerId)).toBe(true);
    expect(reloaded.load()?.career.name).toBe('Older');
    expect(reloaded.delete(olderId)).toBe(true);
    expect(reloaded.list()).toEqual([]);
    expect(reloaded.load()).toBeNull();
  });

  it('migrates legacy ship counters and ignored-fine timers', () => {
    const legacy = newCareer(new Date('2024-01-01T00:00:00Z'));
    legacy.stats.turnarounds = 4;
    const raw = JSON.parse(JSON.stringify(legacy));
    delete raw.stats.shipsCompleted;
    expect(new CareerSystem(raw).state.stats.shipsCompleted).toBe(4);

    const storage = new MemoryStorage();
    storage.setItem(SAVE_KEY, JSON.stringify({ format: 'pcs-career', version: 1, career: raw, shift: null }));
    expect(new SaveSystem(storage).list()[0].career.stats.shipsCompleted).toBe(4);

    const career = new CareerSystem();
    const fine = career.issueFine({ violationId: 9, kind: 'SAFETY', reason: 'Legacy ignored ticket', amount: 1000, containerId: null }, 1000);
    career.ignoreFine(fine.id, 2000);
    fine.dueAt = null;
    expect(career.updateFines(2000 + FINE_IGNORE_GRACE_MS)[0].amount).toBe(3000);
  });

  it('keeps trolley and gantry mutually exclusive until both directions are neutral', () => {
    const interlock = new AxisInterlock();
    expect(interlock.apply(1, 1)).toMatchObject({ trolleyVertical: 1, trolleyHorizontal: 0, axis: 'trolley' });
    expect(interlock.apply(0, 1)).toMatchObject({ trolleyVertical: 0, trolleyHorizontal: 0, axis: 'trolley' });
    expect(interlock.apply(0, 0).axis).toBeNull();
    expect(interlock.apply(0, 1)).toMatchObject({ trolleyVertical: 0, trolleyHorizontal: 1, axis: 'gantry' });
    expect(interlock.apply(1, 0)).toMatchObject({ trolleyVertical: 0, trolleyHorizontal: 0, axis: 'gantry' });
  });
});
