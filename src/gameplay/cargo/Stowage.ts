import type { ContainerTypeSpec } from './ContainerTypes';
import { lengthUnits } from './ContainerTypes';
import type { BayHalf, SlotRef, StowZone, VesselGeometry } from './Vessel';

/** A container stowed aboard, as the bay plan sees it. */
export interface StowedUnit {
  containerId: string;
  slot: SlotRef;
  type: ContainerTypeSpec;
  grossMass: number;
}

/** 20 ft cell index within a 40 ft bay. */
export type HalfIndex = 0 | 1;

export const halvesOf = (half: BayHalf): HalfIndex[] => (half === 'FORE' ? [0] : half === 'AFT' ? [1] : [0, 1]);

const cellKey = (bay: number, row: number, zone: StowZone, tier: number, h: HalfIndex) => `${bay}:${row}:${zone}:${tier}:${h}`;

/**
 * Bay-plan occupancy: which container fills each 20 ft cell of each stack.
 * A 40 ft container fills both cells of its tier.
 */
export class Stowage {
  private readonly cells = new Map<string, string>();
  private readonly units = new Map<string, StowedUnit>();

  constructor(readonly geometry: VesselGeometry) {}

  place(unit: StowedUnit): void {
    if (this.units.has(unit.containerId)) throw new Error(`${unit.containerId} is already stowed`);
    const s = unit.slot;
    for (const h of halvesOf(s.half)) {
      const k = cellKey(s.bayIndex, s.rowIndex, s.zone, s.tierIndex, h);
      if (this.cells.has(k)) throw new Error(`Cell ${k} already holds ${this.cells.get(k)}`);
      this.cells.set(k, unit.containerId);
    }
    this.units.set(unit.containerId, unit);
  }

  remove(containerId: string): StowedUnit | null {
    const u = this.units.get(containerId);
    if (!u) return null;
    for (const h of halvesOf(u.slot.half)) this.cells.delete(cellKey(u.slot.bayIndex, u.slot.rowIndex, u.slot.zone, u.slot.tierIndex, h));
    this.units.delete(containerId);
    return u;
  }

  get(containerId: string): StowedUnit | undefined {
    return this.units.get(containerId);
  }

  all(): IterableIterator<StowedUnit> {
    return this.units.values();
  }

  get count(): number {
    return this.units.size;
  }

  unitAt(bay: number, row: number, zone: StowZone, tier: number, h: HalfIndex): StowedUnit | null {
    const id = this.cells.get(cellKey(bay, row, zone, tier, h));
    return id ? this.units.get(id)! : null;
  }

  /** Units in one stack (bay, row, zone), lowest tier first. */
  stack(bay: number, row: number, zone: StowZone): StowedUnit[] {
    const out: StowedUnit[] = [];
    const tiers = this.geometry.tiersIn(zone);
    for (let t = 0; t < tiers; t++) {
      const seen = new Set<string>();
      for (const h of [0, 1] as HalfIndex[]) {
        const u = this.unitAt(bay, row, zone, t, h);
        if (u && !seen.has(u.containerId)) {
          seen.add(u.containerId);
          out.push(u);
        }
      }
    }
    return out;
  }

  /** Height of the stack top under one cell: the deck/floor plus every container below `tier`. */
  cellBaseY(bay: number, row: number, zone: StowZone, tier: number, h: HalfIndex): number {
    let y = this.geometry.baseY(zone);
    for (let t = 0; t < tier; t++) {
      const u = this.unitAt(bay, row, zone, t, h);
      if (!u) return NaN;
      y += u.type.dimensions.height;
    }
    return y;
  }

  /** World centre of a container of this type in a slot (needs the cells below filled). */
  centreOf(slot: SlotRef, type: ContainerTypeSpec): { x: number; y: number; z: number } {
    const g = this.geometry;
    const base = Math.max(...halvesOf(slot.half).map((h) => this.cellBaseY(slot.bayIndex, slot.rowIndex, slot.zone, slot.tierIndex, h)));
    return { x: g.rowX(slot.rowIndex), y: base + type.dimensions.height / 2, z: g.slotZ(slot.bayIndex, slot.half) };
  }

  /** Lowest free tier for a container of this length in a stack position, or -1. */
  nextFreeTier(bay: number, row: number, zone: StowZone, half: BayHalf): number {
    const tiers = this.geometry.tiersIn(zone);
    let free = -1;
    for (let t = tiers - 1; t >= 0; t--) {
      const any = halvesOf(half).some((h) => this.unitAt(bay, row, zone, t, h));
      if (any) break;
      free = t;
    }
    return free;
  }

  /** Total stowed mass on the given cells of a stack, kg (a 40 ft counts once). */
  stackMass(bay: number, row: number, zone: StowZone, halves: HalfIndex[], only20 = false): number {
    let m = 0;
    for (const u of this.stack(bay, row, zone)) {
      if (only20 && lengthUnits(u.type.size) !== 1) continue;
      if (halvesOf(u.slot.half).some((h) => halves.includes(h))) m += u.grossMass;
    }
    return m;
  }
}
