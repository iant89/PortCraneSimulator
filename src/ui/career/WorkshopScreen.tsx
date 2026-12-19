import { useMemo, useRef, useState } from 'react';
import { buildCraneConfig, CRANE_MODELS, craneStats, factoryConfig, getModel, purchasableTiers, tierPrice, UPGRADES, type CraneStat, type FittedUpgrades, type UpgradeCategoryId } from '../../gameplay/career/CraneCatalogue';
import type { CareerSystem } from '../../gameplay/career/CareerSystem';
import { useMenuNav } from '../menu/useMenuNav';
import { usd } from '../../gameplay/career/money';

/** Kept as the existing import name for career screens; all values are USD. */
export { usd };

const fmt = (s: CraneStat) => (typeof s.value === 'number' ? `${s.value >= 100 ? Math.round(s.value).toLocaleString('en-GB') : s.value.toFixed(2)}${s.unit ? ` ${s.unit}` : ''}` : s.value);

/** Arrow for a changed stat: green when the change is an improvement. */
const delta = (now: CraneStat, next: CraneStat | undefined) => {
  if (!next || typeof now.value !== 'number' || typeof next.value !== 'number' || Math.abs(next.value - now.value) < 1e-9) {
    return next && next.value !== now.value ? <em className="up">→ {fmt(next)}</em> : null;
  }
  const better = now.better === 'lower' ? next.value < now.value : next.value > now.value;
  return <em className={better ? 'up' : 'down'}>→ {fmt(next)}</em>;
};

export interface WorkshopScreenProps {
  career: CareerSystem;
  /** Called after any purchase or crane change, to persist. */
  onChange: () => void;
  onBack: () => void;
}

/**
 * Crane workshop (spec §19, §23.1, §25 "Crane upgrades"): buy crane models,
 * choose the crane for the next shift and fit upgrades. Each tier shows what
 * it changes in the simulation, as numbers, before it is bought.
 */
export function WorkshopScreen({ career, onChange, onBack }: WorkshopScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [, bump] = useState(0);
  const [selected, setSelected] = useState(career.state.activeCraneId);
  const [preview, setPreview] = useState<UpgradeCategoryId | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const owned = career.owned(selected);
  const model = getModel(selected);
  const config = useMemo(() => (owned ? buildCraneConfig(selected, owned.upgrades) : factoryConfig(selected)), [selected, owned, career.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const stats = craneStats(config);
  const previewStats = useMemo(() => {
    if (!owned || !preview) return null;
    const check = career.checkUpgrade(selected, preview);
    if (!check.tier) return null;
    const next: FittedUpgrades = { ...owned.upgrades, [preview]: check.tier };
    return craneStats(buildCraneConfig(selected, next));
  }, [owned, preview, selected, career, career.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const after = (text: string) => {
    setMessage(text);
    bump((n) => n + 1);
    onChange();
  };

  const buyCrane = () => {
    const r = career.buyCrane(selected);
    if (r.ok) after(`Bought the ${config.name} crane for ${usd(r.price)}. It is now your crane for the next shift.`);
    else setMessage(r.reason);
  };

  const fit = (cat: UpgradeCategoryId) => {
    const r = career.buyUpgrade(selected, cat);
    if (r.ok) after(`Purchased ${UPGRADES.find((u) => u.id === cat)!.tiers[r.tier! - 1].name} for ${usd(r.price)}.`);
    else setMessage(r.reason);
  };

  return (
    <div className="settings workshop screen-in">
      <div className="settings-head">
        <h2>Crane workshop</h2>
        <span className="chip static balance">{usd(career.balance)}</span>
        <button className="back-btn" onClick={onBack}>
          Back
        </button>
      </div>
      <div className="workshop-body" ref={body}>
        <nav className="workshop-models" aria-label="Crane models">
          {CRANE_MODELS.map((m) => {
            const c = factoryConfig(m.craneId);
            const own = career.owned(m.craneId);
            const active = career.state.activeCraneId === m.craneId;
            return (
              <button key={m.craneId} className={`setup-option ${selected === m.craneId ? 'on' : ''}`} onClick={() => { setSelected(m.craneId); setPreview(null); setMessage(null); }} data-autofocus={active ? '' : undefined}>
                <b>
                  Gen {c.generation} · {c.name}
                </b>
                <span>{active ? 'In service · your crane' : own ? 'Owned · in the yard' : m.price === 0 ? 'Starting crane' : usd(m.price)}</span>
              </button>
            );
          })}
        </nav>

        <section className="workshop-detail">
          <div className="workshop-title">
            <div>
              <h3>
                Gen {config.generation} · {config.name}
              </h3>
              <p className="note">{model.blurb}</p>
            </div>
            {owned ? (
              career.state.activeCraneId === selected ? (
                <span className="chip static on">In service</span>
              ) : (
                <button className="chip" onClick={() => career.setActiveCrane(selected) && after(`The ${config.name} crane will work your next shift.`)}>
                  Put in service
                </button>
              )
            ) : (
              <button className="chip buy" onClick={buyCrane} disabled={!career.checkCranePurchase(selected).ok}>
                Purchase · {usd(model.price)}
              </button>
            )}
          </div>
          {message && <div className="workshop-msg" role="status">{message}</div>}

          <div className="workshop-grid">
            <div className="stat-sheet" aria-label="Crane specification">
              {stats.map((s, i) => (
                <div key={s.id} className={previewStats && previewStats[i].value !== s.value ? 'changed' : ''}>
                  <span>{s.label}</span>
                  <b>{fmt(s)}</b>
                  {previewStats && delta(s, previewStats[i])}
                </div>
              ))}
              {!owned && <p className="note">Factory specification. Upgrades can take it further, but never past what the structure and drives allow.</p>}
            </div>

            {owned && (
              <div className="upgrade-list">
                {UPGRADES.map((cat) => {
                  const fitted = career.fittedTier(selected, cat.id);
                  const check = career.checkUpgrade(selected, cat.id);
                  const nextTier = check.tier ? cat.tiers[check.tier - 1] : null;
                  const options = purchasableTiers(selected, cat.id);
                  const purchased = options.filter((tier) => tier <= fitted).length;
                  const fullyUpgraded = (!check.ok && check.reason === 'Fully upgraded') || (options.length > 0 && purchased === options.length);
                  return (
                    <div key={cat.id} className={`upgrade-row${fullyUpgraded ? ' fully-upgraded' : ''}`} onMouseEnter={() => setPreview(cat.id)} onFocus={() => setPreview(cat.id)}>
                      <div className="upgrade-head">
                        <b>{cat.label}</b>
                        {fullyUpgraded ? (
                          <span className="fully-upgraded-badge">FULLY UPGRADED</span>
                        ) : (
                          <span
                            className="upgrade-progress"
                            role="progressbar"
                            aria-label={`${cat.label} upgrades`}
                            aria-valuemin={0}
                            aria-valuemax={options.length}
                            aria-valuenow={purchased}
                          >
                            <i style={{ width: `${options.length ? (purchased / options.length) * 100 : 100}%` }} />
                            <b>{purchased}/{options.length}</b>
                          </span>
                        )}
                      </div>
                      <p>{nextTier ? `${nextTier.name}: ${nextTier.description}` : cat.summary}</p>
                      {!fullyUpgraded && nextTier && (
                        <button className="chip buy" disabled={!check.ok} onClick={() => fit(cat.id)} title={check.ok ? undefined : check.reason}>
                          Purchase <span className="purchase-price">{usd(check.ok ? check.price : tierPrice(model, cat.id, check.tier!))}</span>
                        </button>
                      )}
                      {!fullyUpgraded && !check.ok && <small className="upgrade-reason">{check.reason}</small>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
