import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ModelViewerRuntime } from './ModelViewerRuntime';
import type { LoadedModel } from '../../engine/assets/ModelLoader';
import type { PbrSlot } from '../../engine/assets/pbrTextures';
import type { RendererPreference } from '../../engine/rendering/createRenderer';

export const SAMPLE_MODEL = 'models/sample-crate/crate.glb';

const COLUMNS: { slot: PbrSlot; label: string }[] = [
  { slot: 'baseColor', label: 'Base' },
  { slot: 'normal', label: 'Nrm' },
  { slot: 'orm', label: 'ORM' },
  { slot: 'metallicRoughness', label: 'MR' },
  { slot: 'roughness', label: 'Rgh' },
  { slot: 'metallic', label: 'Met' },
  { slot: 'ao', label: 'AO' },
  { slot: 'emissive', label: 'Emi' },
  { slot: 'opacity', label: 'Opa' },
];

interface Summary {
  name: string;
  report: LoadedModel['report'];
  warnings: string[];
  triangles: number;
  size: [number, number, number];
}

const summarise = (name: string, m: LoadedModel): Summary => {
  let triangles = 0;
  m.scene.traverse((o) => {
    const g = (o as { isMesh?: boolean; geometry?: { index: { count: number } | null; attributes: { position: { count: number } } } }).geometry;
    if ((o as { isMesh?: boolean }).isMesh && g) triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  const s = m.bounds.max.clone().sub(m.bounds.min);
  return { name, report: m.report, warnings: m.warnings, triangles, size: [s.x, s.y, s.z] };
};

const rendererPreference = (): RendererPreference => {
  const p = new URLSearchParams(window.location.search).get('renderer');
  return p === 'webgl' || p === 'webgpu' ? p : 'auto';
};

/**
 * Model viewer (`?start=models`, optional `&model=<url>`): load a GLB by URL
 * or drop a .glb with its texture images onto the page to check that the
 * loader finds and applies every PBR map.
 */
export function ModelViewerApp({ onExit }: { onExit?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const runtime = useRef<ModelViewerRuntime | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [spin, setSpin] = useState(false);

  const run = async (name: string, job: (r: ModelViewerRuntime) => Promise<LoadedModel>) => {
    const r = runtime.current;
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      setSummary(summarise(name, await job(r)));
    } catch (e) {
      setError((e as Error).message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const r = new ModelViewerRuntime();
    runtime.current = r;
    (window as unknown as { __pcsViewer?: ModelViewerRuntime }).__pcsViewer = r;
    const url = new URLSearchParams(window.location.search).get('model') ?? SAMPLE_MODEL;
    r.mount(canvas.current!, rendererPreference()).then(() => run(url.split('/').pop() ?? url, (rt) => rt.loadUrl(url)));
    return () => {
      r.dispose();
      runtime.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (runtime.current) runtime.current.autoRotate = spin;
  }, [spin]);

  const openFiles = (list: FileList | null) => {
    const files = list ? [...list] : [];
    if (!files.length) return;
    const glb = files.find((f) => /\.glb$/i.test(f.name));
    if (!glb) {
      setError('Drop a .glb file together with its texture images.');
      return;
    }
    run(glb.name, (r) => r.loadFiles(files));
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    openFiles(e.dataTransfer.files);
  };

  return (
    <div
      className="model-viewer"
      style={{ position: 'fixed', inset: 0 }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }} />
      <section className="panel" style={{ position: 'absolute', top: 10, left: 10, maxWidth: 'min(560px, calc(100vw - 20px))', maxHeight: 'calc(100vh - 20px)', overflow: 'auto', padding: '10px 12px', fontSize: 12 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--amber)', letterSpacing: '0.06em', textTransform: 'uppercase', fontSize: 11, marginRight: 'auto' }}>Model viewer</strong>
          <button onClick={() => picker.current?.click()} disabled={busy}>Open files…</button>
          <button onClick={() => run('crate.glb', (r) => r.loadUrl(SAMPLE_MODEL))} disabled={busy}>Sample</button>
          <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" checked={spin} onChange={(e) => setSpin(e.target.checked)} /> Spin
          </label>
          {onExit && <button onClick={onExit}>Back</button>}
          <input ref={picker} type="file" multiple accept=".glb,image/png,image/jpeg,image/webp,image/avif" hidden onChange={(e) => openFiles(e.target.files)} />
        </div>
        <p style={{ margin: '6px 0', color: 'var(--muted)' }}>Drop a .glb with its texture images (e.g. Hull_BaseColor.png, Hull_Normal.png, Hull_ORM.png), or load one with ?model=url and a .pbr.json manifest beside it.</p>
        {busy && <p>Loading…</p>}
        {error && <p style={{ color: '#ff7b6b' }}>{error}</p>}
        {summary && (
          <>
            <p style={{ margin: '6px 0' }}>
              <strong>{summary.name}</strong> · {Math.round(summary.triangles).toLocaleString()} tris · {summary.size.map((v) => v.toFixed(2)).join(' × ')} m
            </p>
            <table className="model-report" style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', paddingRight: 8 }}>Material</th>
                  {COLUMNS.map((c) => (
                    <th key={c.slot} style={{ padding: '0 4px', color: 'var(--muted)', fontWeight: 500 }}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.report.map((r) => (
                  <tr key={r.name}>
                    <td style={{ paddingRight: 8 }}>{r.name || '(unnamed)'}</td>
                    {COLUMNS.map((c) => {
                      const s = r.slots[c.slot];
                      return (
                        <td key={c.slot} title={s ?? 'none'} style={{ textAlign: 'center', color: s === 'external' ? '#7bd88f' : s === 'embedded' ? '#8fb8ff' : '#555' }}>
                          {s === 'external' ? '●' : s === 'embedded' ? '◆' : '·'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
              <span style={{ color: '#7bd88f' }}>●</span> external texture · <span style={{ color: '#8fb8ff' }}>◆</span> embedded in the GLB
            </p>
            {summary.warnings.length > 0 && (
              <ul style={{ margin: '6px 0 0', paddingLeft: 16, color: '#ffc46b' }}>
                {summary.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
      {dragging && (
        <div style={{ position: 'absolute', inset: 0, border: '3px dashed var(--amber)', background: 'rgba(0,0,0,0.35)', display: 'grid', placeItems: 'center', pointerEvents: 'none', fontSize: 20 }}>
          Drop .glb and textures
        </div>
      )}
    </div>
  );
}
