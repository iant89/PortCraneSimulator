import type { TelemetrySnapshot } from './SandboxRuntime';
import { Group, Panel, Readout } from '../../ui/components/Panel';
import { StripChart } from '../../ui/components/SwingChart';

const RAD = 180 / Math.PI;
const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const kN = (n: number) => f(n / 1000, 1);

/** Live physics telemetry (spec §32.3), read straight from simulation state. */
export function TelemetryPanel({ telemetry }: { telemetry: TelemetrySnapshot }) {
  const { state: s, stats, history } = telemetry;
  const load = s.load;
  const as = s.antiSway;
  const windDir = ((s.wind.directionDeg % 360) + 360) % 360;
  const windAtLoad = Math.hypot(s.wind.velocityAtLoad.x, s.wind.velocityAtLoad.z);

  return (
    <Panel title="Physics telemetry" className="telemetry">
      <StripChart
        times={history.map((h) => h.t)}
        window={40}
        unit="°"
        series={[
          { label: 'Swing (trolley axis)', color: '#ffb020', values: history.map((h) => h.x * RAD) },
          { label: 'Swing (gantry axis)', color: '#4fc3f7', values: history.map((h) => h.z * RAD) },
        ]}
      />
      <div className="readout-grid">
        <Group title="Loop">
          <Readout label="Renderer" value={stats.backend} />
          <Readout label="Render" value={f(stats.renderFps, 0)} unit="fps" />
          <Readout label="Physics" value={String(stats.physicsHz)} unit="Hz" />
          <Readout label="Steps / frame" value={String(stats.stepsLastFrame)} />
          <Readout label="Interp. α" value={f(stats.alpha, 2)} />
          <Readout label="Frame Δ" value={f(stats.frameDeltaMs, 1)} unit="ms" />
          <Readout label="Clamped frames" value={String(stats.clampedFrames)} warn={stats.clampedFrames > 0} />
          <Readout label="Dropped time" value={f(stats.droppedTime, 2)} unit="s" />
          <Readout label="Sim time" value={f(s.time, 1)} unit="s" />
        </Group>
        <Group title="Trolley">
          <Readout label="Position" value={f(s.trolley.position)} unit="m" />
          <Readout label="Velocity" value={f(s.trolley.velocity)} unit="m/s" />
          <Readout label="Acceleration" value={f(s.trolley.acceleration)} unit="m/s²" />
          <Readout label="Motor force" value={kN(s.trolley.motorForce)} unit="kN" warn={s.trolley.motorSaturated} />
          <Readout label="Stop distance" value={f(s.trolley.stoppingDistance)} unit="m" />
          <Readout label="Drive" value={s.trolley.motorState} />
          <Readout label="Brake" value={s.trolley.brake} warn={s.trolley.brakeSlipping} />
        </Group>
        <Group title="Gantry">
          <Readout label="Position" value={f(s.gantry.position)} unit="m" />
          <Readout label="Velocity" value={f(s.gantry.velocity)} unit="m/s" />
          <Readout label="Drive" value={s.gantry.motorState} />
          <Readout label="Brake" value={s.gantry.brake} warn={s.gantry.brakeSlipping} />
        </Group>
        <Group title="Hoist / cable">
          <Readout label="Cable length" value={f(s.cable.length)} unit="m" />
          <Readout label="Rope speed" value={f(-s.cable.velocity)} unit="m/s ↑" />
          <Readout label="Clearance" value={f(s.loadClearance)} unit="m" />
          <Readout label="Tension" value={kN(s.cable.tension)} unit="kN" />
          <Readout label="Stretch" value={f(s.cable.extension * 1000, 0)} unit="mm" />
          <Readout label="Load cell" value={f(s.hoist.measuredPayload / 1000, 1)} unit="t" warn={s.hoist.overload} />
          <Readout label="Raise limit" value={f(s.hoist.raiseSpeedLimit)} unit="m/s" />
          <Readout label="Hoist" value={s.hoist.motorState} warn={s.hoist.overload || s.hoist.slackRope} />
          <Readout label="Holding brake" value={s.hoist.brake} warn={s.hoist.brakeSlipping} />
          <Readout label="Drum brake" value={s.hoist.emergencyBrakeTrip ? `${s.hoist.emergencyBrake} (${s.hoist.emergencyBrakeTrip})` : s.hoist.emergencyBrake} warn={s.hoist.emergencyBrake !== 'OPEN'} />
        </Group>
        <Group title="Container">
          <Readout label="Swing X" value={f(load.swingAngleX * RAD)} unit="°" />
          <Readout label="Swing Z" value={f(load.swingAngleZ * RAD)} unit="°" />
          <Readout label="Swing rate X" value={f(load.swingRateX * RAD)} unit="°/s" />
          <Readout label="Twist" value={f(load.yaw * RAD)} unit="°" />
          <Readout label="Speed" value={f(Math.hypot(load.velocity.x, load.velocity.y, load.velocity.z))} unit="m/s" />
          <Readout label="Accel" value={f(Math.hypot(load.acceleration.x, load.acceleration.y, load.acceleration.z))} unit="m/s²" />
          <Readout label="Ang. vel" value={f(Math.hypot(load.angularVelocity.x, load.angularVelocity.y, load.angularVelocity.z) * RAD)} unit="°/s" />
          <Readout label="Contact" value={load.contact} />
          <Readout label="Last impact" value={f(load.lastImpactSpeed)} unit="m/s" />
        </Group>
        <Group title="Wind">
          <Readout label="Speed @10 m" value={f(s.wind.speed, 1)} unit="m/s" />
          <Readout label="At load" value={f(windAtLoad, 1)} unit="m/s" />
          <Readout label="From" value={f(windDir, 0)} unit="°" />
          <Readout label="Gust" value={f(s.wind.gust * 100, 0)} unit="%" />
          <Readout label="Force" value={kN(Math.hypot(load.windForce.x, load.windForce.z))} unit="kN" />
          <Readout label="Exposed area" value={f(load.windExposure, 1)} unit="m²" />
        </Group>
        <Group title={`Anti-sway L${as.level}`}>
          <Readout label="Status" value={as.active ? 'ACTIVE' : 'MANUAL'} />
          <Readout label="Shaped cmd" value={f(as.trolley.shapedVelocity)} unit="m/s" />
          <Readout label="Correction" value={f(as.trolley.correction)} unit="m/s" />
          <Readout label="Corr. accel" value={f(as.trolley.correctiveAcceleration)} unit="m/s²" />
          <Readout label="Sensed swing" value={f(as.trolley.measuredSwing * RAD)} unit="°" />
          <Readout label="Equilibrium" value={f(as.trolley.equilibriumSwing * RAD)} unit="°" />
          <Readout label="Position hold" value={as.trolley.holding ? 'HOLD' : '—'} />
        </Group>
      </div>
    </Panel>
  );
}
