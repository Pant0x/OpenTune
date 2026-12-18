/**
 * Equalizer, Speed, Pitch, and Reverb DSP state and presets (matching Liner's 10-band EQ & XR controls).
 */

import { useSyncExternalStore } from "react";

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_FREQUENCY_LABELS = ["32", "64", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"] as const;
export const EQ_Q = 1.4;
export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;
export const MAX_CUSTOM_EQ_PRESETS = 12;
export const FLAT_EQ_GAINS: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2.0;
export const SPEED_STEP = 0.05;
export const PITCH_MIN = -12;
export const PITCH_MAX = 12;
export const PITCH_STEP = 0.5;
export const REVERB_MIN = 0.05;
export const REVERB_MAX = 1.0;

export type EqPresetCategory = "enhance" | "genre" | "accent";

export interface EqPreset {
  id: string;
  label: string;
  category: EqPresetCategory;
  gains: readonly number[];
}

export interface CustomEqPreset {
  id: string;
  name: string;
  gains: number[];
}

export const EQ_PRESETS: readonly EqPreset[] = [
  // Enhance
  { id: "hifi", label: "Hi-Fi", category: "enhance", gains: [2, 1.5, 0.5, 0, -0.5, 0, 0.5, 1.5, 2, 2.5] },
  { id: "clarity", label: "Clarity", category: "enhance", gains: [0, 0, -0.5, -1.5, -1, 0, 1.5, 2, 1.5, 1] },
  { id: "warmth", label: "Warmth", category: "enhance", gains: [1.5, 2, 1.5, 0.5, 0, 0, -0.5, -1, -1, -1.5] },
  { id: "spacious", label: "Spacious", category: "enhance", gains: [1, 1, 0, -1, -1.5, -1, 0, 1, 2, 2.5] },
  { id: "headphones", label: "Headphones", category: "enhance", gains: [2.5, 2, 1, 0, -0.5, 0, 1, 1.5, 0.5, -0.5] },
  { id: "laptop", label: "Laptop", category: "enhance", gains: [-4, -1, 2, 2.5, 1, 0, 1, 1.5, 1, 0] },
  { id: "night", label: "Night", category: "enhance", gains: [-2, -1.5, -0.5, 0, 0.5, 1, 1, 0, -1, -2] },
  { id: "punch", label: "Punch", category: "enhance", gains: [1, 2, 1.5, 0, -1.5, -0.5, 1, 1.5, 0.5, 0] },
  { id: "smooth", label: "Smooth", category: "enhance", gains: [0.5, 0.5, 0.5, 0, 0, 0, -1, -2, -1, 0] },
  // Genres
  { id: "pop", label: "Pop", category: "genre", gains: [-1, 0, 1.5, 2.5, 2, 0.5, -0.5, 0, 1, 1.5] },
  { id: "rock", label: "Rock", category: "genre", gains: [3, 2.5, 1, -0.5, -1, -0.5, 1, 2, 2.5, 2.5] },
  { id: "hiphop", label: "Hip-Hop", category: "genre", gains: [4, 3.5, 1.5, 0.5, -0.5, -0.5, 0.5, 0, 1, 1.5] },
  { id: "electronic", label: "Electronic", category: "genre", gains: [3.5, 3, 1, 0, -1.5, 0, 1, 1, 2.5, 3] },
  { id: "jazz", label: "Jazz", category: "genre", gains: [2, 1.5, 0.5, 1, -1, -1, 0, 1, 1.5, 2] },
  { id: "classical", label: "Classical", category: "genre", gains: [2, 1.5, 1, 0.5, 0, 0, 0, 1, 1.5, 2] },
  { id: "acoustic", label: "Acoustic", category: "genre", gains: [1.5, 1, 1, 1.5, 0.5, 0.5, 1, 1.5, 1, 0.5] },
  { id: "rnb", label: "R&B", category: "genre", gains: [3, 3, 1.5, 0, -1, 0, 1, 1, 1.5, 2] },
  { id: "lofi", label: "Lo-Fi", category: "genre", gains: [1, 1.5, 2, 1, 0, -0.5, -1.5, -2.5, -4, -6] },
  // Accents
  { id: "bass", label: "Bass Boost", category: "accent", gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: "deep_bass", label: "Deep Bass", category: "accent", gains: [9, 8, 5, 1, -1, 0, 0, 0, 0, 0] },
  { id: "less_bass", label: "Less Bass", category: "accent", gains: [-6, -5, -3, -1, 0, 0, 0, 0, 0, 0] },
  { id: "vocal", label: "Vocal", category: "accent", gains: [-2, -2, -1, 0, 2, 4, 4, 2, 0, -1] },
  { id: "treble", label: "Treble", category: "accent", gains: [0, 0, 0, 0, 0, 0, 2, 4, 5, 6] },
  { id: "loudness", label: "Loudness", category: "accent", gains: [5, 4, 2, 0, -1, 0, 0, 2, 4, 5] },
];

export interface AudioEffectsState {
  isEqEnabled: boolean;
  eqGains: number[];
  eqCustomPresets: CustomEqPreset[];
  playbackRate: number;
  pitchSemitones: number;
  isPitchLinked: boolean;
  keepSpeedAcrossTracks: boolean;
  isReverbEnabled: boolean;
  reverbLevel: number;
}

const STORAGE_KEY = "opentune:audio-effects:v1";

export function clampEqGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, value));
  return Math.round(clamped * 2) / 2;
}

export function roundStepped(value: number, step: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  return Number((Math.round(clamped / step) * step).toFixed(3));
}

export function sanitizeGains(gains: unknown): number[] {
  if (!Array.isArray(gains)) return [...FLAT_EQ_GAINS];
  return EQ_FREQUENCIES.map((_, i) => clampEqGain(typeof gains[i] === "number" ? gains[i] : 0));
}

export function computeEqPreampDb(gains: readonly number[], isEqEnabled: boolean): number {
  if (!isEqEnabled) return 0;
  // Evaluate true cascaded peaking filter peak gain so cumulative bass curves never clip
  const sampleRate = 48000;
  const activeFilters: Array<{ b0: number; b1: number; b2: number; a1: number; a2: number }> = [];
  for (let i = 0; i < EQ_FREQUENCIES.length; i += 1) {
    const gainDb = gains[i] ?? 0;
    if (Math.abs(gainDb) < 0.05) continue;
    const freq = EQ_FREQUENCIES[i];
    const a = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * freq) / sampleRate;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * EQ_Q);
    const a0 = 1 + alpha / a;
    activeFilters.push({
      b0: (1 + alpha * a) / a0,
      b1: (-2 * cosW0) / a0,
      b2: (1 - alpha * a) / a0,
      a1: (-2 * cosW0) / a0,
      a2: (1 - alpha / a) / a0,
    });
  }
  if (activeFilters.length === 0) return 0;

  let peakMag = 1;
  const steps = 40;
  const minLog = Math.log(22);
  const maxLog = Math.log(20000);
  for (let s = 0; s <= steps; s += 1) {
    const freq = Math.exp(minLog + ((maxLog - minLog) * s) / steps);
    const w = (2 * Math.PI * freq) / sampleRate;
    const cos1 = Math.cos(w);
    const sin1 = -Math.sin(w);
    const cos2 = Math.cos(2 * w);
    const sin2 = -Math.sin(2 * w);
    let mag = 1;
    for (const f of activeFilters) {
      const nRe = f.b0 + f.b1 * cos1 + f.b2 * cos2;
      const nIm = f.b1 * sin1 + f.b2 * sin2;
      const dRe = 1 + f.a1 * cos1 + f.a2 * cos2;
      const dIm = f.a1 * sin1 + f.a2 * sin2;
      mag *= Math.sqrt((nRe * nRe + nIm * nIm) / Math.max(1e-18, dRe * dRe + dIm * dIm));
    }
    if (mag > peakMag) peakMag = mag;
  }
  if (peakMag <= 1.02) return 0;
  return Number((20 * Math.log10(0.89 / peakMag)).toFixed(2));
}

export function computeEffectiveRates(state: Pick<
  AudioEffectsState,
  "playbackRate" | "pitchSemitones" | "isPitchLinked"
>): { sinkSpeed: number; pitchShiftRatio: number } {
  const rate = Math.min(SPEED_MAX, Math.max(SPEED_MIN, state.playbackRate || 1));
  const semi = Math.min(PITCH_MAX, Math.max(PITCH_MIN, state.pitchSemitones || 0));
  const pitchMultiplier = Math.pow(2, semi / 12);

  if (state.isPitchLinked) {
    // Vinyl/tape mode: resampling alters pitch along with tempo cleanly
    return {
      sinkSpeed: Number((rate * pitchMultiplier).toFixed(5)),
      pitchShiftRatio: 1,
    };
  }
  // Key-locked mode: sink sets tempo, independent pitch stage compensates speed transposition
  return {
    sinkSpeed: rate,
    pitchShiftRatio: Number((pitchMultiplier / rate).toFixed(5)),
  };
}

export function gainsEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== EQ_FREQUENCIES.length || b.length !== EQ_FREQUENCIES.length) return false;
  return a.every((v, i) => Math.abs(v - b[i]) < 0.05);
}

export function findMatchingEqPreset(gains: readonly number[]): EqPreset | null {
  return EQ_PRESETS.find((preset) => gainsEqual(preset.gains, gains)) ?? null;
}

export function findMatchingCustomPreset(
  customs: readonly CustomEqPreset[],
  gains: readonly number[],
): CustomEqPreset | null {
  return customs.find((preset) => gainsEqual(preset.gains, gains)) ?? null;
}

export function isEqActiveEffect(state: Pick<AudioEffectsState, "isEqEnabled" | "eqGains">): boolean {
  return state.isEqEnabled && state.eqGains.some((g) => Math.abs(g) > 0.05);
}

export function isSpeedPitchActiveEffect(
  state: Pick<AudioEffectsState, "playbackRate" | "pitchSemitones" | "isReverbEnabled">,
): boolean {
  return (
    Math.abs(state.playbackRate - 1) > 0.01 ||
    Math.abs(state.pitchSemitones) > 0.05 ||
    state.isReverbEnabled
  );
}

const DEFAULT_STATE: AudioEffectsState = {
  isEqEnabled: false,
  eqGains: [...FLAT_EQ_GAINS],
  eqCustomPresets: [],
  playbackRate: 1.0,
  pitchSemitones: 0,
  isPitchLinked: true,
  keepSpeedAcrossTracks: true,
  isReverbEnabled: false,
  reverbLevel: 0.35,
};

function readInitialState(): AudioEffectsState {
  if (typeof localStorage === "undefined") return { ...DEFAULT_STATE, eqGains: [...FLAT_EQ_GAINS] };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE, eqGains: [...FLAT_EQ_GAINS] };
    const parsed = JSON.parse(raw) as Partial<AudioEffectsState>;
    const customPresets: CustomEqPreset[] = Array.isArray(parsed.eqCustomPresets)
      ? parsed.eqCustomPresets
          .filter(
            (p): p is CustomEqPreset =>
              Boolean(p && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.gains)),
          )
          .slice(0, MAX_CUSTOM_EQ_PRESETS)
          .map((p) => ({
            id: p.id,
            name: p.name.slice(0, 24),
            gains: sanitizeGains(p.gains),
          }))
      : [];
    return {
      isEqEnabled: parsed.isEqEnabled === true,
      eqGains: sanitizeGains(parsed.eqGains),
      eqCustomPresets: customPresets,
      playbackRate: roundStepped(
        typeof parsed.playbackRate === "number" ? parsed.playbackRate : 1,
        SPEED_STEP,
        SPEED_MIN,
        SPEED_MAX,
      ),
      pitchSemitones: roundStepped(
        typeof parsed.pitchSemitones === "number" ? parsed.pitchSemitones : 0,
        PITCH_STEP,
        PITCH_MIN,
        PITCH_MAX,
      ),
      isPitchLinked: parsed.isPitchLinked !== false,
      keepSpeedAcrossTracks: parsed.keepSpeedAcrossTracks !== false,
      isReverbEnabled: parsed.isReverbEnabled === true,
      reverbLevel: roundStepped(
        typeof parsed.reverbLevel === "number" ? parsed.reverbLevel : 0.35,
        0.05,
        REVERB_MIN,
        REVERB_MAX,
      ),
    };
  } catch {
    return { ...DEFAULT_STATE, eqGains: [...FLAT_EQ_GAINS] };
  }
}

let state: AudioEffectsState = readInitialState();
const listeners = new Set<() => void>();
const effectChangeSubscribers = new Set<(state: AudioEffectsState) => void>();

function persistAndEmit(next: AudioEffectsState): void {
  state = next;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage full or restricted
    }
  }
  for (const l of listeners) l();
  for (const sub of effectChangeSubscribers) sub(next);
}

export function getAudioEffectsState(): AudioEffectsState {
  return state;
}

export function subscribeAudioEffects(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onAudioEffectsChange(cb: (state: AudioEffectsState) => void): () => void {
  effectChangeSubscribers.add(cb);
  return () => effectChangeSubscribers.delete(cb);
}

export function useAudioEffects(): AudioEffectsState {
  return useSyncExternalStore(subscribeAudioEffects, getAudioEffectsState, getAudioEffectsState);
}

export function setIsEqEnabled(enabled: boolean): void {
  if (state.isEqEnabled === enabled) return;
  persistAndEmit({ ...state, isEqEnabled: enabled });
}

export function setEqGains(gains: readonly number[]): void {
  persistAndEmit({ ...state, eqGains: sanitizeGains(gains) });
}

export function setEqBandGain(index: number, gainDb: number): void {
  if (index < 0 || index >= EQ_FREQUENCIES.length) return;
  const next = [...state.eqGains];
  next[index] = clampEqGain(gainDb);
  persistAndEmit({ ...state, eqGains: next, isEqEnabled: true });
}

export function saveCustomEqPreset(name: string): void {
  const cleanName = name.trim().slice(0, 24);
  if (!cleanName || state.eqCustomPresets.length >= MAX_CUSTOM_EQ_PRESETS) return;
  const preset: CustomEqPreset = {
    id: `custom_${Date.now()}`,
    name: cleanName,
    gains: sanitizeGains(state.eqGains),
  };
  persistAndEmit({
    ...state,
    eqCustomPresets: [...state.eqCustomPresets, preset],
  });
}

export function deleteCustomEqPreset(id: string): void {
  const next = state.eqCustomPresets.filter((p) => p.id !== id);
  if (next.length === state.eqCustomPresets.length) return;
  persistAndEmit({ ...state, eqCustomPresets: next });
}

export function setEffectsPlaybackRate(rate: number): void {
  const clamped = roundStepped(rate, SPEED_STEP, SPEED_MIN, SPEED_MAX);
  if (Math.abs(state.playbackRate - clamped) < 0.001) return;
  persistAndEmit({ ...state, playbackRate: clamped });
}

export function setPitchSemitones(semitones: number): void {
  const clamped = roundStepped(semitones, PITCH_STEP, PITCH_MIN, PITCH_MAX);
  if (Math.abs(state.pitchSemitones - clamped) < 0.001) return;
  persistAndEmit({ ...state, pitchSemitones: clamped });
}

export function setIsPitchLinked(linked: boolean): void {
  if (state.isPitchLinked === linked) return;
  persistAndEmit({ ...state, isPitchLinked: linked });
}

export function setKeepSpeedAcrossTracks(keep: boolean): void {
  if (state.keepSpeedAcrossTracks === keep) return;
  persistAndEmit({ ...state, keepSpeedAcrossTracks: keep });
}

export function setIsReverbEnabled(enabled: boolean): void {
  if (state.isReverbEnabled === enabled) return;
  const level = enabled && state.reverbLevel < 0.1 ? 0.35 : state.reverbLevel;
  persistAndEmit({ ...state, isReverbEnabled: enabled, reverbLevel: level });
}

export function setReverbLevel(level: number): void {
  const clamped = roundStepped(level, 0.05, REVERB_MIN, REVERB_MAX);
  if (Math.abs(state.reverbLevel - clamped) < 0.001) return;
  persistAndEmit({ ...state, reverbLevel: clamped });
}

export function resetTransientSpeedPitchReverbIfNeeded(): void {
  if (state.keepSpeedAcrossTracks) return;
  if (
    Math.abs(state.playbackRate - 1) < 0.001 &&
    Math.abs(state.pitchSemitones) < 0.001 &&
    !state.isReverbEnabled
  ) {
    return;
  }
  persistAndEmit({
    ...state,
    playbackRate: 1.0,
    pitchSemitones: 0,
    isReverbEnabled: false,
  });
}
