import { useRef, useState } from 'react';
import { DIFFICULTIES, getDifficulty, payNote, payTag } from '../../gameplay/difficulty/Difficulty';
import { CRANE_MODELS, DEFAULT_CAREER_SETUP, type CareerDifficulty, type CareerMode, type CareerSetup, type FreePlayConfig } from '../../gameplay/career/CareerSystem';
import { factoryConfig } from '../../gameplay/career/CraneCatalogue';
import { PORTS } from '../../gameplay/cargo/CargoGenerator';
import { VESSEL_CLASSES } from '../../gameplay/cargo/CargoGenerator';
import { WEATHER_MODES } from '../../environments/shared/conditions';
import { useMenuNav } from './useMenuNav';

export interface NewCareerScreenProps {
  onBack: () => void;
  onCreate: (setup: CareerSetup) => void;
}

const copyDefaults = (): CareerSetup => ({ ...DEFAULT_CAREER_SETUP, freePlay: { ...DEFAULT_CAREER_SETUP.freePlay, shipTypes: [...DEFAULT_CAREER_SETUP.freePlay.shipTypes] } });

/** New Career dialog. Free-play tuning is deliberately hidden in campaign mode. */
export function NewCareerScreen({ onBack, onCreate }: NewCareerScreenProps) {
  const body = useRef<HTMLDivElement>(null);
  useMenuNav(body);
  const [setup, setSetup] = useState<CareerSetup>(copyDefaults);
  const [tour, setTour] = useState<'yes' | 'no'>('no');
  const free = setup.mode === 'free';
  const setFree = (patch: Partial<FreePlayConfig>) => setSetup((s) => ({ ...s, freePlay: { ...s.freePlay, ...patch } }));
  const toggleShip = (id: string) => setFree({ shipTypes: setup.freePlay.shipTypes.includes(id) ? setup.freePlay.shipTypes.filter((x) => x !== id) : [...setup.freePlay.shipTypes, id] });
  const valid = setup.name.trim().length > 0 && (!free || setup.freePlay.shipTypes.length > 0);

  return (
    <div className="settings new-career screen-in">
      <div className="settings-head">
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        <h2>New career</h2>
      </div>
      <div className="settings-body" ref={body}>
        <form className="career-form" onSubmit={(e) => { e.preventDefault(); if (valid) onCreate({ ...setup, name: setup.name.trim(), guidedTour: tour === 'yes' }); }}>
          <label className="form-field">
            <span>Career name</span>
            <small>Choose the name shown on this save.</small>
            <input type="text" value={setup.name} maxLength={60} required onChange={(e) => setSetup({ ...setup, name: e.target.value })} />
          </label>
          <div className="form-grid">
            <label className="form-field">
              <span>Difficulty</span>
              <small>{getDifficulty(setup.difficulty).summary} {payNote(setup.difficulty)}. Change it any time in Settings.</small>
              <select value={setup.difficulty} onChange={(e) => setSetup({ ...setup, difficulty: e.target.value as CareerDifficulty })}>
                {DIFFICULTIES.map((d) => <option key={d.id} value={d.id}>{payTag(d.id) ? `${d.label} (${payTag(d.id)})` : d.label}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>Port / location</span>
              <small>The ship calls at this port.</small>
              <select value={setup.portId} onChange={(e) => setSetup({ ...setup, portId: e.target.value })}>
                {PORTS.map((port) => <option key={port.code} value={port.code}>{port.name} ({port.code})</option>)}
              </select>
            </label>
          </div>
          <label className="form-field">
            <span>Game mode</span>
            <small>Campaign is the standard career. Free to play unlocks crane and environment tuning.</small>
            <select value={setup.mode} onChange={(e) => setSetup({ ...setup, mode: e.target.value as CareerMode })}>
              <option value="campaign">Campaign mode</option><option value="free">Free to play</option>
            </select>
          </label>

          {free && (
            <fieldset className="free-play-options">
              <legend>Free-to-play setup</legend>
              <div className="form-grid">
                <label className="form-field">
                  <span>Crane</span><small>Choose the machine you want to operate.</small>
                  <select value={setup.freePlay.craneId} onChange={(e) => setFree({ craneId: e.target.value })}>
                    {CRANE_MODELS.map((model) => <option key={model.craneId} value={model.craneId}>Gen {factoryConfig(model.craneId).generation} · {factoryConfig(model.craneId).name}</option>)}
                  </select>
                </label>
                <label className="form-field">
                  <span>Weather</span><small>Starting conditions at the berth.</small>
                  <select value={setup.freePlay.weather} onChange={(e) => setFree({ weather: e.target.value })}>
                    {WEATHER_MODES.map((weather) => <option key={weather.id} value={weather.id}>{weather.label}</option>)}
                  </select>
                </label>
              </div>
              <label className="form-field range-field">
                <span>Sway amount</span><small>0 is manual; 4 is precision anti-sway.</small>
                <input type="range" min={0} max={4} step={1} value={setup.freePlay.swayAmount} onChange={(e) => setFree({ swayAmount: Number(e.target.value) })} />
                <output>Level {setup.freePlay.swayAmount}</output>
              </label>
              <div className="ship-type-options">
                <span>Ship types</span>
                {VESSEL_CLASSES.map((ship) => (
                  <label key={ship.id}><input type="checkbox" checked={setup.freePlay.shipTypes.includes(ship.id)} onChange={() => toggleShip(ship.id)} /> {ship.className}</label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="tour-question">
            <span>Would you like a guided tour of the game?</span>
            <div role="radiogroup" aria-label="Guided tour">
              <button type="button" role="radio" aria-checked={tour === 'yes'} className={`chip${tour === 'yes' ? ' on' : ''}`} onClick={() => setTour('yes')}>Yes, show me</button>
              <button type="button" role="radio" aria-checked={tour === 'no'} className={`chip${tour === 'no' ? ' on' : ''}`} onClick={() => setTour('no')}>No, start career</button>
            </div>
          </div>
          <div className="form-actions">
            <button type="button" className="chip" onClick={onBack}>Cancel</button>
            <button type="submit" className="chip buy" disabled={!valid}>Create career</button>
          </div>
        </form>
      </div>
    </div>
  );
}
