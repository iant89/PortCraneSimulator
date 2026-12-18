import data from '../data/environment.json';

/**
 * Environment balancing (src/gameplay/data/environment.json): the shift
 * clock, natural light levels, floodlight layout and intensities, weather
 * conditions and how they follow one another (spec §14, §15, §32.2).
 */
export const WEATHER_CONDITIONS = ['CLEAR', 'OVERCAST', 'RAIN', 'FOG', 'STORM'] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

export interface WeatherParameters {
  /** Sky fraction covered by cloud, 0..1. */
  cloudCover: number;
  /** Rain intensity, 0 (dry) .. 1 (downpour). */
  rain: number;
  /** Meteorological visibility, m. */
  visibility: number;
  /** Mean wind at the 10 m reference height, m/s. */
  windMean: number;
  /** Gust intensity (fraction of the mean). */
  turbulence: number;
}

export interface ConditionConfig extends WeatherParameters {
  /** How long a spell of this weather lasts, game minutes [min, max]. */
  spellMinutes: [number, number];
}

export interface MastRow {
  x: number;
  zFrom: number;
  zTo: number;
  spacing: number;
  height: number;
  /** Luminous intensity of the lamp cluster straight down, cd. */
  intensityCd: number;
}

export interface EnvironmentConfig {
  clock: {
    /** Game seconds per simulated second (the shift clock runs faster than physics time). */
    timeScale: number;
    startHour: number;
    latitudeDeg: number;
    dayOfYear: number;
    /** Compass bearing of world −z (the quay runs north–south with the sea to the east by default). */
    northAzimuthDeg: number;
  };
  light: {
    /** Direct-beam illuminance of a clear overhead sun, lux. */
    sunLux: number;
    /** Diffuse sky illuminance against solar elevation, [deg, lux] (log-interpolated). */
    skyLux: Array<[number, number]>;
    moonLux: number;
    /** Fraction of direct sun that gets through full overcast. */
    overcastDirectFactor: number;
    /** Fraction of clear-sky diffuse light under full overcast. */
    overcastSkyFactor: number;
    /** Photocell thresholds for the automatic floodlights (hysteresis), lux. */
    photocellOnLux: number;
    photocellOffLux: number;
    /** Floodlights also come on in fog thicker than this, m. */
    fogFloodlightsBelowM: number;
    headlightsBelowLux: number;
  };
  fixtures: {
    dockMasts: MastRow;
    yardMasts: MastRow;
    /** Floodlights under the boom, relative to the crane (x along the boom, y height). */
    craneBoom: Array<{ x: number; y: number; intensityCd: number }>;
    workLights: { intensityCd: number };
    shipDeck: { intensityCd: number; height: number };
  };
  weather: {
    blendMinutes: number;
    dryingMinutes: number;
    wettingMinutes: number;
    lightningPerSecondAtStorm: number;
    directionDriftDeg: number;
    conditions: Record<WeatherCondition, ConditionConfig>;
    transitions: Record<WeatherCondition, Partial<Record<WeatherCondition, number>>>;
  };
  sea: { waveHeightPerWindSq: number; maxWaveHeight: number };
}

export const ENVIRONMENT_CONFIG = data as unknown as EnvironmentConfig;
