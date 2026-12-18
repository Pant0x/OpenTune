import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  readLocalBooleanSetting,
  writeLocalBooleanSetting,
} from "../../internal/durableLocalSetting";

/**
 * Optional YouTube Music account integration settings.
 *
 * Connecting a YouTube Music account is completely optional, and each sync capability
 * (library/playlists, liked songs, listening history, play reporting, and authenticated
 * stream resolution) can be turned on or off independently.
 */

const AUTHENTICATED_STREAMING_KEY = "youtube-authenticated-streaming";
const SCROBBLING_KEY = "youtube-scrobbling";
const SYNC_LIBRARY_KEY = "youtube-sync-library";
const SYNC_LIKES_KEY = "youtube-sync-likes";
const SYNC_HISTORY_KEY = "youtube-sync-history";
const CHANGE_EVENT = "youtube-account-settings-change";

let cachedAuthenticatedStreaming: boolean | null = null;
let cachedScrobbling: boolean | null = null;
let cachedSyncLibrary: boolean | null = null;
let cachedSyncLikes: boolean | null = null;
let cachedSyncHistory: boolean | null = null;

function readAuthenticatedStreaming(): boolean {
  if (cachedAuthenticatedStreaming === null) {
    cachedAuthenticatedStreaming = readLocalBooleanSetting(AUTHENTICATED_STREAMING_KEY, true);
  }
  return cachedAuthenticatedStreaming;
}

function readScrobbling(): boolean {
  if (cachedScrobbling === null) {
    cachedScrobbling = readLocalBooleanSetting(SCROBBLING_KEY, true);
  }
  return cachedScrobbling;
}

function readSyncLibrary(): boolean {
  if (cachedSyncLibrary === null) {
    cachedSyncLibrary = readLocalBooleanSetting(SYNC_LIBRARY_KEY, true);
  }
  return cachedSyncLibrary;
}

function readSyncLikes(): boolean {
  if (cachedSyncLikes === null) {
    cachedSyncLikes = readLocalBooleanSetting(SYNC_LIKES_KEY, true);
  }
  return cachedSyncLikes;
}

function readSyncHistory(): boolean {
  if (cachedSyncHistory === null) {
    cachedSyncHistory = readLocalBooleanSetting(SYNC_HISTORY_KEY, true);
  }
  return cachedSyncHistory;
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

// The mini-player window writes the same keys, so a cross-window change drops the cache too.
if (typeof window !== "undefined") {
  window.addEventListener("storage", () => {
    cachedAuthenticatedStreaming = null;
    cachedScrobbling = null;
    cachedSyncLibrary = null;
    cachedSyncLikes = null;
    cachedSyncHistory = null;
  });
}

export function usesAuthenticatedStreaming(): boolean {
  return readAuthenticatedStreaming();
}

export function usesYouTubeScrobbling(): boolean {
  return readScrobbling();
}

export function usesYouTubeLibrarySync(): boolean {
  return readSyncLibrary();
}

export function usesYouTubeLikesSync(): boolean {
  return readSyncLikes();
}

export function usesYouTubeHistorySync(): boolean {
  return readSyncHistory();
}

export function setAuthenticatedStreaming(enabled: boolean): void {
  cachedAuthenticatedStreaming = enabled;
  writeLocalBooleanSetting(AUTHENTICATED_STREAMING_KEY, enabled, CHANGE_EVENT);
}

export function setYouTubeScrobbling(enabled: boolean): void {
  cachedScrobbling = enabled;
  writeLocalBooleanSetting(SCROBBLING_KEY, enabled, CHANGE_EVENT);
}

export function setYouTubeLibrarySync(enabled: boolean): void {
  cachedSyncLibrary = enabled;
  writeLocalBooleanSetting(SYNC_LIBRARY_KEY, enabled, CHANGE_EVENT);
}

export function setYouTubeLikesSync(enabled: boolean): void {
  cachedSyncLikes = enabled;
  writeLocalBooleanSetting(SYNC_LIKES_KEY, enabled, CHANGE_EVENT);
}

export function setYouTubeHistorySync(enabled: boolean): void {
  cachedSyncHistory = enabled;
  writeLocalBooleanSetting(SYNC_HISTORY_KEY, enabled, CHANGE_EVENT);
}

export async function hydrateYouTubeAccountSettings(): Promise<void> {
  await Promise.all([
    hydrateLocalBooleanSetting(AUTHENTICATED_STREAMING_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SCROBBLING_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SYNC_LIBRARY_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SYNC_LIKES_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(SYNC_HISTORY_KEY, true, CHANGE_EVENT),
  ]);
  cachedAuthenticatedStreaming = null;
  cachedScrobbling = null;
  cachedSyncLibrary = null;
  cachedSyncLikes = null;
  cachedSyncHistory = null;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useAuthenticatedStreaming(): boolean {
  return useSyncExternalStore(subscribe, readAuthenticatedStreaming, () => true);
}

export function useYouTubeScrobbling(): boolean {
  return useSyncExternalStore(subscribe, readScrobbling, () => true);
}

export function useYouTubeLibrarySync(): boolean {
  return useSyncExternalStore(subscribe, readSyncLibrary, () => true);
}

export function useYouTubeLikesSync(): boolean {
  return useSyncExternalStore(subscribe, readSyncLikes, () => true);
}

export function useYouTubeHistorySync(): boolean {
  return useSyncExternalStore(subscribe, readSyncHistory, () => true);
}
