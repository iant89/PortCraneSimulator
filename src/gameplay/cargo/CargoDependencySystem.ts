import { lengthUnits, type ContainerTypeSpec } from './ContainerTypes';
import { halvesOf, type HalfIndex, type Stowage, type StowedUnit } from './Stowage';
import { formatSlot, sameSlot, type SlotRef, type VesselGeometry } from './Vessel';

/**
 * Cargo dependency system (spec §12, §27 CargoDependencySystem).
 *
 * Builds the dependency graph from the bay plan: a container cannot leave
 * the ship while anything stands on it, a hold container cannot leave while
 * its hatch cover is closed, and a hatch cover cannot open while deck cargo
 * stands on it. Loading is validated against the same plan: assigned
 * position, dimensions, weight, supporting containers, stack height,
 * structure and reefer power.
 */

export type DischargeBlocker = { kind: 'CONTAINER'; containerId: string } | { kind: 'HATCH'; bayIndex: number };

export type LoadingViolationCode =
  | 'ASSIGNED_POSITION'
  | 'OUT_OF_BOUNDS'
  | 'DIMENSIONS'
  | 'OCCUPIED'
  | 'UNSUPPORTED'
  | 'STRUCTURAL'
  | 'STACK_HEIGHT'
  | 'STACK_WEIGHT'
  | 'OVERWEIGHT'
  | 'HATCH_CLOSED'
  | 'HATCH_OPEN'
  | 'NO_REEFER_SOCKET'
  | 'LASHING_INCOMPLETE';

export interface LoadingViolation {
  code: LoadingViolationCode;
  message: string;
}

export interface LoadCandidate {
  containerId: string;
  type: ContainerTypeSpec;
  grossMass: number;
}

export interface LoadingCheckOptions {
  /** The slot the stowage plan assigned to this container, if any. */
  assignedSlot?: SlotRef | null;
}

export class CargoDependencySystem {
  /** Hatch covers that are open, by bay index. */
  readonly openHatches = new Set<number>();
  /**
   * Lashing hook (Stage 4): why a container cannot yet carry another on this
   * cell half (its top lashings are not fitted), or null.
   */
  lashingBlock: ((belowId: string, half: HalfIndex) => string | null) | null = null;

  constructor(
    readonly geometry: VesselGeometry,
    readonly stowage: Stowage,
  ) {}

  hatchOpen(bayIndex: number): boolean {
    return this.openHatches.has(bayIndex);
  }

  // ---------------------------------------------------------------------------
  // Unloading (spec §12.1–12.3)
  // ---------------------------------------------------------------------------

  /** Every container that must leave before this one: everything above it in its stack, transitively. */
  containersAbove(containerId: string): StowedUnit[] {
    const u = this.stowage.get(containerId);
    if (!u) return [];
    const s = u.slot;
    const covered = new Set<HalfIndex>(halvesOf(s.half));
    const out: StowedUnit[] = [];
    const seen = new Set<string>();
    const tiers = this.geometry.tiersIn(s.zone);
    for (let t = s.tierIndex + 1; t < tiers; t++) {
      for (const h of [0, 1] as HalfIndex[]) {
        const above = this.stowage.unitAt(s.bayIndex, s.rowIndex, s.zone, t, h);
        if (!above || seen.has(above.containerId)) continue;
        // A unit above matters if it overlaps any half we are tracking.
        if (!halvesOf(above.slot.half).some((x) => covered.has(x))) continue;
        seen.add(above.containerId);
        out.push(above);
        for (const x of halvesOf(above.slot.half)) covered.add(x);
      }
    }
    return out;
  }

  /** Containers standing directly on this one (its immediate dependants in the graph). */
  directlyAbove(containerId: string): StowedUnit[] {
    const u = this.stowage.get(containerId);
    if (!u) return [];
    const s = u.slot;
    const out = new Map<string, StowedUnit>();
    for (const h of halvesOf(s.half)) {
      const above = this.stowage.unitAt(s.bayIndex, s.rowIndex, s.zone, s.tierIndex + 1, h);
      if (above) out.set(above.containerId, above);
    }
    return [...out.values()];
  }

  /** Deck containers standing on a hatch cover. */
  deckCargoOnHatch(bayIndex: number): StowedUnit[] {
    const out: StowedUnit[] = [];
    for (const r of this.geometry.rowsIn('DECK')) {
      if (!this.geometry.onHatch(r)) continue;
      out.push(...this.stowage.stack(bayIndex, r, 'DECK'));
    }
    return out;
  }

  canOpenHatch(bayIndex: number): boolean {
    return !this.hatchOpen(bayIndex) && this.deckCargoOnHatch(bayIndex).length === 0;
  }

  /** Why this container cannot be discharged yet (empty when it can). */
  dischargeBlockers(containerId: string): DischargeBlocker[] {
    const u = this.stowage.get(containerId);
    if (!u) return [];
    const out: DischargeBlocker[] = this.directlyAbove(containerId).map((a) => ({ kind: 'CONTAINER' as const, containerId: a.containerId }));
    if (u.slot.zone === 'HOLD' && !this.hatchOpen(u.slot.bayIndex)) out.push({ kind: 'HATCH', bayIndex: u.slot.bayIndex });
    return out;
  }

  canDischarge(containerId: string): boolean {
    return this.stowage.get(containerId) !== undefined && this.dischargeBlockers(containerId).length === 0;
  }

  /** Full dependency graph: container → containers that must be removed first (direct edges). */
  dependencyGraph(): Map<string, string[]> {
    const g = new Map<string, string[]>();
    for (const u of this.stowage.all()) g.set(u.containerId, this.directlyAbove(u.containerId).map((a) => a.containerId));
    for (const u of this.stowage.all()) {
      if (u.slot.zone !== 'HOLD') continue;
      // Hold cargo also waits on everything that keeps its hatch cover shut.
      g.get(u.containerId)!.push(...this.deckCargoOnHatch(u.slot.bayIndex).map((d) => d.containerId));
    }
    return g;
  }

  // ---------------------------------------------------------------------------
  // Loading (spec §12.4)
  // ---------------------------------------------------------------------------

  validateLoading(c: LoadCandidate, slot: SlotRef, opts: LoadingCheckOptions = {}): LoadingViolation[] {
    const g = this.geometry;
    const v = g.vessel;
    const st = this.stowage;
    const out: LoadingViolation[] = [];
    const add = (code: LoadingViolationCode, message: string) => out.push({ code, message });

    if (opts.assignedSlot && !sameSlot(opts.assignedSlot, slot)) {
      add('ASSIGNED_POSITION', `Wrong position: assigned ${formatSlot(v, opts.assignedSlot)}`);
    }
    if (!g.rowsIn(slot.zone).includes(slot.rowIndex) || slot.bayIndex < 0 || slot.bayIndex >= v.bays || slot.tierIndex < 0) {
      add('OUT_OF_BOUNDS', 'No such stowage position');
      return out;
    }
    const units = lengthUnits(c.type.size);
    if ((units === 2) !== (slot.half === 'BOTH')) add('DIMENSIONS', `${c.type.size} container does not fit a ${slot.half === 'BOTH' ? '40' : '20'} ft position`);
    if (c.type.size === '45ft' && slot.zone === 'HOLD') add('DIMENSIONS', '45 ft containers do not fit the 40 ft hold cell guides');
    if (slot.tierIndex >= g.maxTiers(slot.zone, slot.rowIndex)) add('STACK_HEIGHT', `Stack height limit is ${g.maxTiers(slot.zone, slot.rowIndex)} tiers here`);
    if (c.grossMass > c.type.maxGrossMass) add('OVERWEIGHT', 'Gross mass exceeds the container rating');

    const halves = halvesOf(slot.half);
    if (halves.some((h) => st.unitAt(slot.bayIndex, slot.rowIndex, slot.zone, slot.tierIndex, h))) add('OCCUPIED', 'Position already occupied');

    // Hatch cover: hold cargo needs it open; deck cargo on the hatch needs it closed.
    if (slot.zone === 'HOLD' && !this.hatchOpen(slot.bayIndex)) add('HATCH_CLOSED', 'Hatch cover is closed');
    if (slot.zone === 'DECK' && g.onHatch(slot.rowIndex) && this.hatchOpen(slot.bayIndex)) add('HATCH_OPEN', 'Hatch cover is open: no support');

    // Supporting containers.
    if (slot.tierIndex > 0) {
      const below = halves.map((h) => st.unitAt(slot.bayIndex, slot.rowIndex, slot.zone, slot.tierIndex - 1, h));
      if (below.some((b) => !b)) {
        add('UNSUPPORTED', 'Unsupported position: no container beneath');
      } else {
        const b = below as StowedUnit[];
        if (b.some((u) => !u.type.topStackable)) add('STRUCTURAL', 'Container beneath cannot carry a load on top');
        if (units === 1 && lengthUnits(b[0].type.size) === 2) add('STRUCTURAL', '20 ft container cannot stand mid-span on a 40 ft container');
        if (units === 2 && b.length === 2 && b[0] !== b[1] && Math.abs(b[0].type.dimensions.height - b[1].type.dimensions.height) > 1e-3) {
          add('STRUCTURAL', '20 ft containers beneath are different heights');
        }
        if (this.lashingBlock) {
          const why = halves.map((h, i) => this.lashingBlock!(b[i].containerId, h)).find((x) => x);
          if (why) add('LASHING_INCOMPLETE', why);
        }
      }
    }

    // Stack weight.
    const w = v.stackWeightLimits;
    if (units === 1) {
      const limit = slot.zone === 'HOLD' ? w.hold20 : w.deck20;
      if (st.stackMass(slot.bayIndex, slot.rowIndex, slot.zone, halves, true) + c.grossMass > limit) add('STACK_WEIGHT', `Stack weight limit ${(limit / 1000).toFixed(0)} t exceeded`);
    } else {
      const limit = slot.zone === 'HOLD' ? w.hold40 : w.deck40;
      if (st.stackMass(slot.bayIndex, slot.rowIndex, slot.zone, [0, 1]) + c.grossMass > limit) add('STACK_WEIGHT', `Stack weight limit ${(limit / 1000).toFixed(0)} t exceeded`);
    }

    if (c.type.requiresPower && !g.hasReeferSocket(slot)) add('NO_REEFER_SOCKET', 'Reefer needs a power socket: none at this position');
    return out;
  }
}
