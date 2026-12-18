import type { PortCallOptions } from '../../gameplay/cargo/CargoGenerator';

/** Port calls the player can work at the berth (Stage 3 preview of the shift). */
export interface BerthScenario {
  id: string;
  label: string;
  description: string;
  vesselClassId: string;
  options: PortCallOptions;
}

export const BERTH_SCENARIOS: readonly BerthScenario[] = [
  {
    id: 'short',
    label: 'Short call',
    description: 'Coastal feeder. A handful of deck boxes off, a few exports on.',
    vesselClassId: 'coastal-feeder',
    options: { seed: 21, importShare: 0.04, exports: 4, hatchWorkBays: 0 },
  },
  {
    id: 'feeder',
    label: 'Feeder port call',
    description: 'Coastal feeder. Deck and hold discharge with a hatch cover off, then loading.',
    vesselClassId: 'coastal-feeder',
    options: { seed: 7, importShare: 0.12, exports: 10, hatchWorkBays: 1 },
  },
  {
    id: 'regional',
    label: 'Regional carrier',
    description: 'Eleven rows across, five tiers high. A long shift.',
    vesselClassId: 'regional-carrier',
    options: { seed: 42, importShare: 0.12, exports: 12, hatchWorkBays: 1 },
  },
];
