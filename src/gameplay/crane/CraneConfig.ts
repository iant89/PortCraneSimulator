/**
 * Crane balance parameters (spec §19.3, §32.2).
 *
 * Every value the physics uses comes from a CraneConfig, so balancing can be
 * changed in data (src/gameplay/data/crane-generations.json) or live in the
 * sandbox without touching physics code. All values are SI units.
 */
/**
 * Spring-applied, electrically released holding brake (fail-safe: it grips
 * whenever power is off). It holds a stopped drive, grips the moving drive on
 * an emergency stop, and slips if something pulls harder than it can hold.
 */
export interface HoldingBrakeConfig {
  /** Friction force the brake can hold, at the carriage or the rope, N. */
  force: number;
  /** Delay from de-energising to full grip, s. */
  setTime: number;
  /** Delay from energising to fully open, s. The drive holds the load meanwhile. */
  releaseTime: number;
}

/** Hoist emergency (drum) brake: a caliper on the rope drum itself. */
export interface EmergencyBrakeConfig {
  /** Friction force at the rope, N. */
  force: number;
  /** Delay from trip to full grip, s. */
  setTime: number;
  /** Trips when rope speed exceeds the drive's top speed by this factor. */
  overspeedFactor: number;
}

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
  /**
   * Extra retarding force available while slowing down, N: disc brakes or
   * regenerative braking working with the motors. Absent/0 = the drive
   * motors alone do the service braking.
   */
  serviceBrakeForce?: number;
  /** Time constant of the drive's speed regulator, s. */
  speedLoopTimeConstant: number;
  /** Speed below which the holding brake sets when the command is neutral, m/s. */
  brakeEngageSpeed: number;
  /** Holding brakes on the drive motors; defaults from the motor rating when absent. */
  holdingBrake?: HoldingBrakeConfig;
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
  /** Motor-shaft holding brakes; defaults from the rated load when absent. */
  holdingBrake?: HoldingBrakeConfig;
  /** Drum emergency brake; defaults from the rated load when absent. */
  emergencyBrake?: EmergencyBrakeConfig;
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

/**
 * Operator cab equipment (spec §19.2 OPERATOR CAB). Instrumentation levels:
 * 0 analogue gauges and lamps, 1 digital readouts, 2 crane management
 * terminal, 3 load monitoring with sway trace.
 */
export interface CabConfig {
  instrumentation: 0 | 1 | 2 | 3;
  /** Trolley-mounted CCTV looking down the ropes at the spreader. */
  cctv: boolean;
  /** Heated, wiped floor window (night and rain visibility). */
  floorWindow: boolean;
}

/** Crane-mounted floodlights (spec §19.2 LIGHTING), luminous intensity straight down, cd. */
export interface CraneLightingConfig {
  /** Total of all boom floodlights. */
  boomIntensityCd: number;
  /** Total of the trolley work lights. */
  workIntensityCd: number;
}

/** How the crane is built and painted (spec §19.4: different structural appearance). */
export interface CraneAppearance {
  /** Riveted lattice boom (older cranes) or welded box girders. */
  boom: 'lattice' | 'box';
  /** Main structure paint, hex. */
  paint: string;
  /** Stays, stripes and trim, hex. */
  accent: string;
  /** Trolley and cab shell, hex. */
  trolley: string;
  cab: 'classic' | 'modern' | 'panoramic';
}

/** Ship-to-shore crane size classes, by the ship width (rows across) they can reach. */
export type StsSizeClass = 'panamax' | 'post-panamax' | 'super-post-panamax' | 'megamax';

/**
 * How the crane is built: boom configuration and size class.
 * articulated: the outer boom hinges up at a knuckle above the waterside legs
 * (a low raised height); raised: the whole boom luffs up about the A-frame.
 */
export interface CraneDesign {
  boomConfig: 'articulated' | 'raised';
  sizeClass: StsSizeClass;
  /** Container rows across a ship the trolley can reach. */
  rowsOutreach: number;
  /** Outreach past the waterside rail, m (nominal). */
  outreach: number;
  /** Lift height above the rail, m (nominal). */
  liftHeight: number;
}

export interface CraneConfig {
  id: string;
  name: string;
  generation: number;
  description: string;
  /** Boom configuration and size class; defaults from the generation when absent. */
  design?: CraneDesign;
  trolley: LinearDriveConfig;
  gantry: GantryConfig;
  hoist: HoistConfig;
  cable: CableConfig;
  structure: StructureConfig;
  spreader: SpreaderCapabilityConfig;
  /** Anti-sway level installed on this crane (independently upgradeable, spec §32.4). */
  antiSwayLevel: AntiSwayLevel;
  /** Cab equipment; defaults from the generation when absent. */
  cab?: CabConfig;
  /** Crane floodlights; defaults from the environment data when absent. */
  lighting?: CraneLightingConfig;
  /** Structure and paint; defaults from the generation when absent. */
  appearance?: CraneAppearance;
}

const DEFAULT_CABS: CabConfig[] = [
  { instrumentation: 0, cctv: false, floorWindow: false },
  { instrumentation: 1, cctv: false, floorWindow: true },
  { instrumentation: 2, cctv: false, floorWindow: true },
  { instrumentation: 3, cctv: true, floorWindow: true },
  { instrumentation: 3, cctv: true, floorWindow: true },
];

const DEFAULT_LOOKS: CraneAppearance[] = [
  { boom: 'lattice', paint: '#b8402f', accent: '#ece6d8', trolley: '#5d5348', cab: 'classic' },
  { boom: 'lattice', paint: '#d88a1c', accent: '#2f3a44', trolley: '#3f4a55', cab: 'classic' },
  { boom: 'box', paint: '#d9dde0', accent: '#c23b2a', trolley: '#3d5f86', cab: 'modern' },
  { boom: 'box', paint: '#e9ecef', accent: '#1d6fb8', trolley: '#1f3d63', cab: 'panoramic' },
  { boom: 'box', paint: '#f4f5f6', accent: '#0f8a6a', trolley: '#202a33', cab: 'panoramic' },
];

const genIndex = (c: CraneConfig) => Math.min(4, Math.max(0, Math.round(c.generation) - 1));

const DEFAULT_DESIGNS: CraneDesign[] = [
  { boomConfig: 'articulated', sizeClass: 'panamax', rowsOutreach: 13, outreach: 37, liftHeight: 34 },
  { boomConfig: 'raised', sizeClass: 'post-panamax', rowsOutreach: 18, outreach: 47, liftHeight: 38 },
  { boomConfig: 'raised', sizeClass: 'super-post-panamax', rowsOutreach: 22, outreach: 61, liftHeight: 42 },
  { boomConfig: 'raised', sizeClass: 'megamax', rowsOutreach: 24, outreach: 70, liftHeight: 49 },
  { boomConfig: 'raised', sizeClass: 'megamax', rowsOutreach: 26, outreach: 75, liftHeight: 52 },
];

export const SIZE_CLASS_NAMES: Record<StsSizeClass, string> = {
  panamax: 'Panamax',
  'post-panamax': 'Post-Panamax',
  'super-post-panamax': 'Super Post-Panamax',
  megamax: 'Megamax',
};

export const cabOf = (c: CraneConfig): CabConfig => c.cab ?? DEFAULT_CABS[genIndex(c)];
export const designOf = (c: CraneConfig): CraneDesign => c.design ?? DEFAULT_DESIGNS[genIndex(c)];

/** The drive's holding brake (every crane has one; older configs get one sized from the motors). */
export const holdingBrakeOf = (d: LinearDriveConfig): HoldingBrakeConfig =>
  d.holdingBrake ?? { force: Math.max(1.5 * d.motorMaxForce, d.mass * d.emergencyBraking * 1.1), setTime: 0.25, releaseTime: 0.2 };

const ratedWeight = (h: HoistConfig, spreaderMass: number) => (h.ratedCapacity + spreaderMass) * 9.81;
/** The hoist's motor-shaft holding brake (rated about 1.6× the rated load by default). */
export const hoistHoldingBrakeOf = (h: HoistConfig, spreaderMass: number): HoldingBrakeConfig =>
  h.holdingBrake ?? { force: 1.6 * ratedWeight(h, spreaderMass), setTime: 0.3, releaseTime: 0.25 };
/** The hoist's emergency drum brake. */
export const hoistEmergencyBrakeOf = (h: HoistConfig, spreaderMass: number): EmergencyBrakeConfig =>
  h.emergencyBrake ?? { force: 1.8 * ratedWeight(h, spreaderMass), setTime: 0.18, overspeedFactor: 1.15 };
export const appearanceOf = (c: CraneConfig): CraneAppearance => c.appearance ?? DEFAULT_LOOKS[genIndex(c)];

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
    if (d.holdingBrake) checkBrake(`${name}.holdingBrake`, d.holdingBrake);
  };
  const checkBrake = (name: string, b: { force: number; setTime: number; releaseTime?: number }) => {
    need(isPositive(b.force), `${name}.force must be > 0`);
    need(isNonNegative(b.setTime), `${name}.setTime must be >= 0`);
    if (b.releaseTime !== undefined) need(isNonNegative(b.releaseTime), `${name}.releaseTime must be >= 0`);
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
  if (h.holdingBrake) checkBrake('hoist.holdingBrake', h.holdingBrake);
  if (h.emergencyBrake) {
    checkBrake('hoist.emergencyBrake', h.emergencyBrake);
    need(h.emergencyBrake.overspeedFactor > 1, 'hoist.emergencyBrake.overspeedFactor must be > 1');
  }
  // Brakes must hold the rated load (spec §32.4: no upgrade outruns the brakes).
  const sm = config.structure.spreaderMass;
  need(hoistHoldingBrakeOf(h, sm).force >= ratedWeight(h, sm) * 1.25, 'hoist.holdingBrake.force must hold 1.25× the rated load');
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
  if (config.cab) need([0, 1, 2, 3].includes(config.cab.instrumentation), 'cab.instrumentation must be 0..3');
  if (config.lighting) {
    need(isNonNegative(config.lighting.boomIntensityCd), 'lighting.boomIntensityCd must be >= 0');
    need(isNonNegative(config.lighting.workIntensityCd), 'lighting.workIntensityCd must be >= 0');
  }
  need(config.spreader.compatibleSizes.length > 0, 'spreader.compatibleSizes must not be empty');
  need(isPositive(config.spreader.twistlockTime), 'spreader.twistlockTime must be > 0');
  return errors;
};

/** Deep copy so live edits never mutate shared preset data. */
export const cloneCraneConfig = (config: CraneConfig): CraneConfig => structuredClone(config);
