import type { CargoWorld, StaticBox } from '../simulation/CargoWorld';

/**
 * Container vessel layout (spec §10): 40 ft bays along the ship, rows
 * across it and tiers up from the hold floor and from the hatch covers,
 * numbered the way real bay plans are.
 *
 *  - Bays count from the bow. 40 ft bays are even (02, 06, 10 …); each
 *    holds a fore and an aft 20 ft bay, odd (01/03, 05/07 …).
 *  - Rows count out from the centreline: 00 on the centreline (odd row
 *    counts), odd numbers to starboard, even numbers to port.
 *  - Tiers count up in steps of two: 02, 04 … in the hold, 82, 84 … on deck.
 *
 * World frame at the berth: the ship lies port side to the quay with the
 * bow toward −z, so port is −x (quay side) and starboard is +x.
 */

export type StowZone = 'HOLD' | 'DECK';
/** Which part of a 40 ft bay a container occupies. */
export type BayHalf = 'FORE' | 'AFT' | 'BOTH';

export interface StackWeightLimits {
  /** Maximum total mass of one 20 ft stack, kg. */
  deck20: number;
  deck40: number;
  hold20: number;
  hold40: number;
}

/** Balancing data for one class of vessel (src/gameplay/data/vessels.json). */
export interface VesselClass {
  id: string;
  className: string;
  description: string;
  /** Number of 40 ft bays. */
  bays: number;
  deckRows: number;
  /** Hold rows; centred under the deck rows (deckRows − holdRows must be even). */
  holdRows: number;
  holdTiers: number;
  deckTiers: number;
  /** Tier limit on the outermost deck row each side (bridge visibility, lashing reach). */
  outerRowDeckTiers: number;
  /** Lowest deck tiers fitted with reefer sockets. */
  reeferDeckTiers: number;
  /** Lowest hold tiers fitted with reefer sockets. */
  reeferHoldTiers: number;
  stackWeightLimits: StackWeightLimits;
  /** Average fill of the slots at arrival, 0..1. */
  typicalUtilisation: number;
}

export interface VesselIdentity {
  name: string;
  imo: string;
  callSign: string;
  flag: string;
  operator: string;
}

/** A container position in the bay plan. */
export interface SlotRef {
  bayIndex: number;
  half: BayHalf;
  rowIndex: number;
  zone: StowZone;
  tierIndex: number;
}

// ---------------------------------------------------------------------------
// Geometry (metres)
// ---------------------------------------------------------------------------

/** Transverse distance between row centres (cell guide pitch). */
export const ROW_PITCH = 2.54;
/** Longitudinal distance between 40 ft bay centres (includes lashing bridges). */
export const BAY_PITCH = 13.4;
/** Offset of a 20 ft half from its 40 ft bay centre. */
export const HALF_OFFSET = 3.067;
/** Tallest container (high cube) the hold depth is sized for. */
const HOLD_TIER_HEIGHT = 2.896;
/** Underside of the hatch covers / top of the hatch coaming. */
export const HATCH_UNDERSIDE_Y = 1.6;
/** Top of the hatch covers: base of the deck stows. */
export const DECK_BASE_Y = 2.6;
/** Main deck (side walkway) level. */
export const MAIN_DECK_Y = 0.9;
/** Side structure outside the outermost deck rows. */
const SIDE_STRUCTURE = 1.5;
/** Thickness of the cross-deck structure between bays. */
const BULKHEAD = 0.9;
/** Lashing bridge depth (along the ship) and height above the hatch covers. */
export const LASHING_BRIDGE = 0.6;
export const LASHING_BRIDGE_HEIGHT = 2.5;

export interface VesselPlacement {
  /** x of the ship's port side shell (alongside the quay fenders). */
  portSideX: number;
  /** z of the middle of the cargo block. */
  cargoCentreZ: number;
}

export const bayNumber = (bayIndex: number, half: BayHalf): number => 4 * bayIndex + (half === 'FORE' ? 1 : half === 'AFT' ? 3 : 2);

export const tierNumber = (zone: StowZone, tierIndex: number): number => (zone === 'HOLD' ? 2 : 82) + 2 * tierIndex;

/** ISO row number of a row index counted from the port side (0 = outermost port row). */
export const rowNumber = (rowIndex: number, rows: number): number => {
  const k = rowIndex - (rows - 1) / 2;
  if (rows % 2 === 1) return k === 0 ? 0 : k > 0 ? 2 * k - 1 : -2 * k;
  return k > 0 ? 2 * k : -2 * k + 1;
};

const two = (n: number) => String(n).padStart(2, '0');

export const formatSlot = (v: VesselClass, s: SlotRef): string =>
  `BAY ${two(bayNumber(s.bayIndex, s.half))} / ROW ${two(rowNumber(s.rowIndex, v.deckRows))} / TIER ${two(tierNumber(s.zone, s.tierIndex))}`;

/** Compact bay-row-tier code, e.g. "140284". */
export const slotCode = (v: VesselClass, s: SlotRef): string =>
  `${two(bayNumber(s.bayIndex, s.half))}${two(rowNumber(s.rowIndex, v.deckRows))}${two(tierNumber(s.zone, s.tierIndex))}`;

export const sameSlot = (a: SlotRef, b: SlotRef): boolean =>
  a.bayIndex === b.bayIndex && a.half === b.half && a.rowIndex === b.rowIndex && a.zone === b.zone && a.tierIndex === b.tierIndex;

/** Physical layout of a vessel at its berth. */
export class VesselGeometry {
  readonly holdRowOffset: number;
  readonly centreX: number;
  readonly beam: number;
  readonly firstBayZ: number;
  readonly cargoMinZ: number;
  readonly cargoMaxZ: number;
  readonly bowZ: number;
  readonly sternZ: number;
  /** Hold floor (tank top): deep enough for a full stack of high cubes under the hatch. */
  readonly holdFloorY: number;
  /** Hull bottom, well below anything the crane reaches. */
  readonly keelY: number;

  constructor(
    readonly vessel: VesselClass,
    readonly placement: VesselPlacement,
  ) {
    if ((vessel.deckRows - vessel.holdRows) % 2 !== 0) throw new Error(`${vessel.id}: deckRows − holdRows must be even`);
    this.holdRowOffset = (vessel.deckRows - vessel.holdRows) / 2;
    this.beam = vessel.deckRows * ROW_PITCH + 2 * SIDE_STRUCTURE;
    this.centreX = placement.portSideX + this.beam / 2;
    this.firstBayZ = placement.cargoCentreZ - ((vessel.bays - 1) / 2) * BAY_PITCH;
    this.cargoMinZ = this.firstBayZ - BAY_PITCH / 2;
    this.cargoMaxZ = this.firstBayZ + (vessel.bays - 0.5) * BAY_PITCH;
    this.bowZ = this.cargoMinZ - 26;
    this.sternZ = this.cargoMaxZ + 30;
    this.holdFloorY = HATCH_UNDERSIDE_Y - vessel.holdTiers * HOLD_TIER_HEIGHT - 0.2;
    this.keelY = this.holdFloorY - 2;
  }

  bayCentreZ(bayIndex: number): number {
    return this.firstBayZ + bayIndex * BAY_PITCH;
  }

  slotZ(bayIndex: number, half: BayHalf): number {
    return this.bayCentreZ(bayIndex) + (half === 'FORE' ? -HALF_OFFSET : half === 'AFT' ? HALF_OFFSET : 0);
  }

  rowX(rowIndex: number): number {
    return this.centreX + (rowIndex - (this.vessel.deckRows - 1) / 2) * ROW_PITCH;
  }

  rowsIn(zone: StowZone): number[] {
    const v = this.vessel;
    const out: number[] = [];
    const [from, to] = zone === 'HOLD' ? [this.holdRowOffset, this.holdRowOffset + v.holdRows] : [0, v.deckRows];
    for (let r = from; r < to; r++) out.push(r);
    return out;
  }

  tiersIn(zone: StowZone): number {
    return zone === 'HOLD' ? this.vessel.holdTiers : this.vessel.deckTiers;
  }

  /** Deck rows standing on the hatch cover (the rest stand on pedestals outboard of the coaming). */
  onHatch(rowIndex: number): boolean {
    return rowIndex >= this.holdRowOffset && rowIndex < this.holdRowOffset + this.vessel.holdRows;
  }

  /** Tier limit of a stack. */
  maxTiers(zone: StowZone, rowIndex: number): number {
    const v = this.vessel;
    if (zone === 'HOLD') return v.holdTiers;
    return rowIndex === 0 || rowIndex === v.deckRows - 1 ? Math.min(v.outerRowDeckTiers, v.deckTiers) : v.deckTiers;
  }

  baseY(zone: StowZone): number {
    return zone === 'HOLD' ? this.holdFloorY : DECK_BASE_Y;
  }

  hasReeferSocket(slot: SlotRef): boolean {
    return slot.tierIndex < (slot.zone === 'HOLD' ? this.vessel.reeferHoldTiers : this.vessel.reeferDeckTiers);
  }

  /** Hold cell interior across x. */
  holdSpanX(): [number, number] {
    const first = this.rowX(this.holdRowOffset);
    const last = this.rowX(this.holdRowOffset + this.vessel.holdRows - 1);
    return [first - ROW_PITCH / 2, last + ROW_PITCH / 2];
  }

  hatchId(bayIndex: number): string {
    return `hatch-${bayIndex}`;
  }

  /** Map a horizontal position to the nearest bay/half/row, with the miss distance. */
  nearestCell(x: number, z: number, lengthUnits: 1 | 2): { bayIndex: number; half: BayHalf; rowIndex: number; dx: number; dz: number } | null {
    const v = this.vessel;
    const rowF = (x - this.rowX(0)) / ROW_PITCH;
    const rowIndex = Math.round(rowF);
    if (rowIndex < 0 || rowIndex >= v.deckRows) return null;
    const bayIndex = Math.round((z - this.firstBayZ) / BAY_PITCH);
    if (bayIndex < 0 || bayIndex >= v.bays) return null;
    let half: BayHalf = 'BOTH';
    if (lengthUnits === 1) half = z < this.bayCentreZ(bayIndex) ? 'FORE' : 'AFT';
    return { bayIndex, half, rowIndex, dx: x - this.rowX(rowIndex), dz: z - this.slotZ(bayIndex, half) };
  }

  /**
   * Fixed structure as contact boxes: side shells and wing decks, cross-deck
   * bulkheads between holds, hold floor, hatch covers, forecastle and the
   * aft superstructure.
   */
  structure(): Array<Omit<StaticBox, 'enabled'>> {
    const v = this.vessel;
    const out: Array<Omit<StaticBox, 'enabled'>> = [];
    const portX = this.placement.portSideX;
    const stbdX = portX + this.beam;
    const [hx0, hx1] = this.holdSpanX();
    const z0 = this.cargoMinZ;
    const z1 = this.cargoMaxZ;
    // Wing tanks and deck pedestals outboard of the hatch coamings, up to the deck stow base.
    out.push({ id: 'wing-port', kind: 'HULL', min: { x: portX, y: this.keelY, z: z0 }, max: { x: hx0, y: DECK_BASE_Y, z: z1 } });
    out.push({ id: 'wing-stbd', kind: 'HULL', min: { x: hx1, y: this.keelY, z: z0 }, max: { x: stbdX, y: DECK_BASE_Y, z: z1 } });
    out.push({ id: 'hold-floor', kind: 'FLOOR', min: { x: hx0, y: this.keelY, z: z0 }, max: { x: hx1, y: this.holdFloorY, z: z1 } });
    // Cross-deck structure between bays (and at the ends of the cargo block).
    for (let b = 0; b <= v.bays; b++) {
      const z = this.firstBayZ + (b - 0.5) * BAY_PITCH;
      out.push({ id: `bulkhead-${b}`, kind: 'BULKHEAD', min: { x: hx0, y: this.holdFloorY, z: z - BULKHEAD / 2 }, max: { x: hx1, y: DECK_BASE_Y, z: z + BULKHEAD / 2 } });
    }
    // Lashing bridges between deck bays (lashing crew platforms, one tier high).
    const d0 = this.rowX(0) - ROW_PITCH / 2;
    const d1 = this.rowX(v.deckRows - 1) + ROW_PITCH / 2;
    for (let b = 1; b < v.bays; b++) {
      const z = this.firstBayZ + (b - 0.5) * BAY_PITCH;
      out.push({ id: `lashing-bridge-${b}`, kind: 'HULL', min: { x: d0, y: DECK_BASE_Y, z: z - LASHING_BRIDGE / 2 }, max: { x: d1, y: DECK_BASE_Y + LASHING_BRIDGE_HEIGHT, z: z + LASHING_BRIDGE / 2 } });
    }
    // Hatch covers, one pontoon per bay.
    for (let b = 0; b < v.bays; b++) {
      const zc = this.bayCentreZ(b);
      out.push({
        id: this.hatchId(b),
        kind: 'HATCH',
        min: { x: hx0, y: HATCH_UNDERSIDE_Y, z: zc - BAY_PITCH / 2 + BULKHEAD / 2 },
        max: { x: hx1, y: DECK_BASE_Y, z: zc + BAY_PITCH / 2 - BULKHEAD / 2 },
      });
    }
    // Forecastle and aft accommodation block with the bridge.
    out.push({ id: 'forecastle', kind: 'SUPERSTRUCTURE', min: { x: portX, y: this.keelY, z: this.bowZ }, max: { x: stbdX, y: 7, z: z0 } });
    out.push({ id: 'accommodation', kind: 'SUPERSTRUCTURE', min: { x: portX + 1, y: this.keelY, z: z1 + 1 }, max: { x: stbdX - 1, y: 24, z: z1 + 15 } });
    out.push({ id: 'poop', kind: 'SUPERSTRUCTURE', min: { x: portX, y: this.keelY, z: z1 }, max: { x: stbdX, y: MAIN_DECK_Y + 2.4, z: this.sternZ } });
    return out;
  }

  addTo(world: CargoWorld): void {
    for (const b of this.structure()) world.addStatic(b);
  }
}
