import type { CraneSimulation } from '../simulation/CraneSimulation';
import { footprintOf } from '../simulation/CargoWorld';
import { computeAlignment, guideCaptureRange } from './SpreaderSystem';

/**
 * Alignment sensor: where the hoisted body is relative to what it is about
 * to land on. Picking up, the target is the container under the empty
 * spreader; setting down, it is the position the rules want the hoisted
 * container in (a stowage slot or a waiting chassis). Pure read of the
 * simulation: nothing is written back, so it can run every frame.
 */
export type AlignmentStatus = 'ALIGNED' | 'CAPTURE' | 'ADJUST' | 'NONE';

export interface AlignmentReadout {
  /** PICK: empty spreader over a container. SET: hoisted container over its set-down target. */
  mode: 'PICK' | 'SET';
  /** Container id (PICK) or target name (SET); null with no target. */
  label: string | null;
  status: AlignmentStatus;
  /** Subject centre minus target centre in the target's frame (x across, z along), m. */
  offsetX: number;
  offsetZ: number;
  /** Subject twist relative to the target, rad (end-for-end symmetric). */
  yawError: number;
  /** Largest horizontal miss of any corner, m. */
  cornerError: number;
  /** Accepted miss (twistlock cones / slot or chassis cones), m. */
  tolerance: number;
  /** Miss the landing guides still pull in, m. */
  capture: number;
  yawTolerance: number;
  /** Underside of the hoisted body above the target surface (or whatever is below without a target), m. */
  height: number;
  /** Footprint being placed (spreader picking up, container setting down). */
  subject: { length: number; width: number };
  target: { length: number; width: number } | null;
  /** Drive moves that would centre the subject on the target, world axes: trolley (+x seaward), gantry (+z), m. */
  moveTrolley: number;
  moveGantry: number;
}

/** Twist the cell guides / chassis cones still straighten, rad (matches seatingTarget). */
const CAPTURE_YAW = 0.08;

export const readAlignment = (sim: CraneSimulation): AlignmentReadout => {
  const s = sim.state;
  const load = sim.load.state;
  const dims = sim.load.properties.dimensions;
  const bottom = load.position.y - dims.height / 2;
  const subject = { length: s.spreader.length || dims.length, width: dims.width };
  const none = (mode: 'PICK' | 'SET'): AlignmentReadout => ({
    mode,
    label: null,
    status: 'NONE',
    offsetX: 0,
    offsetZ: 0,
    yawError: 0,
    cornerError: 0,
    tolerance: sim.config.spreader.alignmentTolerance,
    capture: guideCaptureRange(sim.config.spreader),
    yawTolerance: 0,
    height: s.loadClearance,
    subject: mode === 'SET' ? { length: dims.length, width: dims.width } : subject,
    target: null,
    moveTrolley: 0,
    moveGantry: 0,
  });

  if (!s.container.attached) {
    const a = s.spreader.alignment;
    const target = a?.overContainer ? sim.world.get(s.container.id) : undefined;
    if (!a || !target || target.attached) return none('PICK');
    const td = target.instance.type.dimensions;
    const tolerance = sim.config.spreader.alignmentTolerance;
    const capture = guideCaptureRange(sim.config.spreader);
    return {
      mode: 'PICK',
      label: target.instance.containerId,
      status: a.withinTolerance ? 'ALIGNED' : a.inCapture ? 'CAPTURE' : 'ADJUST',
      offsetX: a.offsetX,
      offsetZ: a.offsetZ,
      yawError: a.yawError,
      cornerError: a.cornerError,
      tolerance,
      capture,
      yawTolerance: Math.atan2(tolerance, td.length / 2),
      height: Math.max(0, bottom - (target.position.y + td.height / 2)),
      subject,
      target: { length: td.length, width: td.width },
      moveTrolley: target.position.x - load.position.x,
      moveGantry: target.position.z - load.position.z,
    };
  }

  const held = sim.world.get(s.container.id);
  const pose = { position: load.position, yaw: load.yaw };
  const t = held ? sim.world.rules.approachTarget?.(held, pose) : null;
  if (!held || !t) return none('SET');
  const box = held.instance.type.dimensions;
  const a = computeAlignment(sim.config.spreader, load.position, load.yaw, t, t.yaw, t);
  const surface = sim.world.supportBelow(footprintOf(t, t.yaw, t), Math.max(bottom, 0) + 0.01, held.instance.containerId).height;
  const square = Math.abs(a.yawError) <= t.yawTolerance;
  const aligned = Math.abs(a.offsetX) <= t.tolerance && Math.abs(a.offsetZ) <= t.tolerance && square;
  const captured = Math.hypot(a.offsetX, a.offsetZ) <= t.capture && Math.abs(a.yawError) <= CAPTURE_YAW;
  return {
    mode: 'SET',
    label: t.label,
    status: aligned ? 'ALIGNED' : captured ? 'CAPTURE' : 'ADJUST',
    offsetX: a.offsetX,
    offsetZ: a.offsetZ,
    yawError: a.yawError,
    cornerError: a.cornerError,
    tolerance: t.tolerance,
    capture: t.capture,
    yawTolerance: t.yawTolerance,
    height: Math.max(0, bottom - surface),
    subject: { length: box.length, width: box.width },
    target: { length: t.length, width: t.width },
    moveTrolley: t.x - load.position.x,
    moveGantry: t.z - load.position.z,
  };
};
