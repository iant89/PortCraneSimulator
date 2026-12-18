import type { TruckOverrides } from '../gameplay/trucks/TruckConfig';
import type { GroundCrewOverrides } from '../gameplay/crew/GroundCrewConfig';
import { CraneSimulation, interpolateCraneRenderState, type CraneSimulationOptions } from '../gameplay/simulation/CraneSimulation';
import { SimulationRunner } from '../engine/simulation/SimulationRunner';
import { getCraneGeneration } from '../gameplay/crane/cranePresets';
import { getContainerType, type ContainerInstance } from '../gameplay/cargo/ContainerTypes';
import { NEUTRAL_INPUT, type CraneInput } from '../gameplay/input/CraneInput';

export const container = (grossMass = 25000, typeId = '40GP', centreOfPressureOffset = 0): ContainerInstance => ({
  containerId: 'TEST 000001-0',
  type: getContainerType(typeId),
  grossMass,
  centreOfPressureOffset,
});

export const makeSim = (overrides: Partial<CraneSimulationOptions> = {}): CraneSimulation =>
  new CraneSimulation({
    crane: getCraneGeneration(1),
    container: container(),
    initialTrolleyPosition: 0,
    initialCableLength: 20,
    ...overrides,
  });

/** An input script: a function of simulation time. */
export type Script = (t: number) => Partial<CraneInput>;

export const scripted = (script: Script) => (t: number): CraneInput => ({ ...NEUTRAL_INPUT, ...script(t) });

/** Step a simulation directly at the physics rate for `seconds`. */
export const runFor = (sim: CraneSimulation, seconds: number, onStep?: (sim: CraneSimulation) => void): void => {
  const steps = Math.round(seconds / sim.dt);
  for (let i = 0; i < steps; i++) {
    sim.step(sim.dt);
    onStep?.(sim);
  }
};

/** Drive a simulation through the real render-loop machinery at a given frame-delta sequence. */
export const runWithFrames = (sim: CraneSimulation, seconds: number, frameDelta: (frame: number) => number) => {
  const runner = new SimulationRunner(sim, interpolateCraneRenderState);
  let elapsed = 0;
  let frame = 0;
  let last = runner.frame(0);
  while (elapsed < seconds - 1e-9) {
    const d = Math.min(frameDelta(frame++), seconds - elapsed);
    elapsed += d;
    last = runner.frame(d);
  }
  return { runner, render: last.renderState };
};

/** Peak absolute value of a sampled signal. */
export const peak = (values: number[]): number => values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** Times of upward zero crossings (linear interpolation). */
export const zeroCrossings = (times: number[], values: number[]): number[] => {
  const out: number[] = [];
  for (let i = 1; i < values.length; i++) {
    if (values[i - 1] < 0 && values[i] >= 0) {
      const f = -values[i - 1] / (values[i] - values[i - 1]);
      out.push(times[i - 1] + f * (times[i] - times[i - 1]));
    }
  }
  return out;
};

export const RAD = 180 / Math.PI;

/** A brisk ground crew for tests: same procedures, short times. */
export const FAST_CREW: GroundCrewOverrides = {
  crew: { walkSpeed: 5, climbSpeed: 2.5, inspectTime: 0.3, confirmTime: 0.2, signalTime: 0.2 },
  work: { turnbuckleSlacken: 0.3, rodRemove: 0.3, twistlockUnlock: 0.3, rodFit: 0.3, turnbuckleTighten: 0.3, twistlockLock: 0.3, cleatRelease: 0.3, cleatFit: 0.3 },
  hatch: { maxRate: 0.8, acceleration: 2 },
};

/** Brisk quay trucks for tests: same routes and procedures, quicker driving and driver work. */
export const FAST_TRUCKS: TruckOverrides = {
  drive: { roadSpeed: 14, laneSpeed: 9, acceleration: 3, braking: 3, lateralAccel: 4 },
  driver: { secureTime: 1, unlockTime: 1 },
  quay: { spawnHeadway: 1 },
};
