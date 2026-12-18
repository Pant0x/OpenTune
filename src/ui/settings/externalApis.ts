import { useSyncExternalStore } from "react";
import {
  hydrateLocalBooleanSetting,
  readLocalBooleanSetting,
  writeLocalBooleanSetting,
} from "../../internal/durableLocalSetting";
import { getAppSetting, removeAppSetting, setAppSetting } from "../../internal/appSettings";

/**
 * Settings for external catalog, metadata, artwork, lyrics, and scrobbling APIs.
 *
 * - Free public APIs (LRCLIB, Deezer public search, iTunes Search, MusicBrainz, Cover Art Archive)
 *   work out of the box without any account or API key.
 * - Optional API-key / account APIs (YouTube Data API v3, Spotify Web API, Genius API, Last.fm)
 *   stay dormant until the user enters their own credentials or enables them.
 */

const ITUNES_ARTWORK_KEY = "external-api-itunes-artwork";
const DEEZER_CATALOG_KEY = "external-api-deezer-catalog";
const MUSICBRAINZ_KEY = "external-api-musicbrainz";

const YOUTUBE_API_KEY = "external-api-youtube-key";
const SPOTIFY_CLIENT_ID_KEY = "external-api-spotify-client-id";
const SPOTIFY_CLIENT_SECRET_KEY = "external-api-spotify-client-secret";
const GENIUS_TOKEN_KEY = "external-api-genius-token";

const LASTFM_ENABLED_KEY = "external-api-lastfm-enabled";
const LASTFM_API_KEY = "external-api-lastfm-key";
const LASTFM_SHARED_SECRET_KEY = "external-api-lastfm-secret";
const LASTFM_SESSION_KEY = "external-api-lastfm-session";
const LASTFM_USER_KEY = "external-api-lastfm-user";

const CHANGE_EVENT = "external-apis-settings-change";

function readBuildEnv(name: string): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return (env?.[name] ?? "").trim();
  } catch {
    return "";
  }
}

function readLocalString(key: string, fallback = ""): string {
  if (typeof window === "undefined") return fallback;
  try {
    const val = window.localStorage.getItem(key);
    return val !== null ? val.trim() : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalString(key: string, value: string): void {
  const clean = value.trim();
  if (typeof window !== "undefined") {
    try {
      if (clean) {
        window.localStorage.setItem(key, clean);
      } else {
        window.localStorage.removeItem(key);
      }
    } catch {}
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
  if (clean) {
    void setAppSetting(key, clean);
  } else {
    void removeAppSetting(key);
  }
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

// --- Free No-Account APIs ---

export function getItunesArtworkFallbackEnabled(): boolean {
  return readLocalBooleanSetting(ITUNES_ARTWORK_KEY, true);
}

export function setItunesArtworkFallbackEnabled(enabled: boolean): void {
  writeLocalBooleanSetting(ITUNES_ARTWORK_KEY, enabled, CHANGE_EVENT);
}

export function useItunesArtworkFallbackEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getItunesArtworkFallbackEnabled,
    () => true,
  );
}

export function getDeezerCatalogFallbackEnabled(): boolean {
  return readLocalBooleanSetting(DEEZER_CATALOG_KEY, true);
}

export function setDeezerCatalogFallbackEnabled(enabled: boolean): void {
  writeLocalBooleanSetting(DEEZER_CATALOG_KEY, enabled, CHANGE_EVENT);
}

export function useDeezerCatalogFallbackEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getDeezerCatalogFallbackEnabled,
    () => true,
  );
}

export function getMusicBrainzFallbackEnabled(): boolean {
  return readLocalBooleanSetting(MUSICBRAINZ_KEY, true);
}

export function setMusicBrainzFallbackEnabled(enabled: boolean): void {
  writeLocalBooleanSetting(MUSICBRAINZ_KEY, enabled, CHANGE_EVENT);
}

export function useMusicBrainzFallbackEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    getMusicBrainzFallbackEnabled,
    () => true,
  );
}

// --- Optional Account / API-Key Credentials ---

export function getYouTubeDataApiKey(): string {
  return readLocalString(YOUTUBE_API_KEY) || readBuildEnv("VITE_YOUTUBE_DATA_API_KEY");
}

export function setYouTubeDataApiKey(value: string): void {
  writeLocalString(YOUTUBE_API_KEY, value);
}

export function useYouTubeDataApiKey(): string {
  return useSyncExternalStore(subscribe, getYouTubeDataApiKey, () => "");
}

export function getSpotifyClientId(): string {
  return readLocalString(SPOTIFY_CLIENT_ID_KEY) || readBuildEnv("VITE_SPOTIFY_CLIENT_ID");
}

export function setSpotifyClientId(value: string): void {
  writeLocalString(SPOTIFY_CLIENT_ID_KEY, value);
}

export function useSpotifyClientId(): string {
  return useSyncExternalStore(subscribe, getSpotifyClientId, () => "");
}

export function getSpotifyClientSecret(): string {
  return readLocalString(SPOTIFY_CLIENT_SECRET_KEY) || readBuildEnv("VITE_SPOTIFY_CLIENT_SECRET");
}

export function setSpotifyClientSecret(value: string): void {
  writeLocalString(SPOTIFY_CLIENT_SECRET_KEY, value);
}

export function useSpotifyClientSecret(): string {
  return useSyncExternalStore(subscribe, getSpotifyClientSecret, () => "");
}

export function getGeniusAccessToken(): string {
  return readLocalString(GENIUS_TOKEN_KEY) || readBuildEnv("VITE_GENIUS_ACCESS_TOKEN");
}

export function setGeniusAccessToken(value: string): void {
  writeLocalString(GENIUS_TOKEN_KEY, value);
}

export function useGeniusAccessToken(): string {
  return useSyncExternalStore(subscribe, getGeniusAccessToken, () => "");
}

// --- Last.fm API & Scrobbling ---

export function getLastFmEnabled(): boolean {
  return readLocalBooleanSetting(LASTFM_ENABLED_KEY, false);
}

export function setLastFmEnabled(enabled: boolean): void {
  writeLocalBooleanSetting(LASTFM_ENABLED_KEY, enabled, CHANGE_EVENT);
}

export function useLastFmEnabled(): boolean {
  return useSyncExternalStore(subscribe, getLastFmEnabled, () => false);
}

export function getLastFmApiKey(): string {
  return readLocalString(LASTFM_API_KEY) || readBuildEnv("VITE_LASTFM_API_KEY");
}

export function setLastFmApiKey(value: string): void {
  writeLocalString(LASTFM_API_KEY, value);
}

export function useLastFmApiKey(): string {
  return useSyncExternalStore(subscribe, getLastFmApiKey, () => "");
}

export function getLastFmSharedSecret(): string {
  return readLocalString(LASTFM_SHARED_SECRET_KEY) || readBuildEnv("VITE_LASTFM_SHARED_SECRET");
}

export function setLastFmSharedSecret(value: string): void {
  writeLocalString(LASTFM_SHARED_SECRET_KEY, value);
}

export function useLastFmSharedSecret(): string {
  return useSyncExternalStore(subscribe, getLastFmSharedSecret, () => "");
}

export function getLastFmSessionKey(): string {
  return readLocalString(LASTFM_SESSION_KEY);
}

export function setLastFmSessionKey(value: string): void {
  writeLocalString(LASTFM_SESSION_KEY, value);
}

export function useLastFmSessionKey(): string {
  return useSyncExternalStore(subscribe, getLastFmSessionKey, () => "");
}

export function getLastFmUsername(): string {
  return readLocalString(LASTFM_USER_KEY);
}

export function setLastFmUsername(value: string): void {
  writeLocalString(LASTFM_USER_KEY, value);
}

export function useLastFmUsername(): string {
  return useSyncExternalStore(subscribe, getLastFmUsername, () => "");
}

export function disconnectLastFmSession(): void {
  setLastFmSessionKey("");
  setLastFmUsername("");
  setLastFmEnabled(false);
}

async function hydrateLocalString(key: string): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const saved = await getAppSetting<string>(key);
    if (typeof saved === "string" && saved.trim()) {
      window.localStorage.setItem(key, saved.trim());
    }
  } catch {}
}

export async function hydrateExternalApiSettings(): Promise<void> {
  await Promise.all([
    hydrateLocalBooleanSetting(ITUNES_ARTWORK_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(DEEZER_CATALOG_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(MUSICBRAINZ_KEY, true, CHANGE_EVENT),
    hydrateLocalBooleanSetting(LASTFM_ENABLED_KEY, false, CHANGE_EVENT),
    hydrateLocalString(YOUTUBE_API_KEY),
    hydrateLocalString(SPOTIFY_CLIENT_ID_KEY),
    hydrateLocalString(SPOTIFY_CLIENT_SECRET_KEY),
    hydrateLocalString(GENIUS_TOKEN_KEY),
    hydrateLocalString(LASTFM_API_KEY),
    hydrateLocalString(LASTFM_SHARED_SECRET_KEY),
    hydrateLocalString(LASTFM_SESSION_KEY),
    hydrateLocalString(LASTFM_USER_KEY),
  ]);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}
