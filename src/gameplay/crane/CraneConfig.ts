/**
 * Crane balance parameters (spec §19.3, §32.2).
 *
 * Every value the physics uses comes from a CraneConfig, so balancing can be
 * changed in data (src/gameplay/data/crane-generations.json) or live in the
 * sandbox without touching physics code. All values are SI units.
 */
export interface LinearDriveConfig {
  /** Maximum carriage speed, m/s. */
  maxSpeed: number;
  /** Maximum commanded acceleration, m/s². */
  maxAcceleration: number;
  /** Maximum service braking deceleration, m/s². */
  maxBraking: number;
  /** Emergency-stop braking deceleration, m/s². */
  emergencyBraking: number;
  /** Mass of the moving carriage, kg. */
  mass: number;
  /** Peak tractive force the drive motors can deliver, N. */
  motorMaxForce: number;
  /** Time constant of the motor's torque response, s (old motors are sluggish). */
  motorResponseTime: number;
  /** Time constant of the drive's speed regulator, s. */
  speedLoopTimeConstant: number;
  /** Speed below which the holding brake sets when the command is neutral, m/s. */
  brakeEngageSpeed: number;
  /** Travel limits, m. */
  travelMin: number;
  travelMax: number;
}

export interface GantryConfig extends LinearDriveConfig {
  /** Whether lateral (gantry) positioning is available on this crane. */
  supported: boolean;
}

export interface HoistConfig {
  /** Raising speed with only the spreader attached, m/s. */
  maxRaiseSpeedEmpty: number;
  /** Raising speed at rated load, as a fraction of the empty speed. */
  ratedLoadSpeedFactor: number;
  /** Maximum lowering speed, m/s. */
  maxLowerSpeed: number;
  /** Rope speed change limits, m/s². */
  maxAcceleration: number;
  maxDeceleration: number;
  emergencyDeceleration: number;
  /** Time constant of the hoist motor's torque response, s. */
  motorResponseTime: number;
  /** Time constant of the hoist speed regulator, s. */
  speedLoopTimeConstant: number;
  /** Cable length limits (sheave to spreader), m. */
  minCableLength: number;
  maxCableLength: number;
  /** Rated container payload under the spreader, kg. */
  ratedCapacity: number;
  /** Overload trips when measured payload exceeds ratedCapacity × this factor. */
  overloadTripFactor: number;
  /** Slack-rope protection stops lowering when this much rope is slack, m. */
  slackRopeLimit: number;
}

export interface CableConfig {
  /** Combined axial stiffness E·A of all falls of rope, N. */
  axialStiffness: number;
  /** Damping ratio of the rope's axial vibration. */
  dampingRatio: number;
  /** Spread of the rope attachment points on the headblock, m. Wider resists twisting. */
  ropeSpread: number;
  /** Damping ratio of the load's twisting mode. */
  yawDampingRatio: number;
}

export interface StructureConfig {
  /** Height of the trolley rope sheaves above the ground, m. */
  suspensionHeight: number;
  /** Mass of the spreader and headblock, kg. */
  spreaderMass: number;
  /** Height of the spreader frame, m. */
  spreaderHeight: number;
  /** How far below quay level the spreader can reach (into a ship's holds), m. */
  liftBelowQuay: number;
}

export interface SpreaderCapabilityConfig {
  /** Container lengths the spreader can telescope to. */
  compatibleSizes: Array<'20ft' | '40ft' | '45ft'>;
  /** Time for twistlocks to rotate, s. */
  twistlockTime: number;
  /** Lateral misalignment the guides can absorb when landing, m. */
  alignmentTolerance: number;
  alignmentAssist: boolean;
}

export type AntiSwayLevel = 0 | 1 | 2 | 3 | 4;

export interface CraneConfig {
  id: string;
  name: string;
  generation: number;
  description: string;
  trolley: LinearDriveConfig;
  gantry: GantryConfig;
  hoist: HoistConfig;
  cable: CableConfig;
  structure: StructureConfig;
  spreader: SpreaderCapabilityConfig;
  /** Anti-sway level installed on this crane (independently upgradeable, spec §32.4). */
  antiSwayLevel: AntiSwayLevel;
}

const isPositive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Validate a configuration; returns a list of problems (empty when valid). */
export const validateCraneConfig = (config: CraneConfig): string[] => {
  const errors: string[] = [];
  const need = (ok: boolean, message: string) => {
    if (!ok) errors.push(`${config.id}: ${message}`);
  };

  const checkDrive = (name: string, d: LinearDriveConfig) => {
    for (const key of [
      'maxSpeed',
      'maxAcceleration',
      'maxBraking',
      'emergencyBraking',
      'mass',
      'motorMaxForce',
      'speedLoopTimeConstant',
    ] as const) {
      need(isPositive(d[key]), `${name}.${key} must be > 0`);
    }
    need(isNonNegative(d.motorResponseTime), `${name}.motorResponseTime must be >= 0`);
    need(isNonNegative(d.brakeEngageSpeed), `${name}.brakeEngageSpeed must be >= 0`);
    need(d.travelMax > d.travelMin, `${name}.travelMax must exceed travelMin`);
    need(d.emergencyBraking >= d.maxBraking, `${name}.emergencyBraking must be >= maxBraking`);
  };

  checkDrive('trolley', config.trolley);
  checkDrive('gantry', config.gantry);

  const h = config.hoist;
  for (const key of [
    'maxRaiseSpeedEmpty',
    'ratedLoadSpeedFactor',
    'maxLowerSpeed',
    'maxAcceleration',
    'maxDeceleration',
    'emergencyDeceleration',
    'speedLoopTimeConstant',
    'minCableLength',
    'maxCableLength',
    'ratedCapacity',
    'overloadTripFactor',
    'slackRopeLimit',
  ] as const) {
    need(isPositive(h[key]), `hoist.${key} must be > 0`);
  }
  need(h.ratedLoadSpeedFactor <= 1, 'hoist.ratedLoadSpeedFactor must be <= 1');
  need(h.maxCableLength > h.minCableLength, 'hoist.maxCableLength must exceed minCableLength');
  need(
    h.maxCableLength < config.structure.suspensionHeight + config.structure.liftBelowQuay,
    'hoist.maxCableLength must be shorter than structure.suspensionHeight + liftBelowQuay',
  );

  need(isPositive(config.cable.axialStiffness), 'cable.axialStiffness must be > 0');
  need(isNonNegative(config.cable.dampingRatio), 'cable.dampingRatio must be >= 0');
  need(isPositive(config.cable.ropeSpread), 'cable.ropeSpread must be > 0');
  need(isNonNegative(config.cable.yawDampingRatio), 'cable.yawDampingRatio must be >= 0');

  need(isPositive(config.structure.suspensionHeight), 'structure.suspensionHeight must be > 0');
  need(isPositive(config.structure.spreaderMass), 'structure.spreaderMass must be > 0');
  need(isPositive(config.structure.spreaderHeight), 'structure.spreaderHeight must be > 0');
  need(isNonNegative(config.structure.liftBelowQuay), 'structure.liftBelowQuay must be >= 0');

  need([0, 1, 2, 3, 4].includes(config.antiSwayLevel), 'antiSwayLevel must be 0..4');
  return errors;
};

/** Deep copy so live edits never mutate shared preset data. */
export const cloneCraneConfig = (config: CraneConfig): CraneConfig => structuredClone(config);
