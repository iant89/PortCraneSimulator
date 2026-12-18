import { describe, expect, it } from 'vitest';
import { formatContainerId, isoCheckDigit, isValidContainerId } from '../gameplay/cargo/containerIds';
import { BERTH_PLACEMENT } from '../gameplay/cargo/ShipOperations';
import { generatePortCall, getVesselClass, VESSEL_CLASSES, type PortCallPlan } from '../gameplay/cargo/CargoGenerator';
import { CargoDependencySystem } from '../gameplay/cargo/CargoDependencySystem';
import { Stowage } from '../gameplay/cargo/Stowage';
import { getContainerType } from '../gameplay/cargo/ContainerTypes';
import { formatSlot, rowNumber, slotCode, VesselGeometry, type SlotRef } from '../gameplay/cargo/Vessel';

const feeder = getVesselClass('coastal-feeder');
const geometryFor = (id = 'coastal-feeder') => new VesselGeometry(getVesselClass(id), BERTH_PLACEMENT);

const unit = (id: string, typeId: string, slot: SlotRef, grossMass = 20000) => ({ containerId: id, slot, type: getContainerType(typeId), grossMass });

/** Empty feeder bay plan with its dependency system. */
const emptyPlan = () => {
  const g = geometryFor();
  const st = new Stowage(g);
  return { g, st, deps: new CargoDependencySystem(g, st) };
};

const s = (tierIndex: number, extra: Partial<SlotRef> = {}): SlotRef => ({ bayIndex: 2, half: 'BOTH', rowIndex: 4, zone: 'DECK', tierIndex, ...extra });

describe('container identification (spec §10.2)', () => {
  it('computes ISO 6346 check digits', () => {
    expect(isoCheckDigit('CSQU305438')).toBe(3);
    expect(isValidContainerId('CSQU 305438-3')).toBe(true);
    expect(isValidContainerId('CSQU 305438-4')).toBe(false);
    expect(isValidContainerId(formatContainerId('AML', 482731))).toBe(true);
  });
});

describe('bay plan numbering (spec §10, §11)', () => {
  it('numbers rows out from the centreline: odd to starboard, even to port', () => {
    expect([...Array(9).keys()].map((r) => rowNumber(r, 9))).toEqual([8, 6, 4, 2, 0, 1, 3, 5, 7]);
    expect([...Array(4).keys()].map((r) => rowNumber(r, 4))).toEqual([4, 2, 1, 3]);
  });

  it('numbers bays from the bow (even 40 ft, odd 20 ft halves) and tiers 02… in the hold, 82… on deck', () => {
    expect(slotCode(feeder, { bayIndex: 3, half: 'BOTH', rowIndex: 3, zone: 'HOLD', tierIndex: 2 })).toBe('140206');
    expect(formatSlot(feeder, { bayIndex: 0, half: 'AFT', rowIndex: 8, zone: 'DECK', tierIndex: 0 })).toBe('BAY 03 / ROW 07 / TIER 82');
  });
});

describe('cargo dependency graph (spec §12)', () => {
  it('Test I: rejects removing a lower container while cargo remains above (A → B → C → D)', () => {
    const { st, deps } = emptyPlan();
    ['D', 'C', 'B', 'A'].forEach((id, t) => st.place(unit(id, '40GP', s(t))));
    expect(deps.canDischarge('D')).toBe(false);
    expect(deps.containersAbove('D').map((u) => u.containerId)).toEqual(['C', 'B', 'A']);
    expect(deps.dischargeBlockers('D')).toEqual([{ kind: 'CONTAINER', containerId: 'C' }]);
    // The only legal order is top down.
    const order: string[] = [];
    while (st.count) {
      const free = ['A', 'B', 'C', 'D'].filter((id) => deps.canDischarge(id));
      expect(free).toHaveLength(1);
      order.push(free[0]);
      st.remove(free[0]);
    }
    expect(order).toEqual(['A', 'B', 'C', 'D']);
  });

  it('a 40 ft container on two 20s blocks both of them', () => {
    const { st, deps } = emptyPlan();
    st.place(unit('F', '20GP', s(0, { half: 'FORE' })));
    st.place(unit('R', '20GP', s(0, { half: 'AFT' })));
    st.place(unit('T', '40HC', s(1)));
    expect(deps.dischargeBlockers('F')).toEqual([{ kind: 'CONTAINER', containerId: 'T' }]);
    expect(deps.dischargeBlockers('R')).toEqual([{ kind: 'CONTAINER', containerId: 'T' }]);
    expect(deps.canDischarge('T')).toBe(true);
  });

  it('hold cargo waits for its hatch cover, which waits for the deck cargo on it', () => {
    const { g, st, deps } = emptyPlan();
    const row = g.holdRowOffset + 1;
    st.place(unit('H', '40GP', { bayIndex: 1, half: 'BOTH', rowIndex: row, zone: 'HOLD', tierIndex: 0 }));
    st.place(unit('D', '40GP', { bayIndex: 1, half: 'BOTH', rowIndex: row, zone: 'DECK', tierIndex: 0 }));
    st.place(unit('O', '40GP', { bayIndex: 1, half: 'BOTH', rowIndex: 0, zone: 'DECK', tierIndex: 0 }));
    expect(deps.dischargeBlockers('H')).toEqual([{ kind: 'HATCH', bayIndex: 1 }]);
    expect(deps.canOpenHatch(1)).toBe(false);
    expect(deps.dependencyGraph().get('H')).toEqual(['D']);
    st.remove('D');
    // The outboard row stands on pedestals, not on the hatch cover.
    expect(deps.canOpenHatch(1)).toBe(true);
    deps.openHatches.add(1);
    expect(deps.canDischarge('H')).toBe(true);
  });
});

describe('loading validation (spec §12.4)', () => {
  const candidate = (typeId: string, grossMass = 20000) => ({ containerId: 'X', type: getContainerType(typeId), grossMass });
  const codes = (v: Array<{ code: string }>) => v.map((x) => x.code);

  it('accepts a supported, assigned position', () => {
    const { st, deps } = emptyPlan();
    st.place(unit('A', '40GP', s(0)));
    expect(deps.validateLoading(candidate('40HC'), s(1), { assignedSlot: s(1) })).toEqual([]);
  });

  it('never allows an unsupported position', () => {
    const { deps } = emptyPlan();
    expect(codes(deps.validateLoading(candidate('40GP'), s(1)))).toContain('UNSUPPORTED');
  });

  it('rejects the wrong position, wrong size, 20 on 40 and occupied cells', () => {
    const { st, deps } = emptyPlan();
    st.place(unit('A', '40GP', s(0)));
    expect(codes(deps.validateLoading(candidate('40GP'), s(1), { assignedSlot: s(1, { rowIndex: 5 }) }))).toContain('ASSIGNED_POSITION');
    expect(codes(deps.validateLoading(candidate('20GP'), s(1)))).toContain('DIMENSIONS');
    expect(codes(deps.validateLoading(candidate('20GP'), s(1, { half: 'FORE' })))).toContain('STRUCTURAL');
    expect(codes(deps.validateLoading(candidate('40GP'), s(0)))).toContain('OCCUPIED');
  });

  it('enforces stack height, stack weight, reefer sockets and the hatch cover', () => {
    const { g, st, deps } = emptyPlan();
    expect(codes(deps.validateLoading(candidate('40GP'), s(3, { rowIndex: 0 })))).toContain('STACK_HEIGHT');
    st.place(unit('A', '40GP', s(0), 30000));
    st.place(unit('B', '40GP', s(1), 30000));
    st.place(unit('C', '40GP', s(2), 30000));
    expect(codes(deps.validateLoading(candidate('40GP', 15000), s(3)))).toContain('STACK_WEIGHT');
    expect(codes(deps.validateLoading(candidate('40RH'), s(3)))).toContain('NO_REEFER_SOCKET');
    const hold: SlotRef = { bayIndex: 0, half: 'BOTH', rowIndex: g.holdRowOffset, zone: 'HOLD', tierIndex: 0 };
    expect(codes(deps.validateLoading(candidate('40GP'), hold))).toContain('HATCH_CLOSED');
    deps.openHatches.add(0);
    expect(codes(deps.validateLoading(candidate('40GP'), { ...hold, zone: 'DECK' }))).toContain('HATCH_OPEN');
    expect(deps.validateLoading(candidate('40GP'), hold)).toEqual([]);
  });
});

/** Replay a whole port call on the bay plan alone: discharge every import, then load every export. */
const replay = (plan: PortCallPlan) => {
  const g = new VesselGeometry(plan.vessel, BERTH_PLACEMENT);
  const st = new Stowage(g);
  const deps = new CargoDependencySystem(g, st);
  const arrivals = plan.containers.filter((c) => c.arrivalSlot).sort((a, b) => a.arrivalSlot!.tierIndex - b.arrivalSlot!.tierIndex);
  for (const c of arrivals) {
    // Every arrival position was a legal stow.
    deps.openHatches.add(c.arrivalSlot!.bayIndex);
    if (c.arrivalSlot!.zone === 'DECK') deps.openHatches.delete(c.arrivalSlot!.bayIndex);
    expect(deps.validateLoading({ containerId: c.instance.containerId, type: c.instance.type, grossMass: c.instance.grossMass }, c.arrivalSlot!)).toEqual([]);
    st.place({ containerId: c.instance.containerId, slot: c.arrivalSlot!, type: c.instance.type, grossMass: c.instance.grossMass });
  }
  deps.openHatches.clear();
  const imports = new Set(plan.containers.filter((c) => c.direction === 'IMPORT').map((c) => c.instance.containerId));
  let guard = 0;
  while (imports.size && guard++ < 10000) {
    const free = [...imports].find((id) => deps.canDischarge(id));
    if (free) {
      st.remove(free);
      imports.delete(free);
      continue;
    }
    // Open a hatch whose deck is clear and which has imports below.
    const bay = [...imports].map((id) => st.get(id)!.slot).find((sl) => sl.zone === 'HOLD' && deps.canOpenHatch(sl.bayIndex))?.bayIndex;
    expect(bay, 'imports stuck behind cargo for later ports (restow needed)').toBeDefined();
    deps.openHatches.add(bay!);
  }
  for (const id of plan.loadSequence) {
    const c = plan.containers.find((x) => x.instance.containerId === id)!;
    const slot = c.assignedSlot!;
    if (slot.zone === 'HOLD') deps.openHatches.add(slot.bayIndex);
    else if (g.onHatch(slot.rowIndex)) deps.openHatches.delete(slot.bayIndex);
    expect(deps.validateLoading({ containerId: id, type: c.instance.type, grossMass: c.instance.grossMass }, slot, { assignedSlot: slot })).toEqual([]);
    st.place({ containerId: id, slot, type: c.instance.type, grossMass: c.instance.grossMass });
  }
  return { st, deps };
};

describe('port call generation (spec §11.3)', () => {
  for (const v of VESSEL_CLASSES) {
    for (const seed of [1, 7, 42]) {
      it(`${v.id} seed ${seed}: valid stowage, discharge without restows, executable load plan`, () => {
        const g = new VesselGeometry(v, BERTH_PLACEMENT);
        const plan = generatePortCall(v, g, { seed, exports: 12 });
        const ids = plan.containers.map((c) => c.instance.containerId);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.every(isValidContainerId)).toBe(true);
        expect(plan.containers.filter((c) => c.direction === 'IMPORT').length).toBeGreaterThan(5);
        expect(plan.containers.filter((c) => c.direction === 'THROUGH').length).toBeGreaterThan(50);
        expect(plan.loadSequence.length).toBeGreaterThan(6);
        for (const c of plan.containers) expect(c.instance.grossMass).toBeLessThanOrEqual(Math.min(30000, c.instance.type.maxGrossMass));
        replay(plan);
      });
    }
  }

  it('is deterministic for a seed', () => {
    const g = geometryFor();
    const a = generatePortCall(feeder, g, { seed: 5 });
    const b = generatePortCall(feeder, g, { seed: 5 });
    expect(a.containers.map((c) => c.instance.containerId)).toEqual(b.containers.map((c) => c.instance.containerId));
  });
});
