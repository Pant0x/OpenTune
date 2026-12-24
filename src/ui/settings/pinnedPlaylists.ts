import { useSyncExternalStore } from "react";
import {
  hydrateLocalJsonSetting,
  readLocalJsonSetting,
  writeLocalJsonSetting,
} from "../../internal/durableLocalSetting";

export const MAX_PINNED_PLAYLISTS = 4;

const STORAGE_KEY = "opentune:pinned-playlists:v1";
const CHANGE_EVENT = "opentune:pinned-playlists:change";
const EMPTY: string[] = [];

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function normalizePlaylistId(id: string): string {
  return id.replace(/^VL/, "");
}

function isExcludedPinnedId(id: string): boolean {
  const norm = normalizePlaylistId(id).trim().toUpperCase();
  return !norm || norm === "LM";
}

let cached: string[] | null = null;

function readIds(): string[] {
  if (cached === null) {
    cached = (readLocalJsonSetting<string[]>(STORAGE_KEY, isIdList) ?? EMPTY)
      .filter((id) => !isExcludedPinnedId(id))
      .slice(0, MAX_PINNED_PLAYLISTS);
  }
  return cached;
}

function writeIds(ids: string[], options?: { skipCloudDirty?: boolean }): void {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const trimmed = id.trim();
    if (!trimmed || isExcludedPinnedId(trimmed)) continue;
    const norm = normalizePlaylistId(trimmed);
    if (seen.has(norm)) continue;
    seen.add(norm);
    unique.push(trimmed);
    if (unique.length >= MAX_PINNED_PLAYLISTS) break;
  }
  cached = unique;
  writeLocalJsonSetting(STORAGE_KEY, unique);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
    if (!options?.skipCloudDirty) {
      window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail: { kind: "library" } }));
    }
  }
}

export function replacePinnedPlaylistIds(
  ids: string[],
  options?: { skipCloudDirty?: boolean },
): void {
  writeIds(ids, options);
}

function subscribe(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", () => {
    cached = null;
  });
  window.addEventListener("opentune:playlist-deleted", (event: Event) => {
    const deletedId = (event as CustomEvent<{ playlistId?: string }>).detail?.playlistId;
    if (!deletedId) return;
    unpinPlaylist(deletedId);
  });
}

export function getPinnedPlaylistIds(): string[] {
  return readIds();
}

export function isPlaylistPinned(playlistId: string): boolean {
  const norm = normalizePlaylistId(playlistId);
  return readIds().some((id) => normalizePlaylistId(id) === norm);
}

export function pinPlaylist(playlistId: string): { pinned: boolean; limitReached: boolean } {
  if (isExcludedPinnedId(playlistId)) {
    return { pinned: false, limitReached: false };
  }
  const current = readIds();
  const norm = normalizePlaylistId(playlistId);
  if (current.some((id) => normalizePlaylistId(id) === norm)) {
    return { pinned: true, limitReached: false };
  }
  if (current.length >= MAX_PINNED_PLAYLISTS) {
    return { pinned: false, limitReached: true };
  }
  writeIds([...current, playlistId]);
  return { pinned: true, limitReached: false };
}

export function unpinPlaylist(playlistId: string): void {
  const current = readIds();
  const norm = normalizePlaylistId(playlistId);
  const next = current.filter((id) => normalizePlaylistId(id) !== norm);
  if (next.length === current.length) return;
  writeIds(next);
}

export function togglePinPlaylist(playlistId: string): { pinned: boolean; limitReached: boolean } {
  if (isPlaylistPinned(playlistId)) {
    unpinPlaylist(playlistId);
    return { pinned: false, limitReached: false };
  }
  return pinPlaylist(playlistId);
}

export function setPinnedPlaylistIds(ids: string[]): void {
  writeIds(ids);
}

export async function hydratePinnedPlaylists(): Promise<void> {
  await hydrateLocalJsonSetting(STORAGE_KEY, isIdList);
  cached = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

export function usePinnedPlaylistIds(): string[] {
  return useSyncExternalStore(subscribe, readIds, () => EMPTY);
}
