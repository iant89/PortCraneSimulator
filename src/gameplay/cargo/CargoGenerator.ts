import { SeededRandom } from '../../engine/math/random';
import vesselData from '../data/vessels.json';
import { getContainerType, lengthUnits, type ContainerInstance, type ContainerTypeSpec } from './ContainerTypes';
import { formatContainerId, SHIPPING_LINES, type ShippingLine } from './containerIds';
import { CargoDependencySystem } from './CargoDependencySystem';
import type { CargoClass, CargoDirection, Port } from './CargoManifestSystem';
import { Stowage } from './Stowage';
import type { BayHalf, SlotRef, StowZone, VesselClass, VesselGeometry, VesselIdentity } from './Vessel';

/**
 * Port-call cargo generation (spec §11.3): a vessel arrives with a full
 * bay plan for its rotation, stowed so that every port's cargo can come off
 * without restows (later ports lower in each stack, hold cargo never under
 * deck cargo bound further on). Containers for this port are the discharge
 * list; exports waiting on the quay get stowage positions planned into the
 * space the discharge frees.
 */

export const VESSEL_CLASSES: readonly VesselClass[] = vesselData.classes as VesselClass[];
export const PORTS: readonly Port[] = vesselData.ports;

export const getVesselClass = (id: string): VesselClass => {
  const v = VESSEL_CLASSES.find((c) => c.id === id);
  if (!v) throw new Error(`Unknown vessel class: ${id}`);
  return v;
};

export interface GeneratedContainer {
  instance: ContainerInstance;
  line: ShippingLine;
  origin: Port;
  destination: Port;
  cargoClass: CargoClass;
  commodity: string;
  direction: CargoDirection;
  /** Bay-plan position on arrival (imports and through cargo). */
  arrivalSlot: SlotRef | null;
  /** Planned position for an export. */
  assignedSlot: SlotRef | null;
  /** Quay staging spot for an export, centre x/z. */
  staging: { x: number; z: number; label: string } | null;
}

export interface PortCallPlan {
  vessel: VesselClass;
  identity: VesselIdentity;
  port: Port;
  /** Ports after this one, in call order. */
  rotation: Port[];
  containers: GeneratedContainer[];
  /** Export container IDs in an executable loading order. */
  loadSequence: string[];
  /** Bays whose hatch covers come off during this call. */
  hatchWorkBays: number[];
}

export interface PortCallOptions {
  seed?: number;
  /** Share of arrival cargo discharged here, 0..1. */
  importShare?: number;
  /** Number of export containers staged on the quay. */
  exports?: number;
  /** Bays whose deck cargo is all for this port, so hold cargo below comes off too. */
  hatchWorkBays?: number;
  /** Heaviest box the generator produces (match the crane's rated capacity), kg. */
  maxGrossMass?: number;
}

/** Quay staging lanes for exports (landside of the crane portal), x centres. */
export const STAGING_LANES_X = [-11.5, -8.5, -5.5];
/** Quay area where discharged boxes may be set down (truck transfer lanes), x range. */
export const IMPORT_LANES_X: [number, number] = [-2.6, 12.6];

const TYPE_WEIGHTS: Array<[string, number]> = [
  ['40HC', 34],
  ['40GP', 20],
  ['20GP', 22],
  ['40RH', 7],
  ['20RF', 3],
  ['20TK', 5],
  ['20OT', 2],
  ['40OT', 3],
  ['40FR', 4],
];

const COMMODITIES: Record<CargoClass, string[]> = {
  GENERAL: ['Furniture', 'Machinery parts', 'Textiles', 'Paper rolls', 'Household goods', 'Tyres', 'Ceramic tiles', 'Electronics'],
  REFRIGERATED: ['Frozen fish', 'Fresh fruit', 'Dairy', 'Frozen poultry', 'Pharmaceuticals'],
  HAZARDOUS: ['Paint (UN1263)', 'Lithium batteries (UN3480)', 'Resin solution (UN1866)'],
  'LIQUID BULK': ['Food-grade oil', 'Liquid latex', 'Glycol'],
  'OUT OF GAUGE': ['Transformer', 'Excavator', 'Steel beams', 'Boat hull'],
  EMPTY: ['Empty'],
};

const pick = <T>(rng: SeededRandom, items: readonly T[]): T => items[Math.floor(rng.next() * items.length)];

const weighted = (rng: SeededRandom, entries: Array<[string, number]>): string => {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rng.next() * total;
  for (const [k, w] of entries) {
    if ((r -= w) < 0) return k;
  }
  return entries[entries.length - 1][0];
};

const between = (rng: SeededRandom, a: number, b: number) => a + (b - a) * rng.next();

const classFor = (rng: SeededRandom, type: ContainerTypeSpec, empty: boolean): CargoClass => {
  if (empty) return 'EMPTY';
  switch (type.kind) {
    case 'reefer':
      return 'REFRIGERATED';
    case 'tank':
      return rng.next() < 0.3 ? 'HAZARDOUS' : 'LIQUID BULK';
    case 'flatRack':
      return 'OUT OF GAUGE';
    default:
      return rng.next() < 0.06 ? 'HAZARDOUS' : 'GENERAL';
  }
};

class SerialSource {
  private used = new Set<string>();
  constructor(private readonly rng: SeededRandom) {}
  next(line: ShippingLine): string {
    for (;;) {
      const id = formatContainerId(line.ownerCode, 100000 + Math.floor(this.rng.next() * 899999));
      if (!this.used.has(id)) {
        this.used.add(id);
        return id;
      }
    }
  }
}

export const generatePortCall = (vessel: VesselClass, geometry: VesselGeometry, options: PortCallOptions = {}): PortCallPlan => {
  const rng = new SeededRandom(options.seed ?? 1);
  const importShare = options.importShare ?? 0.18;
  const maxGross = options.maxGrossMass ?? 30000;
  const serials = new SerialSource(rng);
  const port = PORTS[0];
  const rotation = PORTS.slice(1, 4);
  const allPorts = [port, ...rotation];
  const origins = PORTS.slice(4);
  const identity: VesselIdentity = {
    name: `MV ${pick(rng, vesselData.vesselNames)}`.toUpperCase(),
    imo: `IMO ${9100000 + Math.floor(rng.next() * 899999)}`,
    callSign: `${pick(rng, ['V7', '9H', '3E', 'D5', '9V', 'LA'])}${String.fromCharCode(65 + Math.floor(rng.next() * 26))}${String.fromCharCode(65 + Math.floor(rng.next() * 26))}${Math.floor(rng.next() * 9)}`,
    flag: pick(rng, vesselData.flags),
    operator: pick(rng, SHIPPING_LINES).name,
  };

  const stowage = new Stowage(geometry);
  const deps = new CargoDependencySystem(geometry, stowage);
  const containers: GeneratedContainer[] = [];
  const portIndex = new Map<string, number>();

  const makeContainer = (type: ContainerTypeSpec, destination: number, direction: CargoDirection): GeneratedContainer => {
    const line = pick(rng, SHIPPING_LINES);
    const empty = type.kind !== 'reefer' && type.kind !== 'tank' && rng.next() < 0.1;
    const cargoClass = classFor(rng, type, empty);
    const payloadCap = Math.min(type.maxGrossMass, maxGross) - type.tareMass;
    const payload = empty ? 0 : between(rng, 0.25, 0.95) * payloadCap;
    const grossMass = Math.round((type.tareMass + payload) / 10) * 10;
    return {
      instance: {
        containerId: serials.next(line),
        type,
        grossMass,
        centreOfPressureOffset: Math.round(between(rng, -0.6, 0.6) * 100) / 100,
      },
      line,
      origin: direction === 'EXPORT' ? port : pick(rng, origins),
      destination: allPorts[destination],
      cargoClass,
      commodity: pick(rng, COMMODITIES[cargoClass]),
      direction,
      arrivalSlot: null,
      assignedSlot: null,
      staging: null,
    };
  };

  const pickType = (want: 1 | 2, slot: SlotRef, top: boolean): ContainerTypeSpec => {
    for (let i = 0; i < 20; i++) {
      const t = getContainerType(weighted(rng, TYPE_WEIGHTS));
      if (lengthUnits(t.size) !== want) continue;
      if (t.requiresPower && !geometry.hasReeferSocket(slot)) continue;
      if (!t.topStackable && !top) continue;
      if (t.size === '45ft' && slot.zone === 'HOLD') continue;
      return t;
    }
    return getContainerType(want === 1 ? '20GP' : '40GP');
  };

  /** Ports for a stack, bottom first, never increasing upward (later ports stowed lower). */
  const portsFor = (n: number, minPort: number, forceTopImports = 0): number[] => {
    const weights: Array<[string, number]> = allPorts.map((_, i) => [String(i), i === 0 ? importShare : (1 - importShare) / rotation.length]);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(Math.max(minPort, Number(weighted(rng, weights))));
    out.sort((a, b) => b - a);
    for (let i = 0; i < forceTopImports && i < n; i++) out[n - 1 - i] = 0;
    return out.map((p, i) => (i > 0 ? Math.min(p, out[i - 1]) : p));
  };

  const fillStack = (bay: number, row: number, zone: StowZone, minPort: number, forceTopImports: number, fullness: number): number[] => {
    const maxT = geometry.maxTiers(zone, row);
    const n = Math.max(0, Math.min(maxT, Math.round(maxT * fullness * between(rng, 0.7, 1.2))));
    if (n === 0) return [];
    const ports = portsFor(n, minPort, forceTopImports);
    // A run of 20 ft pairs at the bottom of some stacks; 40s above.
    const pairs = rng.next() < (zone === 'HOLD' ? 0.35 : 0.2) ? Math.min(n, 1 + Math.floor(rng.next() * 2)) : 0;
    const placed: number[] = [];
    for (let t = 0; t < n; t++) {
      const top = t === n - 1;
      const halves: BayHalf[] = t < pairs ? ['FORE', 'AFT'] : ['BOTH'];
      for (const half of halves) {
        const slot: SlotRef = { bayIndex: bay, half, rowIndex: row, zone, tierIndex: t };
        const type = pickType(half === 'BOTH' ? 2 : 1, slot, top);
        const c = makeContainer(type, ports[t], ports[t] === 0 ? 'IMPORT' : 'THROUGH');
        const ok = deps.validateLoading({ containerId: c.instance.containerId, type, grossMass: c.instance.grossMass }, slot);
        if (ok.length) return placed;
        c.arrivalSlot = slot;
        stowage.place({ containerId: c.instance.containerId, slot, type, grossMass: c.instance.grossMass });
        containers.push(c);
        portIndex.set(c.instance.containerId, ports[t]);
      }
      placed.push(ports[t]);
    }
    return placed;
  };

  const hatchWorkBays: number[] = [];
  const wanted = Math.min(options.hatchWorkBays ?? 1, vessel.bays);
  while (hatchWorkBays.length < wanted) {
    const b = Math.floor(rng.next() * vessel.bays);
    if (!hatchWorkBays.includes(b)) hatchWorkBays.push(b);
  }

  const fullness = vessel.typicalUtilisation;
  for (let b = 0; b < vessel.bays; b++) {
    const hatchWork = hatchWorkBays.includes(b);
    // Deck ports are drawn first: hold cargo under the hatch must be bound no
    // nearer than anything standing on that hatch, or it could not come off.
    let maxDeckOnHatch = 0;
    const deckStacks = geometry.rowsIn('DECK').map((r) => {
      const maxT = geometry.maxTiers('DECK', r);
      const n = Math.max(0, Math.min(maxT, Math.round(maxT * fullness * between(rng, 0.7, 1.2))));
      const onHatch = geometry.onHatch(r);
      const ports = hatchWork && onHatch ? new Array<number>(n).fill(0) : portsFor(n, 0);
      if (onHatch && ports.length) maxDeckOnHatch = Math.max(maxDeckOnHatch, ports[0]);
      return { r, n, ports };
    });
    // Stow the hold (hatch open), then close it and stow the deck on top.
    deps.openHatches.add(b);
    const holdPlans: Array<[number, number]> = geometry.rowsIn('HOLD').map((r) => [r, hatchWork && rng.next() < 0.6 ? 1 + Math.floor(rng.next() * 2) : 0]);
    for (const [r, forced] of holdPlans) fillStack(b, r, 'HOLD', hatchWork ? 0 : maxDeckOnHatch, forced, fullness);
    deps.openHatches.delete(b);
    for (const { r, n, ports } of deckStacks) placeDeckStack(b, r, n, ports);
  }

  function placeDeckStack(bay: number, row: number, n: number, ports: number[]) {
    const pairs = rng.next() < 0.2 ? Math.min(n, 1) : 0;
    for (let t = 0; t < n; t++) {
      const top = t === n - 1;
      const halves: BayHalf[] = t < pairs ? ['FORE', 'AFT'] : ['BOTH'];
      for (const half of halves) {
        const slot: SlotRef = { bayIndex: bay, half, rowIndex: row, zone: 'DECK', tierIndex: t };
        const type = pickType(half === 'BOTH' ? 2 : 1, slot, top);
        const c = makeContainer(type, ports[t], ports[t] === 0 ? 'IMPORT' : 'THROUGH');
        if (deps.validateLoading({ containerId: c.instance.containerId, type, grossMass: c.instance.grossMass }, slot).length) return;
        c.arrivalSlot = slot;
        stowage.place({ containerId: c.instance.containerId, slot, type, grossMass: c.instance.grossMass });
        containers.push(c);
        portIndex.set(c.instance.containerId, ports[t]);
      }
    }
  }

  // --- Exports: plan into the space left after discharge -----------------------
  const after = new Stowage(geometry);
  for (const u of stowage.all()) if (portIndex.get(u.containerId) !== 0) after.place(u);
  const plan = new CargoDependencySystem(geometry, after);
  const exportCount = Math.min(options.exports ?? 12, STAGING_LANES_X.length * vessel.bays);
  const exports: GeneratedContainer[] = [];
  for (let i = 0; i < exportCount; i++) {
    const dest = 1 + Math.floor(rng.next() * rotation.length);
    const want = rng.next() < 0.3 ? 1 : 2;
    let type = getContainerType(weighted(rng, TYPE_WEIGHTS));
    if (lengthUnits(type.size) !== want || !type.topStackable) type = getContainerType(want === 1 ? '20GP' : '40HC');
    exports.push(makeContainer(type, dest, 'EXPORT'));
  }
  // Furthest ports first so they end up lowest.
  exports.sort((a, b) => allPorts.indexOf(b.destination) - allPorts.indexOf(a.destination));

  const minPortBelow = (slot: SlotRef): number => {
    if (slot.tierIndex === 0) return Infinity;
    let m = Infinity;
    for (const h of slot.half === 'BOTH' ? ([0, 1] as const) : slot.half === 'FORE' ? ([0] as const) : ([1] as const)) {
      const u = after.unitAt(slot.bayIndex, slot.rowIndex, slot.zone, slot.tierIndex - 1, h);
      if (u) m = Math.min(m, portIndex.get(u.containerId) ?? Infinity);
    }
    return m;
  };
  const minHoldPort = (bay: number): number => {
    let m = Infinity;
    for (const r of geometry.rowsIn('HOLD')) for (const u of after.stack(bay, r, 'HOLD')) m = Math.min(m, portIndex.get(u.containerId) ?? Infinity);
    return m;
  };

  const planned: GeneratedContainer[] = [];
  for (const c of exports) {
    const dest = allPorts.indexOf(c.destination);
    const units = lengthUnits(c.instance.type.size);
    const halves: BayHalf[] = units === 2 ? ['BOTH'] : ['FORE', 'AFT'];
    let chosen: SlotRef | null = null;
    // Prefer the bays being worked anyway, hold first where the hatch is off.
    const bays = [...Array(vessel.bays).keys()].sort((a, b) => Number(hatchWorkBays.includes(b)) - Number(hatchWorkBays.includes(a)));
    search: for (const bay of bays) {
      const zones: StowZone[] = hatchWorkBays.includes(bay) ? ['HOLD', 'DECK'] : ['DECK'];
      for (const zone of zones) {
        for (const row of geometry.rowsIn(zone)) {
          for (const half of halves) {
            const tier = after.nextFreeTier(bay, row, zone, half);
            if (tier < 0) continue;
            const slot: SlotRef = { bayIndex: bay, half, rowIndex: row, zone, tierIndex: tier };
            if (minPortBelow(slot) < dest) continue;
            if (zone === 'DECK' && geometry.onHatch(row) && minHoldPort(bay) < dest) continue;
            if (zone === 'HOLD') plan.openHatches.add(bay);
            else plan.openHatches.delete(bay);
            const v = plan.validateLoading({ containerId: c.instance.containerId, type: c.instance.type, grossMass: c.instance.grossMass }, slot);
            plan.openHatches.delete(bay);
            if (v.length) continue;
            chosen = slot;
            break search;
          }
        }
      }
    }
    if (!chosen) continue;
    c.assignedSlot = chosen;
    after.place({ containerId: c.instance.containerId, slot: chosen, type: c.instance.type, grossMass: c.instance.grossMass });
    portIndex.set(c.instance.containerId, dest);
    planned.push(c);
  }

  // Executable order: bay by bay (in plan order of first appearance), hold before deck, lowest tier first.
  const zoneRank = (z: StowZone) => (z === 'HOLD' ? 0 : 1);
  planned.sort((a, b) => {
    const s = a.assignedSlot!;
    const t = b.assignedSlot!;
    return s.bayIndex - t.bayIndex || zoneRank(s.zone) - zoneRank(t.zone) || s.tierIndex - t.tierIndex || s.rowIndex - t.rowIndex;
  });

  // Stage exports on the quay near their bay.
  const spots: Array<{ x: number; z: number; label: string; used: boolean }> = [];
  for (let b = 0; b < vessel.bays; b++) {
    STAGING_LANES_X.forEach((x, lane) => spots.push({ x, z: geometry.bayCentreZ(b), label: `STAGING LANE ${lane + 1} / SPOT ${b + 1}`, used: false }));
  }
  for (const c of planned) {
    const z = geometry.bayCentreZ(c.assignedSlot!.bayIndex);
    const spot = spots.filter((s) => !s.used).sort((a, b) => Math.abs(a.z - z) - Math.abs(b.z - z) || a.x - b.x)[0];
    spot.used = true;
    c.staging = { x: spot.x, z: spot.z, label: spot.label };
    containers.push(c);
  }

  return { vessel, identity, port, rotation, containers, loadSequence: planned.map((c) => c.instance.containerId), hatchWorkBays };
};
