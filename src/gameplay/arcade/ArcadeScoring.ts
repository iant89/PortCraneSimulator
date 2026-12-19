import type { ArcadeConfig } from './arcadeConfig';

/** What one delivery was worth, for the popup and the round summary. */
export interface DeliveryScore {
  points: number;
  base: number;
  multiplier: number;
  speedBonus: number;
  perfect: boolean;
  hot: boolean;
  /** Seconds since the previous delivery (or the start of the round). */
  cycle: number;
  /** Seconds added to the clock. */
  timeBonus: number;
  /** Multiplier levels gained (2 on a blazing cycle). */
  levelsGained: number;
  label: string;
}

export type ScoringEvent =
  | { type: 'DELIVERY'; score: DeliveryScore }
  | { type: 'LEVEL_UP'; level: number; multiplier: number }
  | { type: 'LEVEL_DOWN'; level: number; multiplier: number }
  | { type: 'HURRY' }
  | { type: 'TIME_UP' };

/**
 * Arcade Rush scoring: a countdown clock that each delivery tops up, and a
 * multiplier ladder driven by a "heat" bar. Delivering while the bar still
 * has heat climbs a rung (two on a blazing cycle) and refills it; the bar
 * drains faster the higher you climb, and when it runs dry you drop a rung.
 */
export class ArcadeScoring {
  score = 0;
  timeLeft: number;
  /** Rung on the multiplier ladder (0 = x1). */
  level = 0;
  /** 0..1: time left to deliver before dropping a rung. */
  heat = 1;
  deliveries = 0;
  perfects = 0;
  bestLevel = 0;
  fastestCycle = Infinity;
  /** The clock runs once the player first moves the crane. */
  running = false;
  over = false;
  elapsed = 0;
  private lastDeliveryAt = 0;
  private hurried = false;
  private readonly events: ScoringEvent[] = [];

  constructor(private readonly cfg: ArcadeConfig) {
    this.timeLeft = cfg.round.startTime;
  }

  get multiplier(): number {
    const l = this.cfg.multiplier.ladder;
    return l[Math.min(this.level, l.length - 1)];
  }

  get maxLevel(): number {
    return this.cfg.multiplier.ladder.length - 1;
  }

  /** Seconds the heat bar lasts from full at the current rung. */
  get window(): number {
    const m = this.cfg.multiplier;
    return Math.max(m.windowMin, m.windowStart - this.level * m.windowPerLevel);
  }

  start(): void {
    if (this.running || this.over) return;
    this.running = true;
  }

  step(dt: number): void {
    if (!this.running || this.over) return;
    this.elapsed += dt;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (!this.hurried && this.timeLeft <= 10) {
      this.hurried = true;
      this.events.push({ type: 'HURRY' });
    }
    if (this.timeLeft > 10) this.hurried = false;
    if (this.timeLeft <= 0) {
      this.over = true;
      this.events.push({ type: 'TIME_UP' });
      return;
    }
    if (this.heat > 0) {
      this.heat = Math.max(0, this.heat - dt / this.window);
      if (this.heat === 0 && this.level > 0) {
        this.level--;
        this.heat = this.cfg.multiplier.dropRecovery;
        this.events.push({ type: 'LEVEL_DOWN', level: this.level, multiplier: this.multiplier });
      }
    }
  }

  /** A container locked on: a little heat to keep the chain alive while it travels. */
  grabbed(): void {
    if (this.over) return;
    this.start();
    if (this.heat > 0) this.heat = Math.min(1, this.heat + this.cfg.multiplier.grabRefill);
  }

  delivered(opts: { perfect: boolean; hot: boolean }): DeliveryScore {
    const c = this.cfg;
    this.start();
    const cycle = this.elapsed - this.lastDeliveryAt;
    this.lastDeliveryAt = this.elapsed;
    this.fastestCycle = Math.min(this.fastestCycle, cycle);
    // Climb while the bar is alive; a blazing cycle climbs two rungs.
    const blazing = cycle <= c.score.blazingCycle;
    const levelsGained = this.heat > 0 ? Math.min(this.maxLevel - this.level, blazing ? 2 : 1) : 0;
    this.level += levelsGained;
    this.bestLevel = Math.max(this.bestLevel, this.level);
    this.heat = 1;
    const multiplier = this.multiplier;
    const speedBonus = Math.max(0, Math.round((c.score.speedBonusWindow - cycle) * c.score.speedBonusPerSecond));
    let points = (c.score.base + speedBonus) * multiplier;
    if (opts.perfect) points *= 1 + c.score.perfectBonus;
    if (opts.hot) points *= c.score.hotMultiplier;
    points = Math.round(points / 10) * 10;
    const timeBonus = c.round.timePerBox + (opts.perfect ? c.round.timePerfect : 0) + (opts.hot ? c.round.timeHot : 0);
    this.timeLeft = Math.min(c.round.maxTime, this.timeLeft + timeBonus);
    this.score += points;
    this.deliveries++;
    if (opts.perfect) this.perfects++;
    const label = opts.hot ? 'HOT BOX!' : opts.perfect ? 'PERFECT!' : blazing ? 'BLAZING!' : cycle <= 8 ? 'FAST!' : 'NICE';
    const score: DeliveryScore = { points, base: c.score.base, multiplier, speedBonus, perfect: opts.perfect, hot: opts.hot, cycle, timeBonus, levelsGained, label };
    this.events.push({ type: 'DELIVERY', score });
    if (levelsGained > 0) this.events.push({ type: 'LEVEL_UP', level: this.level, multiplier });
    return score;
  }

  /** A whole row emptied: a bonus at the current multiplier and some time. */
  rowCleared(): number {
    if (this.over) return 0;
    const bonus = this.cfg.score.rowBonus * this.multiplier;
    this.score += bonus;
    this.timeLeft = Math.min(this.cfg.round.maxTime, this.timeLeft + this.cfg.round.timeRow);
    this.heat = 1;
    return bonus;
  }

  drainEvents(): ScoringEvent[] {
    return this.events.splice(0, this.events.length);
  }
}
