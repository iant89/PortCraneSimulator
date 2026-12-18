import type { AlignmentReadout } from '../../gameplay/spreader/AlignmentSensor';

/** Compressive scale for the magnified view: a few centimetres show, a metre still fits. */
const mag = (m: number, full = 34) => Math.sign(m) * full * Math.min(1, Math.sqrt(Math.abs(m) / 1.2));
const cm = (m: number) => `${Math.abs(m * 100) < 99.5 ? Math.abs(m * 100).toFixed(0) : (Math.abs(m)).toFixed(2)}`;
const unit = (m: number) => (Math.abs(m * 100) < 99.5 ? 'cm' : 'm');

const STATUS_TEXT = {
  ALIGNED: 'ALIGNED',
  CAPTURE: 'IN GUIDES',
  ADJUST: 'ADJUST',
  NONE: 'NO TARGET',
} as const;

const tone = (miss: number, r: AlignmentReadout) => (miss <= r.tolerance + 1e-6 ? 'ok' : miss <= r.capture ? 'warn' : 'bad');

/**
 * Alignment sensor display (modern CMS style). A magnified top-down view of
 * the spreader (picking up) or hoisted container (setting down) against its
 * target, laid out as the operator sees it from the cab: the ship at the top,
 * gantry left and right. Corner brackets light per corner, a height tape
 * counts down to touchdown, and the tiles give the move still needed on
 * each drive and the skew.
 */
export function AlignmentDisplay({ r, lasers, onToggleLasers }: { r: AlignmentReadout; lasers: boolean; onToggleLasers?: () => void }) {
  const has = r.status !== 'NONE' && !!r.target;
  // Box drawn wide (the long axis runs along the quay, left-right on screen).
  const W = 150;
  const H = 40;
  // Subject relative to target, in screen terms (world axes, so it matches the cab view): up = seaward.
  const sx = has ? mag(-r.moveGantry) : 0;
  const sy = has ? mag(r.moveTrolley) : 0;
  const skewDeg = (r.yawError * 180) / Math.PI;
  const shownSkew = Math.max(-12, Math.min(12, skewDeg * 4));
  // Per-corner miss in the target frame.
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([ax, az]) => {
    if (!has || !r.target) return 'dim';
    const px = (ax * r.target.width) / 2;
    const pz = (az * r.target.length) / 2;
    const c = Math.cos(r.yawError);
    const s = Math.sin(r.yawError);
    const rx = c * px + s * pz + r.offsetX;
    const rz = -s * px + c * pz + r.offsetZ;
    return tone(Math.hypot(rx - px, rz - pz), r);
  });
  const status = r.status.toLowerCase();
  const heightTone = r.height < 0.5 ? 'warn' : '';
  const tapeMax = 12;
  const tapeY = 4 + (1 - Math.min(r.height, tapeMax) / tapeMax) * 72;
  const bracket = (x: number, y: number, dx: number, dy: number, cls: string, key: number) => (
    <path key={key} d={`M ${x + dx * 12} ${y} L ${x} ${y} L ${x} ${y + dy * 10}`} className={`bracket ${cls}`} />
  );
  const trolleyDir = r.moveTrolley > 0 ? '▲' : '▼';
  const gantryDir = r.moveGantry > 0 ? '▶' : '◀';

  return (
    <section className={`align-display ${status}`} aria-label="Alignment sensor">
      <header>
        <span className="mode">{r.mode === 'PICK' ? 'PICK' : 'SET'}</span>
        <span className="label">{r.label ?? (r.mode === 'PICK' ? 'Spreader empty' : 'Free set-down')}</span>
        <span className={`pill ${status}`}>{STATUS_TEXT[r.status]}</span>
      </header>
      <div className="view">
        <svg viewBox="-100 -46 200 92" className="scope" role="img" aria-label={has ? `Offset trolley ${cm(r.moveTrolley)} ${unit(r.moveTrolley)}, gantry ${cm(r.moveGantry)} ${unit(r.moveGantry)}, skew ${skewDeg.toFixed(1)} degrees` : 'No target'}>
          <defs>
            <pattern id="ad-grid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" className="grid" />
            </pattern>
          </defs>
          <rect x="-100" y="-46" width="200" height="92" fill="url(#ad-grid)" />
          <line x1="-96" x2="96" y1="0" y2="0" className="axis" />
          <line x1="0" x2="0" y1="-42" y2="42" className="axis" />
          <text x="-94" y="-36" className="compass">SEA ▲</text>
          {has && (
            <>
              <rect x={-W / 2} y={-H / 2} width={W} height={H} className="target" />
              {bracket(-W / 2, -H / 2, 1, 1, corners[0], 0)}
              {bracket(W / 2, -H / 2, -1, 1, corners[1], 1)}
              {bracket(W / 2, H / 2, -1, -1, corners[2], 2)}
              {bracket(-W / 2, H / 2, 1, -1, corners[3], 3)}
              <g transform={`translate(${sx} ${sy}) rotate(${-shownSkew})`}>
                <rect x={-W / 2} y={-H / 2} width={W} height={H} className={`subject ${status}`} />
                <line x1={-W / 2 - 8} x2={W / 2 + 8} y1="0" y2="0" className={`laser ${lasers ? 'on' : ''}`} />
                <line x1="0" x2="0" y1={-H / 2 - 6} y2={H / 2 + 6} className={`laser ${lasers ? 'on' : ''}`} />
              </g>
              <circle r="2.4" cx={sx} cy={sy} className={`centre ${status}`} />
            </>
          )}
          {!has && <text x="0" y="4" className="empty">{r.mode === 'PICK' ? 'NO CONTAINER BELOW' : 'NO SET-DOWN TARGET'}</text>}
        </svg>
        <div className={`tape ${heightTone}`} aria-label={`Height ${r.height.toFixed(1)} metres`}>
          <svg viewBox="0 0 20 80" preserveAspectRatio="none">
            {[0, 2, 4, 6, 8, 10, 12].map((m) => (
              <line key={m} x1="12" x2="20" y1={4 + (1 - m / tapeMax) * 72} y2={4 + (1 - m / tapeMax) * 72} className="tick" />
            ))}
            <rect x="0" y={tapeY} width="20" height={76 - tapeY} className="fill" />
            <path d={`M 0 ${tapeY} L 8 ${tapeY - 3} L 8 ${tapeY + 3} Z`} className="marker" />
          </svg>
          <b>{r.height < 10 ? r.height.toFixed(1) : r.height.toFixed(0)}</b>
          <span>m</span>
        </div>
      </div>
      <footer>
        <div className={has ? tone(Math.abs(r.moveTrolley), r) : 'dim'}>
          <span>TROLLEY</span>
          <b>
            {has ? trolleyDir : ''} {has ? cm(r.moveTrolley) : '—'}
            <small>{has ? unit(r.moveTrolley) : ''}</small>
          </b>
        </div>
        <div className={has ? tone(Math.abs(r.moveGantry), r) : 'dim'}>
          <span>GANTRY</span>
          <b>
            {has ? gantryDir : ''} {has ? cm(r.moveGantry) : '—'}
            <small>{has ? unit(r.moveGantry) : ''}</small>
          </b>
        </div>
        <div className={has ? (Math.abs(r.yawError) <= r.yawTolerance ? 'ok' : 'bad') : 'dim'}>
          <span>SKEW</span>
          <b>
            {has ? `${skewDeg >= 0 ? '↺' : '↻'} ${Math.abs(skewDeg).toFixed(1)}` : '—'}
            <small>{has ? '°' : ''}</small>
          </b>
        </div>
        {onToggleLasers && (
          <button type="button" className={`laser-btn ${lasers ? 'on' : ''}`} onClick={onToggleLasers} aria-pressed={lasers} title="Laser guides (B)">
            LASER
          </button>
        )}
      </footer>
    </section>
  );
}
