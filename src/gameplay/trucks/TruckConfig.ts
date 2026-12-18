import data from '../data/trucks.json';

/**
 * Quay truck balancing (src/gameplay/data/trucks.json). Vehicle dimensions,
 * driving limits, routes and driver work times all come from here (spec §32.2).
 */
export interface TruckConfig {
  tractor: {
    wheelbase: number;
    frontOverhang: number;
    rearOverhang: number;
    width: number;
    cabHeight: number;
    chassisHeight: number;
    /** Fifth wheel (kingpin) ahead of the drive axle, m. */
    fifthWheelAhead: number;
    wheelRadius: number;
    /** Steering lock, rad, and steering rate, rad/s. */
    maxSteer: number;
    steerRate: number;
  };
  trailer: {
    length: number;
    width: number;
    /** Height of a container's underside on the chassis cones, m. */
    deckHeight: number;
    kingpinFromFront: number;
    /** Kingpin to the centre of the rear axle group, m. */
    kingpinToAxle: number;
    wheelRadius: number;
  };
  drive: {
    roadSpeed: number;
    laneSpeed: number;
    approachSpeed: number;
    acceleration: number;
    /** Normal service braking, m/s². */
    braking: number;
    maxBraking: number;
    /** Comfortable lateral acceleration in curves, m/s². */
    lateralAccel: number;
    lookahead: number;
    lookaheadGain: number;
    /** Bumper gap kept behind another truck, m. */
    followGap: number;
    stopTolerance: number;
  };
  route: {
    roadX: number;
    spawnBack: number;
    laneInStart: number;
    laneInEnd: number;
    laneOutStart: number;
    laneOutEnd: number;
    despawnAhead: number;
  };
  quay: {
    laneMinX: number;
    laneMaxX: number;
    laneCount: number;
    serviceLanes: number[];
    dischargeTrucks: number;
    exportTrucksAhead: number;
    spawnHeadway: number;
  };
  driver: {
    secureTime: number;
    unlockTime: number;
    /** The spreader must be this far above the truck (or clear of it) before it moves, m. */
    clearHeight: number;
    clearMargin: number;
  };
}

const strip = <T extends object>(o: T): T => {
  const out = { ...o } as Record<string, unknown>;
  delete out.$comment;
  return out as T;
};

export const DEFAULT_TRUCKS: TruckConfig = {
  tractor: strip(data.tractor),
  trailer: strip(data.trailer),
  drive: strip(data.drive),
  route: strip(data.route),
  quay: { ...strip(data.quay), serviceLanes: [...data.quay.serviceLanes] },
  driver: strip(data.driver),
};

export type TruckOverrides = { [K in keyof TruckConfig]?: Partial<TruckConfig[K]> };

export const truckConfig = (o: TruckOverrides = {}): TruckConfig => ({
  tractor: { ...DEFAULT_TRUCKS.tractor, ...o.tractor },
  trailer: { ...DEFAULT_TRUCKS.trailer, ...o.trailer },
  drive: { ...DEFAULT_TRUCKS.drive, ...o.drive },
  route: { ...DEFAULT_TRUCKS.route, ...o.route },
  quay: { ...DEFAULT_TRUCKS.quay, ...o.quay },
  driver: { ...DEFAULT_TRUCKS.driver, ...o.driver },
});

/** Centre x of a quay lane (1-based, numbered from landside). */
export const laneCentreX = (cfg: TruckConfig, lane: number): number => {
  const w = (cfg.quay.laneMaxX - cfg.quay.laneMinX) / cfg.quay.laneCount;
  return cfg.quay.laneMinX + (lane - 0.5) * w;
};

/** Lane number under an x position (may be out of range). */
export const laneAt = (cfg: TruckConfig, x: number): number => {
  const w = (cfg.quay.laneMaxX - cfg.quay.laneMinX) / cfg.quay.laneCount;
  return Math.floor((x - cfg.quay.laneMinX) / w) + 1;
};
