/**
 * The frontend half of the Rust audio engine.
 *
 * Rust owns decoding, output and the clock; this module owns the invoke calls and the cached
 * position that makes them look synchronous. `AudioEngine` calls it and does not know it is
 * talking to another process.
 *
 * Position is pushed rather than polled: Rust emits `native-audio-position` every 250 ms, the
 * same cadence `PlayerController` ticks at. `getCurrentTime()` has to be synchronous — it is
 * read on every progress frame — so it answers from the last event rather than awaiting an
 * `invoke` that could not resolve in time anyway.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { logInternalWarn } from "../internal/logging";
import { isTauriEnvironment } from "../lib/oauthService";
import type { RustAudioSource } from "../datasource/types";

export type { RustAudioSource };

type PositionEvent = {
  trackId: string;
  positionSec: number;
  durationSec: number;
};

type EndedEvent = { trackId: string };

let positionSec = 0;
let durationSec = 0;
let positionTrackId: string | null = null;
let lastPositionTime = 0;
let isAudioPlaying = false;
let playbackSpeedScale = 1;
let endedListener: (() => void) | null = null;
let unlisten: Promise<UnlistenFn[]> | null = null;

/*
 * Subscribed once for the whole process, not once per engine.
 *
 * There is one Rust engine and one set of events, but a `PlayerController` — and therefore an
 * `AudioEngine` — exists per tab. Listeners per engine would each handle every event and the
 * `ended` callback would fire once per open tab, advancing the queue several times on one track
 * end. Which engine owns `ended` is decided by `setEndedListener`, and only the playback owner
 * ever sets it.
 */
function ensureListening(): Promise<UnlistenFn[]> {
  if (typeof window !== "undefined" && !isTauriEnvironment()) {
    return Promise.resolve([]);
  }
  if (!unlisten) {
    unlisten = Promise.all([
      listen<PositionEvent>("native-audio-position", (event) => {
        positionTrackId = event.payload.trackId;
        positionSec = event.payload.positionSec;
        durationSec = event.payload.durationSec;
        lastPositionTime = performance.now();
        isAudioPlaying = true;
      }),
      listen<EndedEvent>("native-audio-ended", () => {
        // Zeroed after, not before: the listener needs the final position to tell a track that
        // finished from a stream that died.
        isAudioPlaying = false;
        lastPositionTime = 0;
        endedListener?.();
        positionSec = 0;
        positionTrackId = null;
      }),
    ]);
  }
  return unlisten;
}

export function setEndedListener(listener: (() => void) | null): void {
  endedListener = listener;
  if (listener) void ensureListening();
}

/**
 * Decodes a track onto a deck. `standby` targets the idle deck, which `transition` later swaps
 * to. Resolves with the duration Rust decoded, or `fallbackDurationSec` when the container
 * declares none.
 */
export async function load(
  trackId: string,
  source: RustAudioSource,
  fallbackDurationSec: number,
  standby = false,
): Promise<number> {
  await ensureListening();
  const duration = await invoke<number>("native_audio_load", {
    trackId,
    source,
    durationSec: fallbackDurationSec,
    standby,
  });
  if (!standby) {
    positionTrackId = trackId;
    positionSec = 0;
    durationSec = duration;
  }
  return duration;
}

export function play(): Promise<void> {
  isAudioPlaying = true;
  lastPositionTime = performance.now();
  return invoke("native_audio_play");
}

export function pause(): Promise<void> {
  if (isAudioPlaying && lastPositionTime > 0) {
    const elapsedSec = (performance.now() - lastPositionTime) / 1000;
    positionSec += Math.min(0.35, elapsedSec);
  }
  isAudioPlaying = false;
  lastPositionTime = 0;
  return invoke("native_audio_pause");
}

export async function stop(): Promise<void> {
  isAudioPlaying = false;
  lastPositionTime = 0;
  positionSec = 0;
  durationSec = 0;
  positionTrackId = null;
  await invoke("native_audio_stop");
}

export async function seek(seconds: number): Promise<void> {
  // Written through immediately so the progress bar does not snap back to the old position for
  // the up-to-250 ms before Rust's next event confirms the move.
  positionSec = Math.max(0, seconds);
  lastPositionTime = performance.now();
  await invoke("native_audio_seek", { positionSec: positionSec });
}

export function setVolume(volume: number, muted: boolean): Promise<void> {
  return invoke("native_audio_set_volume", { volume, muted });
}

function updatePlaybackSpeedScale(nextSpeed: number): void {
  const safeSpeed = Math.min(4, Math.max(0.25, Number.isFinite(nextSpeed) ? nextSpeed : 1));
  if (isAudioPlaying && lastPositionTime > 0) {
    positionSec = getCurrentTime();
    lastPositionTime = performance.now();
  }
  playbackSpeedScale = safeSpeed;
}

export function getPlaybackSpeedScale(): number {
  return playbackSpeedScale;
}

export function setRate(rate: number): Promise<void> {
  updatePlaybackSpeedScale(rate);
  return invoke("native_audio_set_rate", { rate });
}

export interface RustAudioEffectsPayload {
  isEqEnabled: boolean;
  eqGains: number[];
  isReverbEnabled: boolean;
  reverbLevel: number;
  pitchShiftRatio: number;
  sinkSpeed: number;
}

export function setEffects(payload: RustAudioEffectsPayload): Promise<void> {
  updatePlaybackSpeedScale(payload.sinkSpeed);
  return invoke("native_audio_set_effects", {
    isEqEnabled: payload.isEqEnabled,
    eqGains: payload.eqGains,
    isReverbEnabled: payload.isReverbEnabled,
    reverbLevel: payload.reverbLevel,
    pitchShiftRatio: payload.pitchShiftRatio,
    sinkSpeed: payload.sinkSpeed,
  });
}

export type OutputDevice = { id: string; name: string; isDefault: boolean };

/** Devices cpal can currently see. Cheap — does not open a device or touch the audio thread. */
export function listOutputDevices(): Promise<OutputDevice[]> {
  return invoke<OutputDevice[]>("native_audio_list_output_devices");
}

/**
 * Switches the device the engine plays to, by the `id` `listOutputDevices` reported. `null` is
 * the OS default. Clears whatever was loaded if the audio thread was already running — the
 * caller reloads the current track the same way a dead stream recovers elsewhere in this file.
 */
export function setOutputDevice(id: string | null): Promise<void> {
  return invoke("native_audio_set_output_device", { id });
}

export function transition(trackId: string, fadeMs: number): Promise<boolean> {
  return invoke<boolean>("native_audio_transition", { trackId, fadeMs });
}

export function hasStandby(trackId: string): Promise<boolean> {
  return invoke<boolean>("native_audio_has_standby", { trackId });
}

export function dropStandby(): Promise<void> {
  return invoke("native_audio_drop_standby");
}

/** Stops and clears the active deck only. See `Command::DropActive` on the Rust side. */
export function dropActive(): Promise<void> {
  isAudioPlaying = false;
  lastPositionTime = 0;
  return invoke("native_audio_drop_active");
}

/**
 * Drops the audio bodies the local media server is holding.
 *
 * Not strictly a Rust-engine call, but this is its only caller: the media server exists to feed
 * an `<audio>` element, and the Rust engine is the one path that has none. Lives here rather
 * than in a module of its own because one invoke does not need one.
 *
 * Resolves with how many bodies were dropped — zero when the app launched straight into the
 * Rust engine, because the server is lazy and was never started.
 */
export function releaseMediaServer(): Promise<number> {
  return invoke<number>("media_server_release");
}

export function getCurrentTime(): number {
  if (isAudioPlaying && lastPositionTime > 0) {
    const elapsedSec = ((performance.now() - lastPositionTime) / 1000) * playbackSpeedScale;
    const extrapolated = positionSec + Math.min(0.35 * Math.max(1, playbackSpeedScale), elapsedSec);
    return durationSec > 0 ? Math.min(durationSec, extrapolated) : extrapolated;
  }
  return positionSec;
}

export function getDuration(): number {
  return durationSec;
}

/** The track Rust last reported on, so a stale event for a skipped track can be ignored. */
export function getPositionTrackId(): string | null {
  return positionTrackId;
}

/** Records the deck swap on this side, since `transition` produces no load event. */
export function adoptTransitioned(trackId: string, duration: number): void {
  positionTrackId = trackId;
  positionSec = 0;
  lastPositionTime = performance.now();
  isAudioPlaying = true;
  durationSec = duration;
}

export function warn(context: string, error: unknown): void {
  logInternalWarn(context, {
    error: error instanceof Error ? error.message : String(error),
  });
}

export type PlaybackStatus = {
  trackId: string | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
};

/** Directly instructs the Rust core to play a track with immediate low-latency streaming. */
export async function playTrack(trackId: string, streamHint?: string): Promise<number> {
  await ensureListening();
  return invoke<number>("play_track", { trackId, streamHint });
}

/** Pre-fetches audio chunks or confirms disk-cache status for upcoming tracks. */
export async function prefetchTracks(trackIds: string[]): Promise<number> {
  if (trackIds.length === 0) return 0;
  return invoke<number>("prefetch_tracks", { trackIds });
}

/** Queries real-time low-latency playback status from the native audio engine. */
export async function getPlaybackStatus(): Promise<PlaybackStatus> {
  const status = await invoke<{
    track_id: string | null;
    is_playing: boolean;
    position_sec: number;
    duration_sec: number;
  }>("get_playback_status");
  return {
    trackId: status.track_id,
    isPlaying: status.is_playing,
    positionSec: status.position_sec,
    durationSec: status.duration_sec,
  };
}

/** Saves a resolved audio stream URL into the Rust core's in-memory LRU cache with TTL. */
export async function cacheStreamUrl(
  trackId: string,
  url: string,
  mimeType = "audio/webm",
  cookie?: string,
  ttlSec?: number,
): Promise<void> {
  return invoke("cache_stream_url", { trackId, url, mimeType, cookie, ttlSec });
}

