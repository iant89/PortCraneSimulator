import data from '../data/career.json';
import { cabOf, designOf, holdingBrakeOf, hoistEmergencyBrakeOf, hoistHoldingBrakeOf, SIZE_CLASS_NAMES, validateCraneConfig, type AntiSwayLevel, type CraneConfig } from '../crane/CraneConfig';
import { getCranePreset } from '../crane/cranePresets';

/**
 * Crane models for sale and the upgrades that can be fitted to them
 * (spec §19, §23.1, §32.4). Everything here is balancing data
 * (src/gameplay/data/career.json); this module only knows how to turn a
 * model plus its fitted upgrades into the CraneConfig the physics runs.
 *
 * Upgrades change real simulation parameters, never a bonus multiplier on
 * the result: a motor upgrade raises the drive's force, speed and response,
 * a rope upgrade raises the rope stiffness and the safe working load. Each
 * model has structural limits; a 'toward' effect moves a parameter from the
 * model's factory value toward that limit and never past it, so no upgrade
 * turns an old crane into a new one (spec §32.4).
 */

export type UpgradeCategoryId = 'motors' | 'braking' | 'hoist' | 'cable' | 'spreader' | 'antiSway' | 'cab' | 'lighting';

export const UPGRADE_CATEGORIES: readonly UpgradeCategoryId[] = ['motors', 'braking', 'hoist', 'cable', 'spreader', 'antiSway', 'cab', 'lighting'];

export type UpgradeEffect =
  /** Move a numeric parameter from the factory value toward the model's limit by `value` (0..1). */
  | { path: string; mode: 'toward'; value: number }
  /** Raise a number (or switch on a flag) to at least `value`. */
  | { path: string; mode: 'atLeast'; value: number | boolean }
  /** Add an entry to a list (e.g. a container size the spreader takes). */
  | { path: string; mode: 'include'; value: string };

export interface UpgradeTier {
  name: string;
  description: string;
  /** Price on the starting crane, USD; scaled by the model's upgradeCostFactor. */
  price: number;
  /** Cumulative: the highest fitted tier's effects describe the category completely. */
  effects: UpgradeEffect[];
}

export interface UpgradeCategory {
  id: UpgradeCategoryId;
  label: string;
  summary: string;
  tiers: UpgradeTier[];
}

export interface CraneModel {
  craneId: string;
  price: number;
  blurb: string;
  /** Highest anti-sway level the model's drives and sensors can carry. */
  antiSwayMax: AntiSwayLevel;
  upgradeCostFactor: number;
  /** Factory floodlight fit. */
  lighting: { boomIntensityCd: number; workIntensityCd: number };
  /** Structural and drive limits for 'toward' effects, by parameter path. */
  limits: Record<string, number>;
}

export type FittedUpgrades = Partial<Record<UpgradeCategoryId, number>>;

const catalogue = data as unknown as { startingCrane: string; startingBalance: number; models: CraneModel[]; upgrades: UpgradeCategory[] };

export const STARTING_CRANE = catalogue.startingCrane;
export const STARTING_BALANCE = catalogue.startingBalance;
export const CRANE_MODELS: readonly CraneModel[] = catalogue.models;
export const UPGRADES: readonly UpgradeCategory[] = catalogue.upgrades;

/** Crane ids used before the STS crane types replaced the generic generations (old saves). */
export const LEGACY_CRANE_IDS: Readonly<Record<string, string>> = {
  'gen1-legacy-mechanical': 'sts-articulated-panamax',
  'gen2-refurbished': 'sts-raised-post-panamax',
  'gen3-modern': 'sts-super-post-panamax',
  'gen4-advanced': 'sts-megamax-24',
  'gen5-premium': 'sts-megamax-26',
};

/** The current id for a stored crane id (old saves name cranes by their former ids). */
export const canonicalCraneId = (craneId: string): string => LEGACY_CRANE_IDS[craneId] ?? craneId;

export const getModel = (craneId: string): CraneModel => {
  const m = CRANE_MODELS.find((x) => x.craneId === craneId);
  if (!m) throw new Error(`Unknown crane model: ${craneId}`);
  return m;
};

export const getCategory = (id: UpgradeCategoryId): UpgradeCategory => {
  const c = UPGRADES.find((x) => x.id === id);
  if (!c) throw new Error(`Unknown upgrade category: ${id}`);
  return c;
};

/** Price of a tier (1-based) on a model, USD. */
export const tierPrice = (model: CraneModel, category: UpgradeCategoryId, tier: number): number =>
  Math.round((getCategory(category).tiers[tier - 1].price * model.upgradeCostFactor) / 100) * 100;

type Obj = Record<string, unknown>;
const read = (o: Obj, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v as Obj | undefined)?.[k], o);
const write = (o: Obj, path: string, value: unknown): void => {
  const keys = path.split('.');
  let t = o;
  for (const k of keys.slice(0, -1)) t = (t[k] ??= {}) as Obj;
  t[keys[keys.length - 1]] = value;
};

/** The model's factory configuration, with its cab and floodlight fit filled in. */
export const factoryConfig = (craneId: string): CraneConfig => {
  const model = getModel(craneId);
  const c = getCranePreset(craneId);
  c.cab = { ...cabOf(c) };
  c.lighting = { ...model.lighting };
  return c;
};

/** Is a tier's effect already met by the factory fit (nothing to buy)? */
export const tierRedundant = (craneId: string, category: UpgradeCategoryId, tier: number): boolean => {
  const before = buildCraneConfig(craneId, { [category]: tier - 1 });
  const after = buildCraneConfig(craneId, { [category]: tier });
  return JSON.stringify(before) === JSON.stringify(after);
};

/** A tier the model cannot carry (anti-sway above what its drives and sensors take). */
export const tierBlocked = (craneId: string, category: UpgradeCategoryId, tier: number): string | null => {
  if (category !== 'antiSway') return null;
  const model = getModel(craneId);
  return tier > model.antiSwayMax ? `Exceeds this crane's anti-sway limit (max level ${model.antiSwayMax})` : null;
};

/** The tiers actually offered for a crane: factory-fit and unsupported tiers are omitted. */
export const purchasableTiers = (craneId: string, category: UpgradeCategoryId): number[] =>
  getCategory(category).tiers
    .map((_, index) => index + 1)
    .filter((tier) => !tierBlocked(craneId, category, tier) && !tierRedundant(craneId, category, tier));

/**
 * Build the crane the physics will run: the model's factory configuration
 * with the fitted upgrades applied. Where two categories move the same
 * parameter (the hoist and the ropes both rate the safe working load) the
 * weaker of the two decides.
 */
export const buildCraneConfig = (craneId: string, fitted: FittedUpgrades = {}): CraneConfig => {
  const model = getModel(craneId);
  const base = factoryConfig(craneId);
  const out = structuredClone(base) as unknown as Obj;

  // 'toward' paths: the fraction each category reaches, and which categories touch each path.
  const toward = new Map<string, Map<UpgradeCategoryId, number>>();
  for (const cat of UPGRADES) {
    for (const tier of cat.tiers) for (const e of tier.effects) if (e.mode === 'toward') (toward.get(e.path) ?? toward.set(e.path, new Map()).get(e.path)!).set(cat.id, 0);
  }
  for (const cat of UPGRADES) {
    let n = Math.max(0, Math.min(cat.tiers.length, Math.floor(fitted[cat.id] ?? 0)));
    if (cat.id === 'antiSway') n = Math.min(n, model.antiSwayMax);
    if (n === 0) continue;
    for (const e of cat.tiers[n - 1].effects) {
      if (e.mode === 'toward') toward.get(e.path)!.set(cat.id, Math.max(0, Math.min(1, e.value)));
      else if (e.mode === 'atLeast') {
        const cur = read(out, e.path);
        if (typeof e.value === 'boolean') write(out, e.path, Boolean(cur) || e.value);
        else write(out, e.path, Math.max(typeof cur === 'number' ? cur : 0, e.value));
      } else {
        const cur = (read(out, e.path) as string[] | undefined) ?? [];
        if (!cur.includes(e.value)) write(out, e.path, [...cur, e.value]);
      }
    }
  }
  for (const [path, byCat] of toward) {
    const limit = model.limits[path];
    // A parameter the factory crane lacks (e.g. no service brakes) starts from zero.
    const raw = read(base as unknown as Obj, path);
    const from = raw === undefined ? 0 : raw;
    if (limit === undefined || typeof from !== 'number') continue;
    const f = Math.min(...byCat.values());
    if (f > 0) write(out, path, from + (limit - from) * f);
  }

  const c = out as unknown as CraneConfig;
  c.antiSwayLevel = Math.min(model.antiSwayMax, Math.max(base.antiSwayLevel, c.antiSwayLevel)) as AntiSwayLevel;
  // Emergency braking never weaker than service braking.
  for (const d of [c.trolley, c.gantry]) d.emergencyBraking = Math.max(d.emergencyBraking, d.maxBraking);
  c.hoist.emergencyDeceleration = Math.max(c.hoist.emergencyDeceleration, c.hoist.maxDeceleration);
  const errors = validateCraneConfig(c);
  if (errors.length) throw new Error(`Upgrade produced an invalid crane:\n${errors.join('\n')}`);
  return c;
};

/** One line of the stat sheet: what the operator will feel. */
export interface CraneStat {
  id: string;
  label: string;
  value: number | string;
  unit: string;
  /** Higher is better (for arrows in the workshop). */
  better: 'higher' | 'lower' | 'none';
}

const ANTI_SWAY_NAMES = ['Manual', 'Basic assist', 'Automatic', 'Predictive', 'Precision'];
const INSTRUMENT_NAMES = ['Analogue gauges', 'Digital readouts', 'CMS terminal', 'Load monitor + CCTV'];

export const craneStats = (c: CraneConfig): CraneStat[] => {
  const cab = cabOf(c);
  const design = designOf(c);
  const sm = c.structure.spreaderMass;
  const ratedWeight = (c.hoist.ratedCapacity + sm) * 9.81;
  const round2 = (v: number) => Math.round(v * 100) / 100;
  return [
    { id: 'type', label: 'Type', value: `${SIZE_CLASS_NAMES[design.sizeClass]} · ${design.boomConfig === 'articulated' ? 'articulated boom' : 'raised boom'}`, unit: '', better: 'none' },
    { id: 'outreach', label: 'Outreach', value: `${design.rowsOutreach} rows · ${design.outreach} m`, unit: '', better: 'none' },
    { id: 'liftHeight', label: 'Lift height above rail', value: design.liftHeight, unit: 'm', better: 'higher' },
    { id: 'trolleySpeed', label: 'Trolley speed', value: c.trolley.maxSpeed, unit: 'm/s', better: 'higher' },
    { id: 'trolleyAccel', label: 'Trolley acceleration', value: c.trolley.maxAcceleration, unit: 'm/s²', better: 'higher' },
    { id: 'trolleyResponse', label: 'Drive response', value: c.trolley.motorResponseTime, unit: 's', better: 'lower' },
    { id: 'trolleyBraking', label: 'Trolley braking', value: c.trolley.maxBraking, unit: 'm/s²', better: 'higher' },
    { id: 'brakeSet', label: 'Holding brake set time', value: round2(Math.max(holdingBrakeOf(c.trolley).setTime, holdingBrakeOf(c.gantry).setTime, hoistHoldingBrakeOf(c.hoist, sm).setTime)), unit: 's', better: 'lower' },
    { id: 'hoistBrake', label: 'Hoist brakes (holding + drum)', value: `${round2(hoistHoldingBrakeOf(c.hoist, sm).force / ratedWeight)}× + ${round2(hoistEmergencyBrakeOf(c.hoist, sm).force / ratedWeight)}× rated load`, unit: '', better: 'none' },
    { id: 'gantrySpeed', label: 'Gantry speed', value: c.gantry.maxSpeed, unit: 'm/s', better: 'higher' },
    { id: 'hoistSpeed', label: 'Hoist speed (empty)', value: c.hoist.maxRaiseSpeedEmpty, unit: 'm/s', better: 'higher' },
    { id: 'hoistLoaded', label: 'Hoist speed (rated load)', value: c.hoist.maxRaiseSpeedEmpty * c.hoist.ratedLoadSpeedFactor, unit: 'm/s', better: 'higher' },
    { id: 'lowerSpeed', label: 'Lowering speed', value: c.hoist.maxLowerSpeed, unit: 'm/s', better: 'higher' },
    { id: 'capacity', label: 'Safe working load', value: c.hoist.ratedCapacity / 1000, unit: 't', better: 'higher' },
    { id: 'stiffness', label: 'Rope stiffness (EA)', value: c.cable.axialStiffness / 1e6, unit: 'MN', better: 'higher' },
    { id: 'twistlock', label: 'Twistlock time', value: c.spreader.twistlockTime, unit: 's', better: 'lower' },
    { id: 'sizes', label: 'Spreader', value: `${c.spreader.compatibleSizes.join(' / ')}${c.spreader.alignmentAssist ? ' · flippers' : ''}`, unit: '', better: 'none' },
    { id: 'antiSway', label: 'Anti-sway', value: `L${c.antiSwayLevel} ${ANTI_SWAY_NAMES[c.antiSwayLevel]}`, unit: '', better: 'none' },
    { id: 'cab', label: 'Instruments', value: INSTRUMENT_NAMES[cab.instrumentation], unit: '', better: 'none' },
    { id: 'lights', label: 'Boom floodlights', value: (c.lighting?.boomIntensityCd ?? 330000) / 1000, unit: 'kcd', better: 'higher' },
  ];
};
