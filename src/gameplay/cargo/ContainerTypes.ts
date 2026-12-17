import type { BoxDimensions } from '../../engine/physics/aerodynamics';

export type ContainerSize = '20ft' | '40ft' | '45ft';

export interface ContainerTypeSpec {
  id: string;
  label: string;
  size: ContainerSize;
  /** ISO external dimensions, m. Length is along the container's long axis. */
  dimensions: BoxDimensions;
  /** Empty (tare) mass, kg. */
  tareMass: number;
  /** Maximum gross mass, kg. */
  maxGrossMass: number;
}

/** ISO 668 external dimensions and typical masses. */
export const CONTAINER_TYPES: readonly ContainerTypeSpec[] = [
  {
    id: '20GP',
    label: '20 ft standard',
    size: '20ft',
    dimensions: { length: 6.058, width: 2.438, height: 2.591 },
    tareMass: 2200,
    maxGrossMass: 30480,
  },
  {
    id: '40GP',
    label: '40 ft standard',
    size: '40ft',
    dimensions: { length: 12.192, width: 2.438, height: 2.591 },
    tareMass: 3750,
    maxGrossMass: 30480,
  },
  {
    id: '40HC',
    label: '40 ft high cube',
    size: '40ft',
    dimensions: { length: 12.192, width: 2.438, height: 2.896 },
    tareMass: 3900,
    maxGrossMass: 30480,
  },
];

export const getContainerType = (id: string): ContainerTypeSpec => {
  const t = CONTAINER_TYPES.find((c) => c.id === id);
  if (!t) throw new Error(`Unknown container type: ${id}`);
  return t;
};

/** A specific container being handled in the simulation. */
export interface ContainerInstance {
  containerId: string;
  type: ContainerTypeSpec;
  /** Gross mass (tare + cargo), kg. */
  grossMass: number;
  /** Distance of the cargo's centre of pressure from the geometric centre along the long axis, m. */
  centreOfPressureOffset: number;
}
