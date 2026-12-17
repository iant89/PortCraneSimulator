/** Animated port-at-dusk backdrop: pure CSS/SVG, no GPU renderer needed. */
export function MenuBackground() {
  const colours = ['#c0462e', '#2f6f9f', '#d99a1c', '#3d8a6a', '#8a8f96', '#a8442f'];
  const stacks = Array.from({ length: 14 }, (_, i) => ({ x: i * 112 - 40, rows: 2 + ((i * 7) % 4) }));
  return (
    <div className="menu-bg" aria-hidden="true">
      <div className="menu-bg-sky" />
      <div className="menu-bg-sun" />
      <svg className="menu-bg-svg" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMax slice">
        <g className="menu-bg-water">
          <rect x="0" y="470" width="1600" height="130" fill="#0b1219" />
          {Array.from({ length: 8 }, (_, i) => (
            <rect key={i} x={i * 210 - 40} y={490 + (i % 3) * 22} width="140" height="2" fill="rgba(255,176,32,0.18)" />
          ))}
        </g>
        <g>
          {stacks.map((s, i) =>
            Array.from({ length: s.rows }, (_, r) => (
              <rect key={`${i}-${r}`} x={s.x} y={470 - (r + 1) * 30} width="104" height="28" fill={colours[(i * 3 + r) % colours.length]} opacity="0.55" />
            )),
          )}
        </g>
        <g fill="#05080b" className="menu-bg-crane">
          <rect x="1030" y="120" width="14" height="350" />
          <rect x="1230" y="120" width="14" height="350" />
          <rect x="560" y="106" width="800" height="18" />
          <path d="M1030 124 L560 106 L560 124 Z" />
          <rect x="1000" y="150" width="270" height="10" />
          <g className="menu-bg-trolley">
            <rect x="760" y="124" width="60" height="22" />
            <rect x="787" y="146" width="2" height="190" />
            <rect x="798" y="146" width="2" height="190" />
            <rect x="750" y="336" width="80" height="14" />
            <rect x="745" y="350" width="90" height="34" fill="#c0462e" opacity="0.9" />
          </g>
        </g>
      </svg>
      <div className="menu-bg-vignette" />
      <div className="menu-bg-grain" />
    </div>
  );
}
