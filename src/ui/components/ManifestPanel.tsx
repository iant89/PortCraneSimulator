import { useMemo, useState } from 'react';
import type { CargoManifestSystem, CargoDirection, ClearanceStatus, ManifestEntry, ManifestFilter } from '../../gameplay/cargo/CargoManifestSystem';
import { CONTAINER_TYPES, type ContainerKind, type ContainerSize } from '../../gameplay/cargo/ContainerTypes';
import { formatSlot, type SlotRef } from '../../gameplay/cargo/Vessel';

export interface ManifestPanelProps {
  manifest: CargoManifestSystem;
  /** Bumps whenever the manifest changes, so the table re-renders. */
  version: number;
  /** Container the crane is currently working, highlighted. */
  jobContainerId: string | null;
  onClose: () => void;
}

const KINDS: Array<[ContainerKind, string]> = [
  ['dry', 'Standard'],
  ['highCube', 'High cube'],
  ['reefer', 'Reefer'],
  ['openTop', 'Open top'],
  ['tank', 'Tank'],
  ['flatRack', 'Flat rack'],
];
const CLEARANCE: ClearanceStatus[] = ['LASHED', 'UNLASHING', 'CLEARED', 'IN HAND', 'ASHORE', 'STAGED', 'CALLED', 'STOWED', 'SECURING', 'SECURED'];
const MAX_ROWS = 150;

const num = (v: string): number | undefined => (v.trim() === '' || Number.isNaN(Number(v)) ? undefined : Number(v));

/** Cargo manifest (spec §11, §24.2): every container, filterable, synchronised with the simulation. */
export function ManifestPanel({ manifest, version, jobContainerId, onClose }: ManifestPanelProps) {
  const [id, setId] = useState('');
  const [bay, setBay] = useState('');
  const [row, setRow] = useState('');
  const [tier, setTier] = useState('');
  const [size, setSize] = useState<'' | ContainerSize>('');
  const [kind, setKind] = useState<'' | ContainerKind>('');
  const [clearance, setClearance] = useState<'' | ClearanceStatus>('');
  const [direction, setDirection] = useState<'' | CargoDirection>('IMPORT');
  const [selected, setSelected] = useState<string | null>(null);

  const filter: ManifestFilter = {
    id: id || undefined,
    bay: num(bay),
    row: num(row),
    tier: num(tier),
    size: size || undefined,
    kind: kind || undefined,
    clearance: clearance || undefined,
    direction: direction || undefined,
  };
  const rows = useMemo(() => manifest.filter(filter), [manifest, version, id, bay, row, tier, size, kind, clearance, direction]);
  const summary = useMemo(() => manifest.summary(), [manifest, version]);
  const sel = selected ? manifest.get(selected) : undefined;
  const sizes = [...new Set(CONTAINER_TYPES.map((t) => t.size))];

  return (
    <section className="manifest" aria-label="Cargo manifest">
      <header className="manifest-head">
        <div>
          <b>{manifest.identity.name}</b>
          <span>
            {manifest.identity.imo} · {manifest.identity.flag} · {manifest.vessel.className}
          </span>
        </div>
        <button className="manifest-close" onClick={onClose} aria-label="Close manifest">
          ✕
        </button>
      </header>
      <div className="manifest-stats">
        <div>
          <span>ABOARD</span>
          <b>{summary.aboard}</b>
        </div>
        <div>
          <span>DISCHARGE</span>
          <b>
            {summary.discharged}/{summary.discharged + summary.toDischarge}
          </b>
        </div>
        <div>
          <span>LOAD</span>
          <b>
            {summary.loaded}/{summary.loaded + summary.toLoad}
          </b>
        </div>
        <div>
          <span>TRANSFERS</span>
          <b>{summary.completedTransfers}</b>
        </div>
      </div>
      <div className="manifest-filters">
        <input placeholder="Container ID" value={id} onChange={(e) => setId(e.target.value)} aria-label="Filter by container ID" />
        <input placeholder="Bay" inputMode="numeric" value={bay} onChange={(e) => setBay(e.target.value)} aria-label="Filter by bay" />
        <input placeholder="Row" inputMode="numeric" value={row} onChange={(e) => setRow(e.target.value)} aria-label="Filter by row" />
        <input placeholder="Tier" inputMode="numeric" value={tier} onChange={(e) => setTier(e.target.value)} aria-label="Filter by tier" />
        <select value={direction} onChange={(e) => setDirection(e.target.value as CargoDirection | '')} aria-label="Filter by movement">
          <option value="">All cargo</option>
          <option value="IMPORT">Discharge</option>
          <option value="EXPORT">Load</option>
          <option value="THROUGH">Remain aboard</option>
        </select>
        <select value={size} onChange={(e) => setSize(e.target.value as ContainerSize | '')} aria-label="Filter by size">
          <option value="">Any size</option>
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value as ContainerKind | '')} aria-label="Filter by type">
          <option value="">Any type</option>
          {KINDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select value={clearance} onChange={(e) => setClearance(e.target.value as ClearanceStatus | '')} aria-label="Filter by clearance status">
          <option value="">Any status</option>
          {CLEARANCE.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <div className="manifest-table" role="table">
        <div className="manifest-row head" role="row">
          <span>CONTAINER</span>
          <span>LOCATION</span>
          <span>TYPE</span>
          <span>KG</span>
          <span>DEST</span>
          <span>STATUS</span>
        </div>
        {rows.slice(0, MAX_ROWS).map((e) => (
          <ManifestRow key={e.container.containerId} e={e} manifest={manifest} job={e.container.containerId === jobContainerId} selected={selected === e.container.containerId} onSelect={setSelected} />
        ))}
        {rows.length > MAX_ROWS && <div className="manifest-more">{rows.length - MAX_ROWS} more: narrow the filter</div>}
        {rows.length === 0 && <div className="manifest-more">No containers match</div>}
      </div>
      {sel && (
        <div className="manifest-detail">
          <b>{sel.container.containerId}</b> · {sel.line.name}
          <br />
          {sel.container.type.label} ({sel.container.type.isoCode}) · {sel.container.grossMass.toLocaleString()} kg · {sel.cargoClass} · {sel.commodity}
          <br />
          {sel.origin.name} → {sel.destination.name} · {manifest.locationLabel(sel)}
          {sel.assignedSlot && !sel.slot ? ' · loading assignment' : ''} · condition {sel.lifecycle.record.damage.damaged ? 'DAMAGED' : 'GOOD'} · state {sel.lifecycle.state}
        </div>
      )}
    </section>
  );
}

function ManifestRow({ e, manifest, job, selected, onSelect }: { e: ManifestEntry; manifest: CargoManifestSystem; job: boolean; selected: boolean; onSelect: (id: string) => void }) {
  const status = manifest.clearance(e);
  const tone = status === 'CLEARED' || status === 'SECURED' ? 'ok' : status === 'LASHED' ? 'dim' : status === 'UNLASHING' || status === 'IN HAND' || status === 'CALLED' || status === 'SECURING' ? 'warn' : '';
  const compact = (slot: SlotRef) => formatSlot(manifest.vessel, slot).replace(/BAY |ROW |TIER /g, '').replace(/ \/ /g, '-');
  const loc = e.slot ? compact(e.slot) : e.assignedSlot ? `→ ${compact(e.assignedSlot)}` : manifest.locationLabel(e);
  return (
    <button className={`manifest-row ${job ? 'job' : ''} ${selected ? 'selected' : ''}`} role="row" onClick={() => onSelect(e.container.containerId)}>
      <span>{e.container.containerId}</span>
      <span>{loc}</span>
      <span>
        {e.container.type.size.replace('ft', '')} {e.container.type.isoCode.slice(2)}
      </span>
      <span>{(e.container.grossMass / 1000).toFixed(1)}t</span>
      <span>{e.destination.code.slice(1)}</span>
      <span className={tone}>{status}</span>
    </button>
  );
}

