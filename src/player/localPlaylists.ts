import { invoke } from "@tauri-apps/api/core";
import type { Playlist, Track, TrackPage } from "../datasource/types";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

const STORAGE_KEY = "ytc-local-playlists-v1";
const LOCAL_PLAYLIST_TRACKS_STORAGE_KEY = "ytc-local-playlist-tracks-v1";
const LOCAL_PLAYLIST_TRACK_ORDER_KEY = "ytc-local-playlist-track-order-v1";
const LOCAL_PLAYLIST_PREFIX = "local-playlist:";
const LOCAL_PLAYLIST_TRACK_PREFIX = "local-playlist-track:";
const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedPlaylists: LocalPlaylist[] = [];
let cachedPlaylistItemsRaw: string | null = null;
let cachedPlaylistItems: Playlist[] = [];
let cachedPlaylistTracksRaw: string | null = null;
let cachedPlaylistTracks: Record<string, Track[]> = {};
let cachedTrackOrderRaw: string | null = null;
let cachedTrackOrder: Record<string, string[]> = {};
let hydrationStarted = false;

export interface LocalPlaylist {
  id: string;
  name: string;
  paths: string[];
  /** A cover the user picked. Absent means the bundled placeholder. */
  artworkPath?: string;
  description?: string;
  sourceKind?: "local" | "imported" | "community";
  sourceUrl?: string;
  sourceProvider?: string;
  origin?: "created" | "imported" | "saved";
  cloudId?: string;
  communitySourceId?: string;
  publishedAt?: string;
  updatedAt?: number;
  /**
   * Files hidden from this playlist even though a folder in `paths` still contains them.
   *
   * `paths` is a mixed list of folders and individually added files, so removing a song could
   * only ever work for the second kind — a track that came from a scanned folder is not in the
   * list, and filtering the list by its path removed nothing at all.
   */
  excludedPaths?: string[];
  privacy?: "public" | "private";
}

interface LocalAudioFile {
  path: string;
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  hasArtwork: boolean;
}

/**
 * Marks a track whose cover is embedded in the file rather than fetchable over HTTP.
 *
 * `TrackArtwork` resolves this through `local_audio_artwork` instead of the network. A scheme
 * rather than a flag on `Track` because everything downstream — the artwork cache, the ambient
 * wash, the media session — already keys off `artworkUrl`.
 */
export const LOCAL_ARTWORK_PREFIX = "local-art:";

/** Same idea for a loose image file on disk, used for playlist covers. */
export const LOCAL_IMAGE_PREFIX = "local-image:";

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${LOCAL_PLAYLIST_PREFIX}${crypto.randomUUID()}`;
  }
  return `${LOCAL_PLAYLIST_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function normalizePlaylist(value: unknown): LocalPlaylist | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<LocalPlaylist>;
  if (typeof candidate.id !== "string" || !candidate.id.startsWith(LOCAL_PLAYLIST_PREFIX)) return null;
  if (typeof candidate.name !== "string" || !candidate.name.trim()) return null;
  const paths = Array.isArray(candidate.paths)
    ? candidate.paths.filter((path): path is string => typeof path === "string" && path.trim().length > 0)
    : [];
  const artworkPath = typeof candidate.artworkPath === "string" && candidate.artworkPath.trim()
    ? candidate.artworkPath.trim()
    : undefined;
  const excluded = Array.isArray(candidate.excludedPaths)
    ? candidate.excludedPaths.filter((path): path is string =>
      typeof path === "string" && path.trim().length > 0)
    : [];
  return {
    id: candidate.id,
    name: candidate.name.trim(),
    paths: Array.from(new Set(paths.map((path) => path.trim()))),
    artworkPath,
    excludedPaths: Array.from(new Set(excluded.map((path) => path.trim()))),
    privacy: candidate.privacy === "public" ? "public" : "private",
    description: typeof candidate.description === "string" && candidate.description.trim() ? candidate.description : undefined,
    sourceKind: candidate.sourceKind === "imported" || candidate.sourceKind === "community" ? candidate.sourceKind : "local",
    sourceUrl: typeof candidate.sourceUrl === "string" && candidate.sourceUrl.trim() ? candidate.sourceUrl : undefined,
    sourceProvider: typeof candidate.sourceProvider === "string" && candidate.sourceProvider.trim() ? candidate.sourceProvider : undefined,
    origin: candidate.origin === "imported" || candidate.origin === "saved" ? candidate.origin : "created",
    cloudId: typeof candidate.cloudId === "string" && candidate.cloudId.trim() ? candidate.cloudId : undefined,
    communitySourceId: typeof candidate.communitySourceId === "string" && candidate.communitySourceId.trim() ? candidate.communitySourceId : undefined,
    publishedAt: typeof candidate.publishedAt === "string" ? candidate.publishedAt : undefined,
    updatedAt: typeof candidate.updatedAt === "number" ? candidate.updatedAt : undefined,
  };
}

export function readLocalPlaylists(): LocalPlaylist[] {
  if (typeof window === "undefined") return [];
  hydrateLocalPlaylistStorage();
  const raw = localStorage.getItem(STORAGE_KEY) ?? "[]";
  if (raw === cachedRaw) return cachedPlaylists;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    cachedRaw = raw;
    cachedPlaylists = parsed
      .map(normalizePlaylist)
      .filter((playlist): playlist is LocalPlaylist => Boolean(playlist));
    return cachedPlaylists;
  } catch {
    cachedRaw = raw;
    cachedPlaylists = [];
    return [];
  }
}

function emitCloudDirty(detail: { kind: "playlist" | "library" | "playlist-delete"; playlistId?: string }) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail }));
  }
}

export function writeLocalPlaylists(playlists: LocalPlaylist[], dirtyPlaylistId?: string): void {
  queueMicrotask(syncLocalAudioWatcher);
  if (typeof window === "undefined") return;
  const raw = JSON.stringify(playlists);
  writeLocalStorageJson(STORAGE_KEY, playlists);
  void setAppSetting(STORAGE_KEY, playlists);
  cachedRaw = raw;
  cachedPlaylists = playlists;
  listeners.forEach((listener) => listener());
  if (dirtyPlaylistId) emitCloudDirty({ kind: "playlist", playlistId: dirtyPlaylistId });
}

function normalizeStoredTrack(value: unknown): Track | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<Track>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return null;

  return {
    id: candidate.id,
    source: candidate.source ?? "youtube",
    title: candidate.title,
    artist: typeof candidate.artist === "string" && candidate.artist.trim()
      ? candidate.artist
      : "Unknown artist",
    artists: Array.isArray(candidate.artists) ? candidate.artists : undefined,
    album: typeof candidate.album === "string" ? candidate.album : undefined,
    durationSec: typeof candidate.durationSec === "number" ? candidate.durationSec : undefined,
    artworkUrl: typeof candidate.artworkUrl === "string" ? candidate.artworkUrl : undefined,
    playlistItemId: typeof candidate.playlistItemId === "string"
      ? candidate.playlistItemId
      : candidate.localPath ?? candidate.id,
    localPath: candidate.localPath,
  };
}

export function readLocalPlaylistTracks(): Record<string, Track[]> {
  if (typeof window === "undefined") return {};
  hydrateLocalPlaylistStorage();
  const raw = localStorage.getItem(LOCAL_PLAYLIST_TRACKS_STORAGE_KEY) ?? "{}";
  if (raw === cachedPlaylistTracksRaw) return cachedPlaylistTracks;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    cachedPlaylistTracksRaw = raw;
    cachedPlaylistTracks = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .map(([playlistId, tracks]) => [
          playlistId,
          Array.isArray(tracks)
            ? tracks.map(normalizeStoredTrack).filter((track): track is Track => Boolean(track))
            : [],
        ])
        .filter(([, tracks]) => tracks.length > 0),
    );
    return cachedPlaylistTracks;
  } catch {
    cachedPlaylistTracksRaw = raw;
    cachedPlaylistTracks = {};
    return {};
  }
}

export function writeLocalPlaylistTracks(playlistTracks: Record<string, Track[]>, dirtyPlaylistId?: string): void {
  if (typeof window === "undefined") return;
  const raw = JSON.stringify(playlistTracks);
  writeLocalStorageJson(LOCAL_PLAYLIST_TRACKS_STORAGE_KEY, playlistTracks);
  void setAppSetting(LOCAL_PLAYLIST_TRACKS_STORAGE_KEY, playlistTracks);
  cachedPlaylistTracksRaw = raw;
  cachedPlaylistTracks = playlistTracks;
  listeners.forEach((listener) => listener());
  if (dirtyPlaylistId) emitCloudDirty({ kind: "playlist", playlistId: dirtyPlaylistId });
}

function readTrackOrder(): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  hydrateLocalPlaylistStorage();
  const raw = localStorage.getItem(LOCAL_PLAYLIST_TRACK_ORDER_KEY) ?? "{}";
  if (raw === cachedTrackOrderRaw) return cachedTrackOrder;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    cachedTrackOrderRaw = raw;
    cachedTrackOrder = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .map(([playlistId, order]) => [
          playlistId,
          Array.isArray(order)
            ? order.filter((item): item is string => typeof item === "string" && item.length > 0)
            : [],
        ])
        .filter(([, order]) => order.length > 0),
    );
    return cachedTrackOrder;
  } catch {
    cachedTrackOrderRaw = raw;
    cachedTrackOrder = {};
    return {};
  }
}

function writeTrackOrder(order: Record<string, string[]>): void {
  if (typeof window === "undefined") return;
  const raw = JSON.stringify(order);
  writeLocalStorageJson(LOCAL_PLAYLIST_TRACK_ORDER_KEY, order);
  void setAppSetting(LOCAL_PLAYLIST_TRACK_ORDER_KEY, order);
  cachedTrackOrderRaw = raw;
  cachedTrackOrder = order;
  listeners.forEach((listener) => listener());
}

export function subscribeToLocalPlaylists(listener: () => void): () => void {
  hydrateLocalPlaylistStorage();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function normalizePlaylistList(value: unknown): LocalPlaylist[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .map(normalizePlaylist)
    .filter((playlist): playlist is LocalPlaylist => Boolean(playlist));
}

function normalizeTrackMap(value: unknown): Record<string, Track[]> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([playlistId, tracks]): [string, Track[]] => [
        playlistId,
        Array.isArray(tracks)
          ? tracks.map(normalizeStoredTrack).filter((track): track is Track => Boolean(track))
          : [],
      ])
      .filter(([, tracks]) => tracks.length > 0),
  );
}

function normalizeTrackOrderMap(value: unknown): Record<string, string[]> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([playlistId, order]): [string, string[]] => [
        playlistId,
        Array.isArray(order)
          ? order.filter((item): item is string => typeof item === "string" && item.length > 0)
          : [],
      ])
      .filter(([playlistId, order]) => playlistId.startsWith(LOCAL_PLAYLIST_PREFIX) && order.length > 0),
  );
}

function writeLocalStorageJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Durable app settings remain the source of truth after hydration.
  }
}

function refreshLocalPlaylistCaches(): void {
  cachedRaw = null;
  cachedPlaylistItemsRaw = null;
  cachedPlaylistTracksRaw = null;
  cachedTrackOrderRaw = null;
  readLocalPlaylists();
  readLocalPlaylistTracks();
  readTrackOrder();
}

async function hydrateSetting<T>(
  key: string,
  normalize: (value: unknown) => T | null,
  fallback: () => T,
): Promise<boolean> {
  const stored = normalize(await getAppSetting<unknown>(key));
  if (stored) {
    writeLocalStorageJson(key, stored);
    return true;
  }

  const localValue = fallback();
  if (
    Array.isArray(localValue)
      ? localValue.length > 0
      : Object.keys(localValue as Record<string, unknown>).length > 0
  ) {
    void setAppSetting(key, localValue);
  }
  return false;
}

function hydrateLocalPlaylistStorage(): void {
  if (hydrationStarted || typeof window === "undefined") return;
  hydrationStarted = true;

  void Promise.all([
    hydrateSetting(STORAGE_KEY, normalizePlaylistList, readLocalPlaylists),
    hydrateSetting(LOCAL_PLAYLIST_TRACKS_STORAGE_KEY, normalizeTrackMap, readLocalPlaylistTracks),
    hydrateSetting(LOCAL_PLAYLIST_TRACK_ORDER_KEY, normalizeTrackOrderMap, readTrackOrder),
  ]).then((results) => {
    if (!results.some(Boolean)) return;
    refreshLocalPlaylistCaches();
    listeners.forEach((listener) => listener());
  });
}

export function getLocalPlaylists(): LocalPlaylist[] {
  return readLocalPlaylists();
}

export function getLocalPlaylist(id: string): LocalPlaylist | null {
  return readLocalPlaylists().find((playlist) => playlist.id === id) ?? null;
}

export function createLocalPlaylist(name: string): LocalPlaylist {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error("Playlist name is required.");
  }
  const playlist: LocalPlaylist = {
    id: createId(),
    name: trimmedName,
    paths: [],
  };
  writeLocalPlaylists([playlist, ...readLocalPlaylists()], playlist.id);
  return playlist;
}

export function renameLocalPlaylist(id: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  const playlists = readLocalPlaylists();
  const next = playlists.map((playlist) =>
    playlist.id === id ? { ...playlist, name: trimmed } : playlist,
  );
  writeLocalPlaylists(next, id);
}

export function deleteLocalPlaylist(id: string): void {
  const playlists = readLocalPlaylists().filter((playlist) => playlist.id !== id);
  writeLocalPlaylists(playlists); emitCloudDirty({kind:'playlist-delete', playlistId:id});
  // Clean up stored tracks and order for this playlist
  const tracks = readLocalPlaylistTracks();
  const { [id]: _removedTracks, ...remainingTracks } = tracks;
  writeLocalPlaylistTracks(remainingTracks);
  const order = readTrackOrder();
  const { [id]: _removedOrder, ...remainingOrder } = order;
  writeTrackOrder(remainingOrder);
}

export function addLocalPlaylistPath(id: string, path: string): void {
  const trimmedPath = path.trim();
  if (!trimmedPath) return;
  writeLocalPlaylists(readLocalPlaylists().map((playlist) =>
    playlist.id === id
      ? {
        ...playlist,
        paths: Array.from(new Set([...playlist.paths, trimmedPath])),
        // Adding something back is an undo of removing it, or the song would stay hidden.
        excludedPaths: (playlist.excludedPaths ?? []).filter((item) => item !== trimmedPath),
      }
      : playlist
  ), id);
}

/**
 * Removes one song from a local playlist.
 *
 * Both halves are needed and neither is enough: dropping it from `paths` covers a file that was
 * added individually, and the exclusion covers a file the scan keeps finding inside a folder
 * that is still assigned.
 */
export function removeLocalPlaylistTrack(id: string, filePath: string): void {
  const trimmedPath = filePath.trim();
  if (!trimmedPath) return;
  writeLocalPlaylists(readLocalPlaylists().map((playlist) =>
    playlist.id === id
      ? {
        ...playlist,
        paths: playlist.paths.filter((item) => item !== trimmedPath),
        excludedPaths: Array.from(new Set([...(playlist.excludedPaths ?? []), trimmedPath])),
      }
      : playlist
  ), id);
}

export function removeLocalPlaylistPath(id: string, path: string): void {
  writeLocalPlaylists(readLocalPlaylists().map((playlist) =>
    playlist.id === id
      ? { ...playlist, paths: playlist.paths.filter((item) => item !== path) }
      : playlist
  ), id);
}

export function localPlaylistToPlaylist(playlist: LocalPlaylist): Playlist {
  return {
    id: playlist.id,
    title: playlist.name,
    owner: playlist.paths.length > 0 ? "Local files" : "Playlist",
    kind: "local",
    isEditable: true,
    localPaths: playlist.paths,
    privacy: playlist.privacy ?? "private",
    artworkUrl: playlist.artworkPath
      ? (playlist.artworkPath.startsWith("http")
          ? playlist.artworkPath
          : `${LOCAL_IMAGE_PREFIX}${playlist.artworkPath}`)
      : undefined,
  };
}

/** Sets or clears the cover for a local playlist. `null` restores the placeholder. */
export function setLocalPlaylistArtwork(playlistId: string, artworkPath: string | null): void {
  const playlists = readLocalPlaylists();
  const next = playlists.map((playlist) =>
    playlist.id === playlistId
      ? { ...playlist, artworkPath: artworkPath ?? undefined }
      : playlist);
  writeLocalPlaylists(next, playlistId);
}

/**
 * Why a playlist cannot be published to Tuners Playlists, or null when it can.
 * Local-files playlists (and any playlist containing a local/non-shareable song) stay private.
 */
export function getLocalPlaylistPublishBlockReason(
  playlistOrId: string | Playlist,
  loadedTracks?: Track[],
): string | null {
  const playlistId = typeof playlistOrId === "string" ? playlistOrId : playlistOrId.id;
  const record = getLocalPlaylist(playlistId);
  if (!record) return "Only playlists in your library can be published.";
  if (record.origin === "saved") return "Saved community playlists can't be re-published.";
  if (record.paths.length > 0) return "Playlists containing local files can't be made public.";
  const tracks = loadedTracks ?? readLocalPlaylistTracks()[playlistId] ?? [];
  if (tracks.length === 0) return "Add songs before making this playlist public.";
  if (tracks.some((track) => !isShareableTrack(track))) {
    return "Playlists containing local songs can't be made public.";
  }
  return null;
}

/** Sets privacy (public vs private) for a local playlist. Returns false when publishing is blocked. */
export function setLocalPlaylistPrivacy(playlistId: string, privacy: "public" | "private"): boolean {
  if (privacy === "public" && getLocalPlaylistPublishBlockReason(playlistId)) {
    return false;
  }
  const playlists = readLocalPlaylists();
  const next = playlists.map((playlist) =>
    playlist.id === playlistId
      ? { ...playlist, privacy, updatedAt: Date.now(), publishedAt: privacy === "public" ? (playlist.publishedAt ?? new Date().toISOString()) : undefined }
      : playlist);
  const target = playlists.find((playlist) => playlist.id === playlistId);
  writeLocalPlaylists(next, playlistId);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("opentune:community-playlists:changed", {
        detail: { playlistId, name: target?.name, privacy },
      }),
    );
  }
  return true;
}

/**
 * Keeps the OS watching every folder that feeds a local playlist.
 *
 * Re-registered whenever the set of folders changes: the Rust side replaces its watcher
 * wholesale on each call, so this is idempotent and there is nothing to unregister first.
 */
/** Forces every local-playlist subscriber to re-read, e.g. after the watcher reports a change. */
export function notifyLocalPlaylistsChanged(): void {
  // Dropping the cache is what makes the next read hit disk instead of returning stale items.
  cachedRaw = null;
  cachedPlaylistItemsRaw = null;
  listeners.forEach((listener) => listener());
}

export function syncLocalAudioWatcher(): void {
  const paths = Array.from(new Set(readLocalPlaylists().flatMap((playlist) => playlist.paths)));
  void invoke("local_audio_watch", { paths }).catch(() => {
    // Watching is a convenience; a failure must not stop playlists from working.
  });
}

/**
 * Refresh all local playlists: re-scan folders and update the watcher.
 */
export async function refreshLocalPlaylists(): Promise<void> {
  // Re-scan all folders by clearing caches and re-syncing watcher
  cachedRaw = null;
  cachedPlaylistItemsRaw = null;
  cachedPlaylistTracksRaw = null;
  cachedTrackOrderRaw = null;
  listeners.forEach((listener) => listener());
  syncLocalAudioWatcher();
}

/**
 * Create playlists from a folder, splitting by album metadata.
 * Scans the folder and groups tracks by album, creating one playlist per album.
 */
export async function createPlaylistsFromFolder(folderPath: string): Promise<LocalPlaylist[]> {
  try {
    const files = await invoke<LocalAudioFile[]>("local_audio_scan", { paths: [folderPath] });
    if (!files.length) return [];

    // Group tracks by album
    const albumGroups = new Map<string, LocalAudioFile[]>();
    for (const file of files) {
      const albumKey = file.album?.trim() || "Unknown Album";
      const existing = albumGroups.get(albumKey) || [];
      existing.push(file);
      albumGroups.set(albumKey, existing);
    }

    const createdPlaylists: LocalPlaylist[] = [];
    for (const [albumName, albumFiles] of albumGroups) {
      const playlist = createLocalPlaylist(`${albumName} (from ${folderPath.split(/[\\/]/).pop()})`);
      const paths = albumFiles.map(f => f.path);
      writeLocalPlaylists(readLocalPlaylists().map((pl) =>
        pl.id === playlist.id
          ? { ...playlist, paths: Array.from(new Set([...pl.paths, ...paths])) }
          : pl
      ));
      createdPlaylists.push(playlist);
    }

    // Sync watcher to include new folder
    syncLocalAudioWatcher();
    return createdPlaylists;
  } catch (error) {
    console.error("Failed to create playlists from folder:", error);
    return [];
  }
}

export function getLocalPlaylistItems(): Playlist[] {
  readLocalPlaylists();
  if (cachedPlaylistItemsRaw === cachedRaw) return cachedPlaylistItems;
  cachedPlaylistItemsRaw = cachedRaw;
  cachedPlaylistItems = cachedPlaylists.map(localPlaylistToPlaylist);
  return cachedPlaylistItems;
}

function localTrackId(path: string): string {
  return `local:${btoa(unescape(encodeURIComponent(path)))}`;
}

export function isLocalPlaylist(playlist: Playlist): boolean {
  return playlist.kind === "local" || playlist.id.startsWith(LOCAL_PLAYLIST_PREFIX);
}

function getLocalPlaylistTrackItemId(playlistId: string, track: Track): string {
  return `${LOCAL_PLAYLIST_TRACK_PREFIX}${playlistId}:${track.localPath ?? track.id}`;
}

export function getLocalTracksForPlaylist(playlist: Playlist): Track[] {
  return readLocalPlaylistTracks()[playlist.id] ?? [];
}

export function addLocalTrackToPlaylist(
  track: Track,
  playlist: Playlist,
): "added" | "already-present" {
  const playlistTracks = readLocalPlaylistTracks();
  const tracks = playlistTracks[playlist.id] ?? [];
  if (tracks.some((item) => (track.localPath ? item.localPath === track.localPath : item.id === track.id))) {
    return "already-present";
  }

  const localTrack: Track = {
    ...track,
    playlistItemId: getLocalPlaylistTrackItemId(playlist.id, track),
  };
  writeLocalPlaylistTracks({
    ...playlistTracks,
    [playlist.id]: [...tracks, localTrack],
  }, playlist.id);
  return "added";
}

export function addTracksToLocalPlaylist(
  tracks: Track[],
  playlist: Playlist | LocalPlaylist,
): number {
  const playlistTracks = readLocalPlaylistTracks();
  const existing = playlistTracks[playlist.id] ?? [];
  // Match against both the row id and the track identity, so re-adding a song stays a no-op.
  const existingIdentities = new Set(
    existing.flatMap((item) =>
      [item.playlistItemId, item.localPath ?? item.id].filter((v): v is string => Boolean(v)),
    ),
  );

  // A song can legitimately appear twice in one playlist (Spotify allows it and imports
  // contain them): keep every copy, but give each row a unique item id so remove/reorder
  // still target a single row.
  const batchStamp = Date.now().toString(36);
  const newTracks = tracks
    .filter((track) =>
      !existingIdentities.has(
        track.playlistItemId ?? (track.localPath ? track.localPath : track.id),
      ),
    )
    .map((track, index) => ({
      ...track,
      playlistItemId: `${getLocalPlaylistTrackItemId(playlist.id, track)}#${batchStamp}${index}`,
    }));

  if (newTracks.length === 0) return 0;

  writeLocalPlaylistTracks({
    ...playlistTracks,
    [playlist.id]: [...existing, ...newTracks],
  }, playlist.id);
  return newTracks.length;
}

export function removeLocalTrackFromPlaylist(track: Track, playlist: Playlist): void {
  const playlistTracks = readLocalPlaylistTracks();
  const tracks = playlistTracks[playlist.id] ?? [];
  const nextTracks = tracks.filter((item) => {
    if (track.playlistItemId) return item.playlistItemId !== track.playlistItemId;
    if (track.localPath) return item.localPath !== track.localPath;
    return item.id !== track.id;
  });

  if (nextTracks.length === tracks.length) return;
  const nextPlaylistTracks = { ...playlistTracks };
  if (nextTracks.length > 0) {
    nextPlaylistTracks[playlist.id] = nextTracks;
  } else {
    delete nextPlaylistTracks[playlist.id];
  }
  writeLocalPlaylistTracks(nextPlaylistTracks, playlist.id);
}

export function reorderLocalPlaylistTracks(
  playlistId: string,
  fromIndex: number,
  toIndex: number,
): void {
  const order = readTrackOrder();
  const playlistOrder = order[playlistId];
  if (!playlistOrder || fromIndex < 0 || fromIndex >= playlistOrder.length) return;

  const nextOrder = [...playlistOrder];
  const [moved] = nextOrder.splice(fromIndex, 1);
  const insertIndex = Math.max(
    0,
    Math.min(fromIndex < toIndex ? toIndex - 1 : toIndex, nextOrder.length),
  );
  nextOrder.splice(insertIndex, 0, moved);
  writeTrackOrder({
    ...order,
    [playlistId]: nextOrder,
  });
  emitCloudDirty({ kind: "playlist", playlistId });
}

export async function getLocalPlaylistTrackPage(playlist: Playlist): Promise<TrackPage> {
  const customTracksArtwork = typeof window !== "undefined"
    ? localStorage.getItem(`opentune:playlist-tracks-artwork:${playlist.id}`) || undefined
    : undefined;

  const explicitStoredTracks = readLocalPlaylistTracks()[playlist.id] ?? [];
  const stored = getLocalPlaylist(playlist.id);
  const paths = playlist.localPaths ?? stored?.paths ?? [];
  let scannedTracks: Track[] = [];
  if (paths.length > 0) {
    const files = await invoke<LocalAudioFile[]>("local_audio_scan", { paths });
    const excluded = new Set(stored?.excludedPaths ?? []);
    scannedTracks = files
      .filter((file) => !excluded.has(file.path))
      .map((file): Track => ({
        id: localTrackId(file.path),
        source: "local",
        title: file.title,
        artist: file.artist ?? "Unknown artist",
        album: file.album,
        durationSec: file.durationSec,
        artworkUrl: customTracksArtwork || (file.hasArtwork ? `${LOCAL_ARTWORK_PREFIX}${file.path}` : undefined),
        playlistItemId: file.path,
        localPath: file.path,
      }));
  }

  const combinedTracks: Track[] = [];
  const seen = new Set<string>();
  for (const t of scannedTracks) {
    const k = t.localPath ?? t.id;
    if (!seen.has(k)) {
      seen.add(k);
      combinedTracks.push(t);
    }
  }
  for (const t of explicitStoredTracks) {
    const k = t.localPath ?? t.id;
    if (!seen.has(k)) {
      seen.add(k);
      combinedTracks.push(customTracksArtwork ? { ...t, artworkUrl: customTracksArtwork } : t);
    }
  }

  if (combinedTracks.length === 0) return { tracks: [], hasMore: false };

  // Apply saved track order if it exists
  const order = readTrackOrder();
  const savedOrder = order[playlist.id];
  if (savedOrder && savedOrder.length > 0) {
    const trackByPath = new Map(combinedTracks.map((track) => [track.localPath ?? track.id, track]));
    const orderedTracks: Track[] = [];
    const remainingPaths = new Set(combinedTracks.map((track) => track.localPath ?? track.id));

    for (const path of savedOrder) {
      const track = trackByPath.get(path);
      if (track) {
        orderedTracks.push(track);
        remainingPaths.delete(path);
      }
    }

    for (const track of combinedTracks) {
      const key = track.localPath ?? track.id;
      if (remainingPaths.has(key)) {
        orderedTracks.push(track);
      }
    }

    return { tracks: orderedTracks, hasMore: false };
  }

  // Save the initial scan order so reordering works from a known baseline
  writeTrackOrder({
    ...order,
    [playlist.id]: combinedTracks.map((track) => track.localPath ?? track.id),
  });

  return { tracks: combinedTracks, hasMore: false };
}

export function isShareableTrack(track: Track | null | undefined): boolean {
  if (!track?.id) return false;
  if (track.source === "local") return false;
  if (track.id.startsWith("local:") || track.id.startsWith("local-")) return false;
  if (track.localPath && !/^https?:/i.test(track.localPath)) return false;
  return true;
}

export function isLocalFilesOnlyPlaylist(
  playlist: Playlist | null | undefined,
  loadedTracks?: Track[],
): boolean {
  if (!playlist) return true;
  const tracks = loadedTracks && loadedTracks.length > 0
    ? loadedTracks
    : (playlist.id.startsWith(LOCAL_PLAYLIST_PREFIX) ? (readLocalPlaylistTracks()[playlist.id] ?? []) : []);
  if (tracks.length > 0) {
    return !tracks.some((track) => isShareableTrack(track));
  }
  if (playlist.id.startsWith(LOCAL_PLAYLIST_PREFIX)) {
    const record = readLocalPlaylists().find((entry) => entry.id === playlist.id);
    if (record && record.paths.length > 0) return true;
  }
  return Boolean(playlist.localPaths && playlist.localPaths.length > 0);
}

/**
 * Repairs a stored local-playlist row whose playable identity was wrong (e.g. an old
 * Spotify import matched to the wrong YouTube video while keeping the right title/artist).
 */
export function repairLocalPlaylistTrackIdentity(params: {
  wrongId: string;
  wrongTitle?: string;
  wrongArtist?: string;
  repaired: Track;
}): number {
  const { wrongId, wrongTitle, repaired } = params;
  const normalize = (value: string | undefined) =>
    (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const targetTitle = normalize(wrongTitle);
  const trackMap = readLocalPlaylistTracks();
  let repairedCount = 0;
  const dirtyIds = new Set<string>();
  const nextMap: Record<string, Track[]> = { ...trackMap };

  for (const [playlistId, tracks] of Object.entries(trackMap)) {
    let playlistChanged = false;
    const nextTracks = tracks.map((track) => {
      if (track.id !== wrongId) return track;
      if (targetTitle && normalize(track.title) !== targetTitle) return track;
      if (!isShareableTrack(repaired)) return track;
      playlistChanged = true;
      repairedCount += 1;
      return {
        ...track,
        id: repaired.id,
        source: repaired.source,
        originalId: undefined,
        durationSec: repaired.durationSec ?? track.durationSec,
        artworkUrl: track.artworkUrl || repaired.artworkUrl,
      };
    });
    if (playlistChanged) {
      nextMap[playlistId] = nextTracks;
      dirtyIds.add(playlistId);
    }
  }

  if (repairedCount > 0) {
    writeLocalPlaylistTracks(nextMap);
    dirtyIds.forEach((playlistId) => emitCloudDirty({ kind: "playlist", playlistId }));
  }
  return repairedCount;
}
