import { LiveSetting } from '../settings/LiveSetting';

/** Mixer levels, 0..1 each (spec §22 audio, Stage 9 settings). */
export interface AudioSettings {
  master: number;
  /** Drives, brakes, twistlocks, impacts, ropes. */
  machinery: number;
  /** Horn, warning beeps, the gantry travel alarm. */
  alerts: number;
  /** Wind, rain, harbour, trucks, thunder. */
  ambience: number;
  /** Silence the game while the tab or app is in the background. */
  muteInBackground: boolean;
}

export const DEFAULT_AUDIO: AudioSettings = { master: 0.8, machinery: 0.8, alerts: 0.8, ambience: 0.7, muteInBackground: true };

const level = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : d);

/** Older saves had master / music / effects: effects becomes machinery and alerts, music becomes ambience. */
export const sanitizeAudio = (raw: unknown): AudioSettings => {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUDIO };
  const r = raw as Partial<AudioSettings> & { effects?: number; music?: number };
  return {
    master: level(r.master, DEFAULT_AUDIO.master),
    machinery: level(r.machinery ?? r.effects, DEFAULT_AUDIO.machinery),
    alerts: level(r.alerts ?? r.effects, DEFAULT_AUDIO.alerts),
    ambience: level(r.ambience ?? r.music, DEFAULT_AUDIO.ambience),
    muteInBackground: typeof r.muteInBackground === 'boolean' ? r.muteInBackground : DEFAULT_AUDIO.muteInBackground,
  };
};

/**
 * Slider position to gain. Loudness is roughly logarithmic, so a linear
 * slider feels like all the change happens at the bottom; a cubic taper
 * (−18 dB at half travel, −9 dB at 0.7) feels even across the travel.
 */
export const sliderGain = (v: number): number => {
  const x = Math.min(Math.max(v, 0), 1);
  return x * x * x;
};

export const liveAudio = new LiveSetting<AudioSettings>(DEFAULT_AUDIO);
