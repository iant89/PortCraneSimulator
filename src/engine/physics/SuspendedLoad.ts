import { GRAVITY } from '../simulation/constants';
import { boxDrag, type BoxDimensions } from './aerodynamics';
import {
  add,
  addScaled,
  clone,
  dot,
  length,
  scale,
  sub,
  vec3,
  type Vec3,
} from '../math/vec3';
import {
  angularVelocityBetween,
  fromAxisAngle,
  fromUnitVectors,
  IDENTITY,
  multiply,
  rotateVec,
  type Quat,
} from '../math/quat';

/** Physical properties of the hoisted body (spreader + container), SI units. */
export interface SuspendedBodyProperties {
  /** Total hoisted mass under the cable (spreader + container), kg. */
  mass: number;
  /** Bounding box of the body used for aerodynamics and ground contact. */
  dimensions: BoxDimensions;
  /** Drag coefficient of the box. */
  dragCoefficient: number;
  /**
   * Offset of the aerodynamic centre of pressure from the centre of mass,
   * along the body's local z axis (m). Non-zero offset lets wind twist the load.
   */
  centreOfPressureOffset: number;
}

/** Hoist rope properties, SI units. */
export interface CableProperties {
  /** Combined axial stiffness E·A of all falls of rope, N. Spring rate is EA / length. */
  axialStiffness: number;
  /** Damping ratio of the rope's axial vibration (0..1). */
  dampingRatio: number;
  /** Horizontal spread of the rope attachment points (m); sets torsional stiffness against twist. */
  ropeSpread: number;
  /** Structural damping ratio of the load's twisting (yaw) mode. */
  yawDampingRatio: number;
}

/** Kinematics of the suspension point (trolley sheaves) for this step. */
export interface SuspensionPoint {
  position: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
}

export interface GroundProperties {
  height: number;
  frictionCoefficient: number;
}

export type ContactState = 'SUSPENDED' | 'GROUNDED' | 'FREE';

/** Explicit simulation state of the suspended body (spec §16.3 CONTAINER STATE). */
export interface SuspendedLoadState {
  /** Centre of mass in world space, m. */
  position: Vec3;
  velocity: Vec3;
  acceleration: Vec3;
  rotation: Quat;
  angularVelocity: Vec3;
  angularAcceleration: Vec3;
  /** Twist about the cable axis, rad, and its rate, rad/s. */
  yaw: number;
  yawRate: number;
  /** Cable tension, N (0 when slack). */
  cableTension: number;
  /** Cable extension beyond its unstretched length (m); negative means slack. */
  cableExtension: number;
  /** Unit vector from suspension point toward the load. */
  cableDirection: Vec3;
  /** Swing angles from vertical: about the gantry axis (trolley direction) and about the trolley axis. */
  swingAngleX: number;
  swingAngleZ: number;
  swingRateX: number;
  swingRateZ: number;
  /** Aerodynamic force on the load, N. */
  windForce: Vec3;
  /** Area exposed to the relative airflow, m². */
  windExposure: number;
  contact: ContactState;
  /** Vertical speed of the most recent ground impact, m/s. */
  lastImpactSpeed: number;
}

export interface StepInputs {
  dt: number;
  suspension: SuspensionPoint;
  /** Unstretched length from suspension point to the centre of mass, m. */
  effectiveLength: number;
  /** Rate of change of effectiveLength (positive = paying out), m/s. */
  lengthRate: number;
  /** Air velocity at the load, m/s. */
  wind: Vec3;
  ground: GroundProperties;
  /**
   * Landing guides: while the body rests on its support, guide cones or
   * flippers slide it toward this horizontal position and yaw (spreader
   * seating onto corner castings). Omitted when nothing guides the body.
   */
  guide?: LandingGuide;
}

export interface LandingGuide {
  x: number;
  z: number;
  yaw: number;
  /** Maximum seating speed, m/s. */
  maxSpeed: number;
}

const DOWN: Vec3 = { x: 0, y: -1, z: 0 };
const UP: Vec3 = { x: 0, y: 1, z: 0 };
const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * A heavy body hanging from an elastic, tension-only cable (spec §7, §17).
 *
 * The cable is modelled as a stiff unilateral spring-damper (k = EA / L):
 * it can only pull, so it goes slack when the load is landed, and its
 * tension responds to hoisting, trolley motion, swing and mass. Swing is not
 * scripted: it emerges from integrating Newton's second law with gravity,
 * cable tension, aerodynamic drag and ground contact using semi-implicit
 * Euler at the fixed physics rate. The body also twists about the cable,
 * resisted by the rope spread, and wind acting off-centre excites the twist.
 */
export class SuspendedLoad {
  state: SuspendedLoadState;

  constructor(
    public properties: SuspendedBodyProperties,
    public cable: CableProperties,
    initialPosition: Vec3,
  ) {
    this.state = SuspendedLoad.restingState(initialPosition);
  }

  static restingState(position: Vec3): SuspendedLoadState {
    return {
      position: clone(position),
      velocity: vec3(),
      acceleration: vec3(),
      rotation: { ...IDENTITY },
      angularVelocity: vec3(),
      angularAcceleration: vec3(),
      yaw: 0,
      yawRate: 0,
      cableTension: 0,
      cableExtension: 0,
      cableDirection: { ...DOWN },
      swingAngleX: 0,
      swingAngleZ: 0,
      swingRateX: 0,
      swingRateZ: 0,
      windForce: vec3(),
      windExposure: 0,
      contact: 'SUSPENDED',
      lastImpactSpeed: 0,
    };
  }

  /** Place the body hanging at rest directly below a suspension point, with the cable in static equilibrium. */
  hangAtRest(suspension: Vec3, effectiveLength: number): void {
    const { mass } = this.properties;
    const k = this.cable.axialStiffness / effectiveLength;
    const staticStretch = (mass * GRAVITY) / k;
    const position = addScaled(suspension, DOWN, effectiveLength + staticStretch);
    this.state = SuspendedLoad.restingState(position);
    this.state.cableTension = mass * GRAVITY;
    this.state.cableExtension = staticStretch;
  }

  /** Cable spring rate for a given unstretched length, N/m. */
  springRate(effectiveLength: number): number {
    return this.cable.axialStiffness / Math.max(effectiveLength, 0.5);
  }

  step(inputs: StepInputs): void {
    const { dt, suspension, effectiveLength, lengthRate, wind, ground } = inputs;
    const { mass, dimensions, dragCoefficient, centreOfPressureOffset } = this.properties;
    const s = this.state;
    const prevVelocity = s.velocity;
    const prevRotation = s.rotation;
    const prevAngularVelocity = s.angularVelocity;

    // --- Cable (tension-only spring-damper) --------------------------------
    const r = sub(s.position, suspension.position);
    const dist = length(r);
    const dir = dist > 1e-9 ? scale(r, 1 / dist) : { ...DOWN };
    const extension = dist - effectiveLength;
    let tension = 0;
    if (extension > 0) {
      const k = this.springRate(effectiveLength);
      const c = 2 * this.cable.dampingRatio * Math.sqrt(k * mass);
      const extensionRate = dot(sub(s.velocity, suspension.velocity), dir) - lengthRate;
      tension = Math.max(0, k * extension + c * extensionRate);
    }

    // --- Aerodynamics ------------------------------------------------------
    const aero = boxDrag(sub(wind, s.velocity), s.rotation, dimensions, dragCoefficient);

    // --- Linear dynamics (semi-implicit Euler) -----------------------------
    let force = vec3(0, -mass * GRAVITY, 0);
    force = add(force, aero.force);
    force = addScaled(force, dir, -tension);
    let velocity = addScaled(s.velocity, force, dt / mass);
    let position = addScaled(s.position, velocity, dt);

    // --- Ground contact ----------------------------------------------------
    const halfHeight = dimensions.height / 2;
    let grounded = false;
    let impactSpeed = s.lastImpactSpeed;
    if (position.y - halfHeight <= ground.height + 1e-6) {
      grounded = true;
      if (velocity.y < -0.05 && s.contact !== 'GROUNDED') impactSpeed = -velocity.y;
      position = { ...position, y: ground.height + halfHeight };
      if (velocity.y < 0) velocity = { ...velocity, y: 0 };
      // Coulomb friction from the normal force the ground actually carries.
      const liftFromCable = tension * -dir.y;
      const normal = Math.max(0, mass * GRAVITY - liftFromCable);
      const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
      if (horizontalSpeed > 0) {
        const dv = Math.min(horizontalSpeed, (ground.frictionCoefficient * normal * dt) / mass);
        const k = (horizontalSpeed - dv) / horizontalSpeed;
        velocity = { x: velocity.x * k, y: velocity.y, z: velocity.z * k };
      }
      if (inputs.guide) {
        // Guides push the body sideways toward the seated position.
        const g = inputs.guide;
        const toward = (d: number) => Math.max(-g.maxSpeed, Math.min(g.maxSpeed, d / 0.2));
        velocity = { x: toward(g.x - position.x), y: velocity.y, z: toward(g.z - position.z) };
      }
    }

    // --- Twist about the cable axis ----------------------------------------
    const inertia = (mass * (dimensions.length ** 2 + dimensions.width ** 2)) / 12;
    const yawRestoring = tension > 0 ? (tension * this.cable.ropeSpread ** 2) / (4 * Math.max(effectiveLength, 0.5)) : 0;
    const yawDamping = 2 * this.cable.yawDampingRatio * Math.sqrt(Math.max(yawRestoring, 1) * inertia);
    const cp = rotateVec(fromAxisAngle(Y_AXIS, s.yaw), vec3(0, 0, centreOfPressureOffset));
    const windTorque = cp.z * aero.force.x - cp.x * aero.force.z;
    let yawRate = s.yawRate + ((windTorque - yawRestoring * Math.sin(s.yaw) - yawDamping * s.yawRate) / inertia) * dt;
    if (grounded) {
      // Landed: the ground's friction arrests any twisting.
      yawRate *= Math.exp(-dt / 0.15);
      if (inputs.guide) {
        const err = inputs.guide.yaw - s.yaw;
        yawRate = Math.max(-0.1, Math.min(0.1, err / 0.2));
      }
    }
    const yaw = s.yaw + yawRate * dt;

    // --- Orientation --------------------------------------------------------
    // While hanging, the body's up axis points back along the cable. When it
    // rests on the ground it sits level.
    const postR = sub(position, suspension.position);
    const postDist = length(postR);
    const postDir = postDist > 1e-9 ? scale(postR, 1 / postDist) : { ...DOWN };
    const hanging = !grounded && tension > 0;
    const tilt = grounded ? { ...IDENTITY } : fromUnitVectors(UP, scale(postDir, -1));
    const rotation = multiply(tilt, fromAxisAngle(Y_AXIS, yaw));
    const angularVelocity = angularVelocityBetween(prevRotation, rotation, dt);

    // --- Swing telemetry -----------------------------------------------------
    const rel = sub(velocity, suspension.velocity);
    const swingAngleX = Math.atan2(postR.x, -postR.y);
    const swingAngleZ = Math.atan2(postR.z, -postR.y);
    const denomX = postR.x * postR.x + postR.y * postR.y;
    const denomZ = postR.z * postR.z + postR.y * postR.y;
    const swingRateX = denomX > 1e-9 ? (-postR.y * rel.x + postR.x * rel.y) / denomX : 0;
    const swingRateZ = denomZ > 1e-9 ? (-postR.y * rel.z + postR.z * rel.y) / denomZ : 0;

    this.state = {
      position,
      velocity,
      acceleration: scale(sub(velocity, prevVelocity), 1 / dt),
      rotation,
      angularVelocity,
      angularAcceleration: scale(sub(angularVelocity, prevAngularVelocity), 1 / dt),
      yaw,
      yawRate,
      cableTension: tension,
      cableExtension: extension,
      cableDirection: postDir,
      swingAngleX,
      swingAngleZ,
      swingRateX,
      swingRateZ,
      windForce: aero.force,
      windExposure: aero.exposedArea,
      contact: grounded ? 'GROUNDED' : hanging ? 'SUSPENDED' : 'FREE',
      lastImpactSpeed: impactSpeed,
    };
  }
}
