import type { ContainerInstance, ContainerKind, ContainerSize } from './ContainerTypes';
import type { ContainerLifecycle, ContainerLifecycleState } from './ContainerLifecycle';
import type { ShippingLine } from './containerIds';
import { bayNumber, formatSlot, rowNumber, tierNumber, type SlotRef, type VesselClass, type VesselIdentity } from './Vessel';

/**
 * Cargo manifest system (spec §11, §27 CargoManifestSystem): every
 * container aboard or due aboard, with its identity, cargo, current
 * position and handling state. Entries hold the same lifecycle object the
 * physical world uses, so the manifest always shows the simulation's state.
 */

export interface Port {
  code: string;
  name: string;
}

export type CargoClass = 'GENERAL' | 'REFRIGERATED' | 'HAZARDOUS' | 'LIQUID BULK' | 'OUT OF GAUGE' | 'EMPTY';

/** What this port call does with the container. */
export type CargoDirection = 'IMPORT' | 'THROUGH' | 'EXPORT';

export type ClearanceStatus = 'LASHED' | 'UNLASHING' | 'CLEARED' | 'IN HAND' | 'ASHORE' | 'STAGED' | 'CALLED' | 'STOWED' | 'SECURING' | 'SECURED';

export interface ManifestEntry {
  container: ContainerInstance;
  line: ShippingLine;
  destination: Port;
  /** Port the container was loaded at. */
  origin: Port;
  cargoClass: CargoClass;
  commodity: string;
  direction: CargoDirection;
  lifecycle: ContainerLifecycle;
  /** Current bay-plan position aboard, or null when not aboard. */
  slot: SlotRef | null;
  /** Position aboard on arrival (imports and through cargo). */
  arrivalSlot: SlotRef | null;
  /** Stowage plan position for an export, or null. */
  assignedSlot: SlotRef | null;
  /** Description of where it stands ashore, when ashore. */
  quayLocation: string | null;
  /** Shift time the transfer completed, s. */
  transferredAt: number | null;
}

export interface ManifestFilter {
  /** Substring of the container ID (spaces ignored). */
  id?: string;
  /** ISO bay number (either the 40 ft bay or one of its 20 ft halves matches). */
  bay?: number;
  row?: number;
  tier?: number;
  size?: ContainerSize;
  kind?: ContainerKind;
  clearance?: ClearanceStatus;
  direction?: CargoDirection;
}

export interface ManifestSummary {
  total: number;
  aboard: number;
  toDischarge: number;
  discharged: number;
  toLoad: number;
  loaded: number;
  completedTransfers: number;
}

export const clearanceOf = (state: ContainerLifecycleState, aboard: boolean): ClearanceStatus => {
  switch (state) {
    case 'SECURED':
      return 'LASHED';
    case 'UNLASHING':
      return 'UNLASHING';
    case 'CLEARED':
      return 'CLEARED';
    case 'HOOKING':
    case 'HOOKED':
    case 'SUSPENDED':
    case 'IN_TRANSIT':
    case 'PLACED':
      return 'IN HAND';
    case 'RELEASED':
      return aboard ? 'STOWED' : 'ASHORE';
    case 'AWAITING_TRUCK':
    case 'ON_TRUCK':
      return 'ASHORE';
    case 'AWAITING_LOADING':
      return 'STAGED';
    case 'BEING_LOADED':
      return 'CALLED';
    case 'POSITIONED':
      return 'STOWED';
    case 'SECURING':
      return 'SECURING';
    case 'FULLY_SECURED':
      return 'SECURED';
  }
};

export class CargoManifestSystem {
  private readonly entries = new Map<string, ManifestEntry>();
  /** Bumped on every change, so views know to refresh. */
  version = 0;

  constructor(
    readonly vessel: VesselClass,
    readonly identity: VesselIdentity,
    readonly port: Port,
    readonly rotation: readonly Port[],
  ) {}

  add(entry: ManifestEntry): void {
    this.entries.set(entry.container.containerId, entry);
    this.version++;
  }

  get(id: string): ManifestEntry | undefined {
    return this.entries.get(id);
  }

  all(): ManifestEntry[] {
    return [...this.entries.values()];
  }

  touch(): void {
    this.version++;
  }

  clearance(e: ManifestEntry): ClearanceStatus {
    return clearanceOf(e.lifecycle.state, e.slot !== null);
  }

  /** Display location: bay plan position aboard, quay position ashore, or the spreader. */
  locationLabel(e: ManifestEntry): string {
    if (e.slot) return formatSlot(this.vessel, e.slot);
    if (e.lifecycle.record.location === 'SPREADER') return 'ON SPREADER';
    return e.quayLocation ?? 'QUAY';
  }

  matches(e: ManifestEntry, f: ManifestFilter): boolean {
    if (f.id) {
      const needle = f.id.replace(/\s|-/g, '').toUpperCase();
      if (!e.container.containerId.replace(/\s|-/g, '').includes(needle)) return false;
    }
    const s = e.slot ?? e.assignedSlot;
    if (f.bay !== undefined) {
      if (!s) return false;
      const b40 = bayNumber(s.bayIndex, 'BOTH');
      const own = bayNumber(s.bayIndex, s.half);
      const halves = [bayNumber(s.bayIndex, 'FORE'), bayNumber(s.bayIndex, 'AFT')];
      if (f.bay !== own && f.bay !== b40 && !(s.half === 'BOTH' && halves.includes(f.bay))) return false;
    }
    if (f.row !== undefined && (!s || rowNumber(s.rowIndex, this.vessel.deckRows) !== f.row)) return false;
    if (f.tier !== undefined && (!s || tierNumber(s.zone, s.tierIndex) !== f.tier)) return false;
    if (f.size && e.container.type.size !== f.size) return false;
    if (f.kind && e.container.type.kind !== f.kind) return false;
    if (f.clearance && this.clearance(e) !== f.clearance) return false;
    if (f.direction && e.direction !== f.direction) return false;
    return true;
  }

  filter(f: ManifestFilter): ManifestEntry[] {
    return this.all().filter((e) => this.matches(e, f));
  }

  summary(): ManifestSummary {
    let aboard = 0;
    let toDischarge = 0;
    let discharged = 0;
    let toLoad = 0;
    let loaded = 0;
    for (const e of this.entries.values()) {
      if (e.slot) aboard++;
      if (e.direction === 'IMPORT') {
        if (e.transferredAt !== null) discharged++;
        else toDischarge++;
      }
      if (e.direction === 'EXPORT') {
        if (e.transferredAt !== null) loaded++;
        else toLoad++;
      }
    }
    return { total: this.entries.size, aboard, toDischarge, discharged, toLoad, loaded, completedTransfers: discharged + loaded };
  }
}
