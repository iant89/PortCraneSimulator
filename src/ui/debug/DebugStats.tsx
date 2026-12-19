import { useEffect, useState } from 'react';
import { debugBridge, liveDebug } from '../../engine/debug/debugSettings';

/** Performance overlay, shown while the debug option is on and a scene is running. */
export function DebugStats() {
  const [on, setOn] = useState(liveDebug.value.showStats);
  const [, tick] = useState(0);
  useEffect(() => liveDebug.subscribe((d) => setOn(d.showStats)), []);
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(id);
  }, [on]);
  const s = debugBridge.active?.stats;
  if (!on || !s) return null;
  return (
    <div className="debug-stats" aria-hidden="true">
      <b>{s.renderFps.toFixed(0)} fps</b> · cpu {s.cpuMs.toFixed(1)} ms · {s.drawCalls} calls · {(s.triangles / 1000).toFixed(0)}k tris
      <br />
      {s.backend} · {s.physicsHz} Hz · res {(s.pixelRatio * s.dynamicScale).toFixed(2)} · speed {liveDebug.value.timeScale}×
    </div>
  );
}
