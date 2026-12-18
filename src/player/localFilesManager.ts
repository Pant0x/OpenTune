import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import type { Track } from "../datasource/types";
import {
  readLocalPlaylists,
  writeLocalPlaylists,
  writeLocalPlaylistTracks,
  readLocalPlaylistTracks,
  type LocalPlaylist,
  LOCAL_ARTWORK_PREFIX,
} from "./localPlaylists";

const LOCAL_FOLDER_STORAGE_KEY = "amber-local-music-folder-v1";
const LOCAL_FOLDER_CHANGE_EVENT = "amber-local-folder-changed";
const LOCAL_FILES_STORAGE_KEY = "opentune-local-audio-files-v1";
const LOCAL_FILES_CHANGE_EVENT = "opentune-local-files-changed";

interface LocalAudioFile {
  path: string;
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  hasArtwork: boolean;
}

import { getAppSetting, removeAppSetting, setAppSetting } from "../internal/appSettings";

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => fn());
}

export function getLocalMusicFolder(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(LOCAL_FOLDER_STORAGE_KEY) || null;
}

export function setLocalMusicFolder(folderPath: string | null): void {
  if (typeof window === "undefined") return;
  if (folderPath) {
    try {
      localStorage.setItem(LOCAL_FOLDER_STORAGE_KEY, folderPath);
    } catch {}
    void setAppSetting(LOCAL_FOLDER_STORAGE_KEY, folderPath);
  } else {
    try {
      localStorage.removeItem(LOCAL_FOLDER_STORAGE_KEY);
    } catch {}
    void removeAppSetting(LOCAL_FOLDER_STORAGE_KEY);
  }
  window.dispatchEvent(new CustomEvent(LOCAL_FOLDER_CHANGE_EVENT));
  notify();
}

export async function hydrateLocalMusicFolder(): Promise<void> {
  const stored = await getAppSetting<string>(LOCAL_FOLDER_STORAGE_KEY);
  if (typeof stored === "string" && stored.length > 0) {
    try {
      localStorage.setItem(LOCAL_FOLDER_STORAGE_KEY, stored);
    } catch {}
    window.dispatchEvent(new CustomEvent(LOCAL_FOLDER_CHANGE_EVENT));
    notify();
  } else {
    const local = getLocalMusicFolder();
    if (local) {
      void setAppSetting(LOCAL_FOLDER_STORAGE_KEY, local);
    }
  }
}

function subscribeFolder(callback: () => void) {
  listeners.add(callback);
  window.addEventListener(LOCAL_FOLDER_CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener(LOCAL_FOLDER_CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function useLocalMusicFolder(): string | null {
  return useSyncExternalStore(subscribeFolder, getLocalMusicFolder, () => null);
}


export function localAudioFileToTrack(file: LocalAudioFile): Track {
  const filename = file.path.split(/[\\/]/).pop()?.replace(/\.[^/.]+$/, "") || "Unknown title";
  return {
    id: `local:${btoa(unescape(encodeURIComponent(file.path)))}`,
    source: "local",
    title: file.title?.trim() || filename,
    artist: file.artist?.trim() || "Unknown artist",
    album: file.album?.trim() || undefined,
    durationSec: file.durationSec,
    artworkUrl: file.hasArtwork ? `${LOCAL_ARTWORK_PREFIX}${file.path}` : undefined,
    playlistItemId: file.path,
    localPath: file.path,
  };
}

let cachedScannedTracks: Track[] = [];
let cachedScannedFolder: string | null = null;
let scanPromise: Promise<Track[]> | null = null;

export async function scanLocalMusicFolder(folderPath?: string | null): Promise<Track[]> {
  const targetFolder = folderPath ?? getLocalMusicFolder();
  if (!targetFolder) {
    cachedScannedTracks = [];
    cachedScannedFolder = null;
    return [];
  }

  if (cachedScannedFolder === targetFolder && cachedScannedTracks.length > 0 && !scanPromise) {
    return cachedScannedTracks;
  }

  if (scanPromise) return scanPromise;

  scanPromise = (async () => {
    try {
      const files = await invoke<LocalAudioFile[]>("local_audio_scan", { paths: [targetFolder] });
      const tracks = files.map(localAudioFileToTrack);
      cachedScannedTracks = tracks;
      cachedScannedFolder = targetFolder;
      notify();
      return tracks;
    } catch (err) {
      console.error("Failed to scan local music folder:", err);
      return [];
    } finally {
      scanPromise = null;
    }
  })();

  return scanPromise;
}

export function getCachedLocalTracks(): Track[] {
  return cachedScannedTracks;
}

export function getAddedLocalFilePaths(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(LOCAL_FILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
  } catch {
    return [];
  }
}

function writeAddedLocalFilePaths(paths: string[]): void {
  if (typeof window === "undefined") return;
  const unique = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
  try {
    localStorage.setItem(LOCAL_FILES_STORAGE_KEY, JSON.stringify(unique));
  } catch {}
  void setAppSetting(LOCAL_FILES_STORAGE_KEY, unique);
  window.dispatchEvent(new CustomEvent(LOCAL_FILES_CHANGE_EVENT));
  notify();
}

export async function hydrateLocalMusicFiles(): Promise<void> {
  const stored = await getAppSetting<string[]>(LOCAL_FILES_STORAGE_KEY);
  if (Array.isArray(stored) && stored.length > 0) {
    try {
      localStorage.setItem(LOCAL_FILES_STORAGE_KEY, JSON.stringify(stored));
    } catch {}
    window.dispatchEvent(new CustomEvent(LOCAL_FILES_CHANGE_EVENT));
    notify();
  }
}

export async function addLocalMusicFilePaths(paths: string[]): Promise<Track[]> {
  const current = getAddedLocalFilePaths();
  const next = Array.from(new Set([...current, ...paths.map((p) => p.trim()).filter(Boolean)]));
  writeAddedLocalFilePaths(next);
  return scanAddedLocalFiles(next);
}

export function removeLocalMusicFilePath(filePath: string): void {
  const current = getAddedLocalFilePaths();
  writeAddedLocalFilePaths(current.filter((p) => p !== filePath));
}

export async function scanAddedLocalFiles(paths?: string[]): Promise<Track[]> {
  const list = paths ?? getAddedLocalFilePaths();
  if (!list.length) return [];
  try {
    const files = await invoke<LocalAudioFile[]>("local_audio_scan", { paths: list });
    return files.map(localAudioFileToTrack);
  } catch (err) {
    console.error("Failed to scan added local audio files:", err);
    return [];
  }
}

function subscribeFiles(callback: () => void) {
  listeners.add(callback);
  window.addEventListener(LOCAL_FILES_CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener(LOCAL_FILES_CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

let cachedRawFiles = "";
let cachedParsedFiles: string[] = [];

function getStableAddedLocalFilePaths(): string[] {
  if (typeof window === "undefined") return cachedParsedFiles;
  const raw = localStorage.getItem(LOCAL_FILES_STORAGE_KEY) || "[]";
  if (raw === cachedRawFiles) return cachedParsedFiles;
  cachedRawFiles = raw;
  try {
    const parsed = JSON.parse(raw);
    cachedParsedFiles = Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
  } catch {
    cachedParsedFiles = [];
  }
  return cachedParsedFiles;
}

export function useAddedLocalFilePaths(): string[] {
  return useSyncExternalStore(
    subscribeFiles,
    getStableAddedLocalFilePaths,
    () => cachedParsedFiles,
  );
}

/**
 * Set custom artwork for a local playlist.
 */
export function setLocalPlaylistArtwork(playlistId: string, artworkPathOrUrl: string): void {
  const playlists = readLocalPlaylists();
  const updated = playlists.map((p: LocalPlaylist) => (p.id === playlistId ? { ...p, artworkPath: artworkPathOrUrl } : p));
  writeLocalPlaylists(updated);
}

/**
 * Syncs the playlist's cover artwork to all tracks in that playlist.
 */
export function syncPlaylistArtworkToTracks(playlistId: string, artworkUrl: string): void {
  setLocalPlaylistArtwork(playlistId, artworkUrl);
  const allTracks = readLocalPlaylistTracks();
  const currentTracks = allTracks[playlistId] ?? [];
  const updatedTracks = currentTracks.map((t: Track) => ({
    ...t,
    artworkUrl: artworkUrl,
  }));
  allTracks[playlistId] = updatedTracks;
  writeLocalPlaylistTracks(allTracks);
}
