import { useEffect, useRef } from 'react';

export interface ChartSeries {
  label: string;
  color: string;
  values: number[];
}

export interface StripChartProps {
  times: number[];
  series: ChartSeries[];
  /** Visible window, s. */
  window: number;
  unit: string;
  height?: number;
}

/** Lightweight scrolling strip chart drawn on a canvas. */
export function StripChart({ times, series, window: span, unit, height = 120 }: StripChartProps) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);

    const tEnd = times.length ? times[times.length - 1] : 0;
    const tStart = tEnd - span;
    let maxAbs = 0.5;
    for (const s of series) for (const v of s.values) maxAbs = Math.max(maxAbs, Math.abs(v));
    maxAbs = Math.ceil(maxAbs);

    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      g.beginPath();
      g.moveTo(0, (h * i) / 4);
      g.lineTo(w, (h * i) / 4);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();

    for (const s of series) {
      g.strokeStyle = s.color;
      g.lineWidth = 1.6;
      g.beginPath();
      s.values.forEach((v, i) => {
        const x = ((times[i] - tStart) / span) * w;
        const y = h / 2 - (v / maxAbs) * (h / 2 - 4);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      });
      g.stroke();
    }
    g.fillStyle = 'rgba(255,255,255,0.6)';
    g.font = '10px ui-monospace, monospace';
    g.fillText(`±${maxAbs}${unit}`, 4, 11);
  }, [times, series, span, unit]);

  return (
    <div className="chart">
      <canvas ref={canvas} style={{ width: '100%', height }} />
      <div className="chart-legend">
        {series.map((s) => (
          <span key={s.label}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
