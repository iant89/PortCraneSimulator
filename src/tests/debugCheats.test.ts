import { describe, expect, it } from 'vitest';
import { CareerSystem, newCareer } from '../gameplay/career/CareerSystem';
import { CRANE_MODELS, UPGRADES } from '../gameplay/career/CraneCatalogue';
import { parseSave } from '../gameplay/career/SaveSystem';
import { sanitizeDebug } from '../engine/debug/debugSettings';

describe('debug and cheats', () => {
  it('adds money without touching earnings stats and flags the career', () => {
    const c = new CareerSystem(newCareer());
    const before = c.balance;
    c.cheatAddMoney(100_000);
    expect(c.balance).toBe(before + 100_000);
    expect(c.state.stats.totalEarnings).toBe(0);
    expect(c.state.cheated).toBe(true);
  });

  it('unlocks every crane and fits every upgrade', () => {
    const c = new CareerSystem(newCareer());
    c.cheatUnlockCranes();
    expect(c.state.cranes).toHaveLength(CRANE_MODELS.length);
    c.cheatMaxUpgrades();
    for (const u of UPGRADES) expect(c.fittedTier(c.state.activeCraneId, u.id)).toBe(u.tiers.length);
    expect(() => c.craneConfig()).not.toThrow();
    c.cheatClearUpgrades();
    expect(c.owned(c.state.activeCraneId)!.upgrades).toEqual({});
  });

  it('keeps the cheated flag through a save round trip', () => {
    const c = new CareerSystem(newCareer());
    c.cheatAddMoney(5);
    const back = parseSave(JSON.stringify({ format: 'pcs-career', version: 1, career: c.state, shift: null }));
    expect(back?.career.cheated).toBe(true);
    expect(parseSave(JSON.stringify({ format: 'pcs-career', version: 1, career: newCareer(), shift: null }))?.career.cheated).toBeUndefined();
  });

  it('sanitises stored debug settings', () => {
    expect(sanitizeDebug({ timeScale: 99, showStats: true })).toEqual({ showStats: true, timeScale: 4, exposeRuntime: false });
    expect(sanitizeDebug('junk').timeScale).toBe(1);
  });
});
