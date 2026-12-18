import type { PlacementGuide } from '../../gameplay/simulation/CargoWorld';

const cm = (m: number) => `${m >= 0 ? '+' : '−'}${Math.abs(m * 100).toFixed(0)}`;

/**
 * Top-down alignment sensor for setting a container onto a target (a truck
 * chassis, or any target that reports a PlacementGuide). Shows the box against the target lines with the
 * clearance on each side in centimetres, and the yaw error.
 */
export function PlacementSensor({ guide, ok }: { guide: PlacementGuide; ok: boolean }) {
  const scale = 100 / guide.targetWidth;
  const tw = guide.targetWidth * scale;
  const cw = guide.width * scale;
  const cx = 50 + guide.offsetX * scale;
  const len = 34;
  const yawOk = Math.abs(guide.yawErrorDeg) <= guide.yawLimitDeg;
  const side = (m: number) => (m >= -0.1 ? (m >= 0 ? 'ok' : 'warn') : 'bad');
  return (
    <div className="placement-sensor" aria-label="Placement alignment">
      <svg viewBox="-12 -6 124 52" width="100%" height="64">
        <rect x={0} y={0} width={tw} height={40} className="lane-fill" />
        <line x1={0} x2={0} y1={-4} y2={44} className="lane-line" />
        <line x1={tw} x2={tw} y1={-4} y2={44} className="lane-line" />
        <g transform={`rotate(${-guide.yawErrorDeg} ${cx} 20)`}>
          <rect x={cx - cw / 2} y={20 - len / 2 - (guide.offsetZ ?? 0) * scale} width={cw} height={len} className={`box ${ok ? 'ok' : 'bad'}`} />
        </g>
      </svg>
      <div className="readout">
        <span className={side(guide.marginMinus)}>◀ {cm(guide.marginMinus)} cm</span>
        <span className={yawOk ? 'ok' : 'bad'}>
          YAW {guide.yawErrorDeg >= 0 ? '+' : '−'}
          {Math.abs(guide.yawErrorDeg).toFixed(1)}° / ±{guide.yawLimitDeg.toFixed(0)}°
        </span>
        <span className={side(guide.marginPlus)}>{cm(guide.marginPlus)} cm ▶</span>
      </div>
      {guide.offsetZ !== undefined && guide.zLimit !== undefined && (
        <div className="readout">
          <span className={Math.abs(guide.offsetZ) <= guide.zLimit ? 'ok' : 'bad'}>
            GANTRY {cm(guide.offsetZ)} cm / ±{(guide.zLimit * 100).toFixed(0)}
          </span>
        </div>
      )}
    </div>
  );
}
