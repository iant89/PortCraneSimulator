/** Cab inspection view: look angles (rad) and how far the operator leans forward (0..1). */
export interface CabLook {
  yaw: number;
  pitch: number;
  lean: number;
}

/** Steepest the seated operator can look; beyond it, looking further down leans forward. */
export const SEATED_PITCH_MIN = -1.5;
/** Drag (radians of look) for a full lean. */
export const LEAN_PER_RAD = 0.9;
const YAW_LIMIT = 1.6;
const PITCH_MAX = 0.3;
/** Fully leaning, the head can tip to look plumb down. */
const PITCH_PLUMB = -Math.PI / 2 + 0.01;

/**
 * Apply a look drag. Past the steepest seated angle, looking further down
 * leans the operator forward over the glass floor, and once fully forward
 * the head tips the last few degrees to look plumb down. Looking back up
 * undoes it in reverse: head up, sit back, then the view tilts up.
 */
export const applyCabLook = (v: CabLook, dYaw: number, dPitch: number): CabLook => {
  const yaw = Math.max(-YAW_LIMIT, Math.min(YAW_LIMIT, v.yaw + dYaw));
  let { pitch, lean } = v;
  if (dPitch < 0) {
    let down = -dPitch;
    const seated = Math.min(down, Math.max(0, pitch - SEATED_PITCH_MIN));
    pitch -= seated;
    down -= seated;
    const toLean = Math.min(down, (1 - lean) * LEAN_PER_RAD);
    lean += toLean / LEAN_PER_RAD;
    down -= toLean;
    if (down > 0) pitch = Math.max(PITCH_PLUMB, pitch - down);
  } else if (dPitch > 0) {
    let up = dPitch;
    const head = Math.min(up, Math.max(0, SEATED_PITCH_MIN - pitch));
    pitch += head;
    up -= head;
    const sit = Math.min(up, lean * LEAN_PER_RAD);
    lean -= sit / LEAN_PER_RAD;
    up -= sit;
    pitch = Math.min(PITCH_MAX, pitch + up);
  }
  return { yaw, pitch, lean: Math.max(0, Math.min(1, lean)) };
};
