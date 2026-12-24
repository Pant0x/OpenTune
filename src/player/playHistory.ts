import { useSyncExternalStore } from "react";
import type { Track } from "../datasource/types";
import { logInternalWarn } from "../internal/logging";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

const STORAGE_KEY = "amber.play-history.v1";

/** 30 days in ms — history keeps all tracks played within a month and prunes older entries */
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;

export interface PlayHistoryEntry {
  track: Track;
  /** Epoch ms. */
  playedAt: number;
}

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cached: PlayHistoryEntry[] = [];

function getTrackFingerprint(track?: Track | null): string {
  if (!track) return "";
  const title = (track.title || "")
    .trim()
    .toLowerCase()
    .replace(/\s*\(.*?\)\s*/g, "")
    .replace(/\s*\[.*?\]\s*/g, "")
    .trim();
  const artist = (track.artist || "")
    .trim()
    .toLowerCase();
  if (title && artist) {
    return `${title}:::${artist}`;
  }
  return track.id || "";
}

function normalize(parsed: unknown): PlayHistoryEntry[] | null {
  if (!Array.isArray(parsed)) return null;
  const cutoff = Date.now() - THIRTY_DAYS_MS;
  const valid = parsed.filter((entry): entry is PlayHistoryEntry =>
    Boolean(entry)
    && typeof entry === "object"
    && typeof (entry as PlayHistoryEntry).playedAt === "number"
    && (entry as PlayHistoryEntry).playedAt >= cutoff
    && Boolean((entry as PlayHistoryEntry).track?.id),
  );
  // Deduplicate by track.id and normalized title/artist, keeping only the most recent entry.
  // Entries can come from older builds or remote sync, so the track shape is normalized here:
  // a non-array `artists` or missing strings have crashed list rows downstream.
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const deduplicated: PlayHistoryEntry[] = [];
  for (const entry of valid) {
    const track: Track = {
      ...entry.track,
      title: typeof entry.track.title === "string" ? entry.track.title : "",
      artist: typeof entry.track.artist === "string" ? entry.track.artist : "",
      artists: Array.isArray(entry.track.artists) ? entry.track.artists : undefined,
    };
    const normalizedEntry: PlayHistoryEntry = { ...entry, track };
    const key = getTrackFingerprint(track);
    if (!seenIds.has(track.id) && (!key || !seenKeys.has(key))) {
      seenIds.add(track.id);
      if (key) seenKeys.add(key);
      deduplicated.push(normalizedEntry);
    }
  }
  return deduplicated;
}

function read(): PlayHistoryEntry[] {
  if (typeof window === "undefined") return [];
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === cachedRaw) return cached;

  cachedRaw = raw;
  cached = [];
  if (!raw) return cached;

  try {
    cached = normalize(JSON.parse(raw)) ?? [];
  } catch (error) {
    logInternalWarn("playHistory.read failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return cached;
}

/**
 * Restores the history from durable storage, which local storage is not.
 *
 * What you listened to cannot be recovered from anywhere else — YouTube's own history is a
 * different list, and this one is the only record of it. That makes it worth a second copy
 * outside the webview, where a cleared profile cannot reach it.
 */
export async function hydratePlayHistory(): Promise<void> {
  const stored = normalize(await getAppSetting<unknown>(STORAGE_KEY));
  if (stored && stored.length > 0) {
    // Through write(), so the mirror is refreshed and anything already rendered is told.
    write(stored);
    return;
  }

  const local = read();
  if (local.length > 0) void setAppSetting(STORAGE_KEY, local);
}

function write(entries: PlayHistoryEntry[]): void {
  if (typeof window === "undefined") return;
  const cutoff = Date.now() - THIRTY_DAYS_MS;
  const trimmed = entries
    .filter((entry) => entry.playedAt >= cutoff)
    .slice(0, MAX_ENTRIES);
  cachedRaw = JSON.stringify(trimmed);
  cached = trimmed;
  try {
    localStorage.setItem(STORAGE_KEY, cachedRaw);
  } catch (error) {
    logInternalWarn("playHistory.write failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  void setAppSetting(STORAGE_KEY, trimmed);
  for (const listener of listeners) listener();
}

/**
 * Records a play. Newest first, which is the order the page reads in.
 *
 * Kept separate from PlayerController's `history` array on purpose: that one has no
 * timestamps and is load-bearing for skip-back and for filtering recommendations, so
 * reshaping it to carry times would put a display feature in the path of playback.
 */
let lastCloudDirtyAt = 0;

function notifyCloudHistoryDirty(): void {
  if (typeof window === "undefined") return;
  const now = Date.now();
  // Throttle cloud sync pings so rapid skips don't spam Supabase.
  if (now - lastCloudDirtyAt < 15_000) return;
  lastCloudDirtyAt = now;
  window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail: { kind: "library" } }));
}

export function recordPlay(track: Track): void {
  const entries = read();
  const now = Date.now();
  const targetKey = getTrackFingerprint(track);
  // Filter out any existing entry for this track so each song appears strictly once
  const filtered = entries.filter((e) => {
    if (e.track.id === track.id) return false;
    if (targetKey && getTrackFingerprint(e.track) === targetKey) return false;
    return true;
  });
  write([{ track, playedAt: now }, ...filtered]);
  notifyCloudHistoryDirty();
}

/**
 * Merges remote play history entries pulled from Supabase with local entries,
 * keeping the most recent timestamp per track and sorting newest-first.
 */
export function mergeRemotePlayHistory(remoteRaw: unknown): boolean {
  const remoteEntries = normalize(remoteRaw);
  if (!remoteEntries || remoteEntries.length === 0) return false;
  const localEntries = read();
  const byKey = new Map<string, PlayHistoryEntry>();
  for (const entry of [...localEntries, ...remoteEntries]) {
    const key = getTrackFingerprint(entry.track) || entry.track.id;
    const prev = byKey.get(key);
    if (!prev || entry.playedAt > prev.playedAt) {
      byKey.set(key, entry);
    }
  }
  const merged = Array.from(byKey.values()).sort((a, b) => b.playedAt - a.playedAt);
  const unchanged =
    merged.length === localEntries.length &&
    merged.every((item, idx) =>
      localEntries[idx]?.track.id === item.track.id &&
      localEntries[idx]?.playedAt === item.playedAt,
    );
  if (unchanged) return false;
  write(merged);
  return true;
}

export function clearPlayHistory(): void {
  write([]);
}

export function removePlayHistoryEntry(playedAt: number): void {
  write(read().filter((entry) => entry.playedAt !== playedAt));
}

export function getPlayHistory(): PlayHistoryEntry[] {
  return read();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window (the mini player) writes to the same key.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

const EMPTY: PlayHistoryEntry[] = [];

export function usePlayHistory(): PlayHistoryEntry[] {
  return useSyncExternalStore(subscribe, getPlayHistory, () => EMPTY);
}
