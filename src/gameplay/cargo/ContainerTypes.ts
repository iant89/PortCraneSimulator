import type { BoxDimensions } from '../../engine/physics/aerodynamics';

export type ContainerSize = '20ft' | '40ft' | '45ft';

/** Construction family (spec §10.1). */
export type ContainerKind = 'dry' | 'highCube' | 'reefer' | 'openTop' | 'tank' | 'flatRack';

export interface ContainerTypeSpec {
  id: string;
  label: string;
  size: ContainerSize;
  kind: ContainerKind;
  /** ISO 6346 size-type code, e.g. 22G1, 45R1. */
  isoCode: string;
  /** ISO external dimensions, m. Length is along the container's long axis. */
  dimensions: BoxDimensions;
  /** Empty (tare) mass, kg. */
  tareMass: number;
  /** Maximum gross mass, kg. */
  maxGrossMass: number;
  /** Needs a reefer power socket wherever it is stowed. */
  requiresPower: boolean;
  /** Another container may be stacked on top (false for flat racks carrying out-of-gauge cargo). */
  topStackable: boolean;
}

const STD = { length20: 6.058, length40: 12.192, width: 2.438, height: 2.591, heightHC: 2.896 };

/** ISO 668 external dimensions and typical masses. */
export const CONTAINER_TYPES: readonly ContainerTypeSpec[] = [
  { id: '20GP', label: '20 ft standard', size: '20ft', kind: 'dry', isoCode: '22G1', dimensions: { length: STD.length20, width: STD.width, height: STD.height }, tareMass: 2200, maxGrossMass: 30480, requiresPower: false, topStackable: true },
  { id: '40GP', label: '40 ft standard', size: '40ft', kind: 'dry', isoCode: '42G1', dimensions: { length: STD.length40, width: STD.width, height: STD.height }, tareMass: 3750, maxGrossMass: 30480, requiresPower: false, topStackable: true },
  { id: '40HC', label: '40 ft high cube', size: '40ft', kind: 'highCube', isoCode: '45G1', dimensions: { length: STD.length40, width: STD.width, height: STD.heightHC }, tareMass: 3900, maxGrossMass: 30480, requiresPower: false, topStackable: true },
  { id: '20RF', label: '20 ft reefer', size: '20ft', kind: 'reefer', isoCode: '22R1', dimensions: { length: STD.length20, width: STD.width, height: STD.height }, tareMass: 3050, maxGrossMass: 30480, requiresPower: true, topStackable: true },
  { id: '40RH', label: '40 ft high cube reefer', size: '40ft', kind: 'reefer', isoCode: '45R1', dimensions: { length: STD.length40, width: STD.width, height: STD.heightHC }, tareMass: 4800, maxGrossMass: 34000, requiresPower: true, topStackable: true },
  { id: '20OT', label: '20 ft open top', size: '20ft', kind: 'openTop', isoCode: '22U1', dimensions: { length: STD.length20, width: STD.width, height: STD.height }, tareMass: 2350, maxGrossMass: 30480, requiresPower: false, topStackable: true },
  { id: '40OT', label: '40 ft open top', size: '40ft', kind: 'openTop', isoCode: '42U1', dimensions: { length: STD.length40, width: STD.width, height: STD.height }, tareMass: 3850, maxGrossMass: 30480, requiresPower: false, topStackable: true },
  { id: '20TK', label: '20 ft tank', size: '20ft', kind: 'tank', isoCode: '22T6', dimensions: { length: STD.length20, width: STD.width, height: STD.height }, tareMass: 3650, maxGrossMass: 36000, requiresPower: false, topStackable: true },
  { id: '40FR', label: '40 ft flat rack', size: '40ft', kind: 'flatRack', isoCode: '45P3', dimensions: { length: STD.length40, width: STD.width, height: STD.height }, tareMass: 5200, maxGrossMass: 45000, requiresPower: false, topStackable: false },
];

export const getContainerType = (id: string): ContainerTypeSpec => {
  const t = CONTAINER_TYPES.find((c) => c.id === id);
  if (!t) throw new Error(`Unknown container type: ${id}`);
  return t;
};

/** Nominal length class in 20 ft units: a 40 ft container spans two 20 ft cells. */
export const lengthUnits = (size: ContainerSize): 1 | 2 => (size === '20ft' ? 1 : 2);

/** A specific container being handled in the simulation. */
export interface ContainerInstance {
  containerId: string;
  type: ContainerTypeSpec;
  /** Gross mass (tare + cargo), kg. */
  grossMass: number;
  /** Distance of the cargo's centre of pressure from the geometric centre along the long axis, m. */
  centreOfPressureOffset: number;
}
