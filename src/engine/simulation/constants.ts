/** Spec §16: physics runs at a fixed 120 Hz regardless of render frame rate. */
export const PHYSICS_FREQUENCY = 120;
export const FIXED_DELTA_TIME = 1 / PHYSICS_FREQUENCY;

/** Spec §16.2: frame deltas larger than this are clamped (seconds). */
export const MAX_FRAME_DELTA = 0.1;

/** Spec §16.2: never run more than this many physics steps for a single rendered frame. */
export const MAX_STEPS_PER_FRAME = 12;

/** Standard gravity, m/s². */
export const GRAVITY = 9.80665;

/** Sea-level air density, kg/m³. */
export const AIR_DENSITY = 1.225;
