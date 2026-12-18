import { useSyncExternalStore } from "react";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";

/**
 * Per-track lyric timing offset, in seconds.
 *
 * LRCLIB matches on title, artist and a duration within two seconds, which is loose enough
 * to return a *different master* — a remaster, a radio edit, a live cut — whose words land a
 * second off. The data is fine; it just belongs to a slightly different recording. Rather
 * than throw the match away, let the listener nudge it and remember the nudge.
 *
 * Per track rather than global: this corrects a bad match, not device latency, so it must
 * not follow the listener onto the next song.
 */
const STORAGE_KEY = "lyrics-offset";

/** Nudge granularity. Sub-second, because that is the size of the error being corrected. */
export const OFFSET_STEP_SEC = 0.25;
export const MAX_OFFSET_SEC = 60;
/** Beyond this the wrong lyrics are being forced onto a song; a fresh match would serve better. */
const MAX_ENTRIES = 200;

export function clampOffset(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  const clamped = Math.min(MAX_OFFSET_SEC, Math.max(-MAX_OFFSET_SEC, seconds));
  /* Snapped to the step so a run of nudges cannot accumulate binary float error into a
     stored 0.7500000000000001, which then renders as "+0.8s" and never returns to zero. */
  return Math.round(clamped / OFFSET_STEP_SEC) * OFFSET_STEP_SEC;
}

export const DEFAULT_OFFSET_SEC = 0;

/**
 * Drops defaults and caps the table.
 *
 * Default (0s) offsets spend the budget on nothing, so omit them. The cap keeps the
 * oldest entries out by relying on object key insertion order.
 */
export function pruneOffsets(entries: Record<string, number>): Record<string, number> {
  const kept: Record<string, number> = {};
  const ids = Object.keys(entries).filter((id) => entries[id] !== DEFAULT_OFFSET_SEC);
  for (const id of ids.slice(Math.max(0, ids.length - MAX_ENTRIES))) {
    kept[id] = entries[id];
  }
  return kept;
}

let cache: Record<string, number> | null = null;
const listeners = new Set<() => void>();

function readAll(): Record<string, number> {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    cache = parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    // A corrupt or unreadable entry is not worth failing a screen over.
    cache = {};
  }
  return cache;
}

export function getLyricsOffset(trackId: string | undefined): number {
  if (!trackId) return DEFAULT_OFFSET_SEC;
  const value = readAll()[trackId];
  return typeof value === "number" ? value : DEFAULT_OFFSET_SEC;
}

export function setLyricsOffset(trackId: string, seconds: number): void {
  const next = { ...readAll() };
  const value = clampOffset(seconds);
  if (value === DEFAULT_OFFSET_SEC) delete next[trackId];
  else next[trackId] = value;

  cache = pruneOffsets(next);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Quota or a locked profile: the offset still applies for this session.
  }
  void setAppSetting(STORAGE_KEY, cache);
  for (const listener of listeners) listener();
}

/** Millisecond-accurate offset setter used by the Liner 1:1 sync control popover (-0.1s / +0.1s / ms). */
export function setLyricsOffsetExact(trackId: string, seconds: number): void {
  if (!Number.isFinite(seconds)) return;
  const clamped = Math.min(MAX_OFFSET_SEC, Math.max(-MAX_OFFSET_SEC, seconds));
  const value = Math.round(clamped * 1000) / 1000;
  const next = { ...readAll() };
  if (Math.abs(value) < 0.001) delete next[trackId];
  else next[trackId] = value;

  cache = pruneOffsets(next);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {}
  void setAppSetting(STORAGE_KEY, cache);
  for (const listener of listeners) listener();
}

export async function hydrateLyricsOffset(): Promise<void> {
  const stored = await getAppSetting<unknown>(STORAGE_KEY);
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    cache = pruneOffsets(stored as Record<string, number>);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch {}
    for (const listener of listeners) listener();
  } else {
    const local = readAll();
    if (Object.keys(local).length > 0) {
      void setAppSetting(STORAGE_KEY, local);
    }
  }
}

function subscribe(listener: () => void): () => void {
  const onChange = () => {
    // Another window wrote the key, so the in-memory copy is stale by definition.
    cache = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onChange);
  };
}

export function useLyricsOffset(trackId: string | undefined): number {
  return useSyncExternalStore(
    subscribe,
    () => getLyricsOffset(trackId),
    () => DEFAULT_OFFSET_SEC,
  );
}

