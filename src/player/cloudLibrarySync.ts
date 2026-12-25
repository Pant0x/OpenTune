import { supabase } from "../lib/supabaseClient";
import type { Album, Artist, Playlist, Track } from "../datasource/types";
import {
  getLocalLibraryData,
  setLocalAlbumSaved,
  setLocalArtistSubscribed,
  setLocalTrackLiked,
} from "./localLibraryStore";
import {
  getLocalPlaylistPublishBlockReason,
  getLocalPlaylists,
  isShareableTrack,
  readLocalPlaylistTracks,
  writeLocalPlaylists,
  writeLocalPlaylistTracks,
  type LocalPlaylist,
} from "./localPlaylists";
import { getAppSetting, setAppSetting } from "../internal/appSettings";
import { getStoredProfile } from "../lib/authProfile";
import { getPlayHistory, mergeRemotePlayHistory } from "./playHistory";
import { getManualUserStatus, setUserStatus, type UserPresenceStatus } from "../lib/userStatus";
import { getPinnedPlaylistIds, replacePinnedPlaylistIds } from "../ui/settings/pinnedPlaylists";

export type CloudSyncState = {
  status: "idle" | "syncing" | "error" | "disabled" | "offline";
  lastSyncedAt: number | null;
  lastError: string | null;
  pendingChanges: number;
  signedIn: boolean;
};

const SYNC_META_KEY = "opentune:cloud-sync-meta:v1";
const DEVICE_ID_KEY = "opentune:device-id:v1";
const LIBRARY_TYPES = ["liked_track", "saved_album", "followed_artist"] as const;
const TRACK_INSERT_BATCH = 200;
const TRACK_FETCH_CHUNK = 8;

type SyncMeta = {
  lastPulledAt: string | null;
  playlistIdMap: Record<string, string>; // local -> cloud
  deletedPlaylistIds: Record<string, string>; // local id -> deletedAt iso
  dirtyPlaylistIds: Record<string, number>;
  dirtyLibrary: boolean;
};

const DEFAULT_META: SyncMeta = {
  lastPulledAt: null,
  playlistIdMap: {},
  deletedPlaylistIds: {},
  dirtyPlaylistIds: {},
  dirtyLibrary: false,
};

let meta: SyncMeta = { ...DEFAULT_META };
let state: CloudSyncState = {
  status: "idle",
  lastSyncedAt: null,
  lastError: null,
  pendingChanges: 0,
  signedIn: false,
};
let loaded = false;
let syncing: Promise<void> | null = null;
let bootstrappedUserId: string | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function updateState(patch: Partial<CloudSyncState>) {
  state = { ...state, ...patch };
  emit();
}

function getDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const id = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `dev-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return "device";
  }
}

async function loadMeta(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const stored = await getAppSetting<SyncMeta>(SYNC_META_KEY);
    if (stored && typeof stored === "object") {
      meta = {
        ...DEFAULT_META,
        ...stored,
        playlistIdMap: { ...(stored.playlistIdMap ?? {}) },
        deletedPlaylistIds: { ...(stored.deletedPlaylistIds ?? {}) },
        dirtyPlaylistIds: { ...(stored.dirtyPlaylistIds ?? {}) },
      };
    }
  } catch {
    // ignore
  }
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SyncMeta;
      meta = {
        ...meta,
        ...parsed,
        playlistIdMap: { ...meta.playlistIdMap, ...(parsed.playlistIdMap ?? {}) },
        deletedPlaylistIds: { ...meta.deletedPlaylistIds, ...(parsed.deletedPlaylistIds ?? {}) },
        dirtyPlaylistIds: { ...meta.dirtyPlaylistIds, ...(parsed.dirtyPlaylistIds ?? {}) },
      };
    }
  } catch {
    // ignore
  }
  updatePendingCount();
}

async function saveMeta(): Promise<void> {
  try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta)); } catch {}
  try { await setAppSetting(SYNC_META_KEY, meta); } catch {}
}

function updatePendingCount() {
  const pending =
    Object.keys(meta.dirtyPlaylistIds).length +
    (meta.dirtyLibrary ? 1 : 0) +
    Object.keys(meta.deletedPlaylistIds).length;
  if (state.pendingChanges !== pending) updateState({ pendingChanges: pending });
}

function isMissingSchemaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String((error as any)?.message ?? error ?? "");
  return /relation .* does not exist|Could not find the (table|function)|function .* does not exist|schema cache|PGRST20[0-9]/i.test(msg);
}
// Kept as a named alias because older call sites refer to missing tables.
const isMissingTableError = isMissingSchemaError;

async function getSignedInUserId(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

export function getCloudSyncState(): CloudSyncState {
  return state;
}

export function subscribeCloudSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function markPlaylistDirty(localPlaylistId: string): void {
  meta.dirtyPlaylistIds[localPlaylistId] = Date.now();
  updatePendingCount();
  void saveMeta();
  scheduleSync("playlist-dirty");
}

export function markPlaylistDeleted(localPlaylistId: string): void {
  meta.deletedPlaylistIds[localPlaylistId] = new Date().toISOString();
  delete meta.dirtyPlaylistIds[localPlaylistId];
  updatePendingCount();
  void saveMeta();
  scheduleSync("playlist-deleted");
}

export function markLibraryDirty(): void {
  meta.dirtyLibrary = true;
  updatePendingCount();
  void saveMeta();
  scheduleSync("library-dirty");
}

let syncTimer: number | null = null;
export function scheduleSync(_reason: string, delayMs = 2200): void {
  if (typeof window === "undefined") return;
  if (syncTimer) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    void syncCloudLibrary({ silent: true });
  }, delayMs);
}

function isLocalFilesPlaylistRecord(pl: LocalPlaylist, tracks: Track[]): boolean {
  // Folder/file-backed local playlists stay entirely on-device. Playlists with only local
  // tracks are treated the same way even when they were created without folder paths.
  if (pl.paths.length > 0) return true;
  if (tracks.length > 0 && tracks.every((track) => !isShareableTrack(track))) return true;
  return false;
}

function localPlaylistToCloudRow(
  pl: LocalPlaylist,
  ownerId: string,
  syncTracks: Track[],
  publishable: boolean,
) {
  const cloudId = meta.playlistIdMap[pl.id];
  const now = new Date().toISOString();
  const isPublic = publishable && pl.privacy === "public" && syncTracks.length > 0;
  const sourceKind = pl.sourceKind ?? "local";
  const fallbackHttpArt = syncTracks.find((t) => typeof t.artworkUrl === "string" && /^https?:\/\//i.test(t.artworkUrl))?.artworkUrl ?? null;
  return {
    ...(cloudId ? { id: cloudId } : {}),
    owner_id: ownerId,
    client_id: getDeviceId(),
    title: pl.name,
    description: pl.description ?? null,
    artwork_url: pl.artworkPath?.startsWith("http") ? pl.artworkPath : fallbackHttpArt,
    source_kind: sourceKind,
    source_url: pl.sourceUrl ?? null,
    source_provider: pl.sourceProvider ?? null,
    origin: pl.origin ?? (sourceKind === "imported" ? "imported" : "created"),
    privacy: isPublic ? "public" : "private",
    is_deleted: false,
    track_count: syncTracks.length,
    published_at: isPublic ? (pl.publishedAt ?? now) : null,
    updated_at: now,
  };
}

async function pushDirtyPlaylists(userId: string): Promise<boolean> {
  if (!supabase) return false;
  const playlists = getLocalPlaylists();
  const tracksByPlaylist = readLocalPlaylistTracks();
  const dirtyIds = Object.keys(meta.dirtyPlaylistIds);
  const deletedEntries = Object.entries(meta.deletedPlaylistIds);
  if (dirtyIds.length === 0 && deletedEntries.length === 0) return false;

  let metaChanged = false;
  const localUpdates = new Map<string, { updatedAt: number; cloudId?: string }>();

  for (const localId of dirtyIds) {
    const pl = playlists.find((p) => p.id === localId);
    if (!pl) {
      delete meta.dirtyPlaylistIds[localId];
      metaChanged = true;
      continue;
    }
    const allTracks = (tracksByPlaylist[localId] ?? []).filter((t) => t && t.id);
    const existingCloudId = meta.playlistIdMap[localId];

    if (isLocalFilesPlaylistRecord(pl, allTracks)) {
      // Local-files playlists are never uploaded. If this playlist used to sync before it
      // became local, remove the stale cloud copy so other devices do not keep it.
      if (existingCloudId) {
        await supabase
          .from("opentune_playlists")
          .update({ is_deleted: true, privacy: "private", track_count: 0, updated_at: new Date().toISOString() })
          .eq("id", existingCloudId)
          .eq("owner_id", userId);
        await supabase
          .from("opentune_playlist_tracks")
          .delete()
          .eq("playlist_id", existingCloudId)
          .eq("owner_id", userId);
        delete meta.playlistIdMap[localId];
      }
      delete meta.dirtyPlaylistIds[localId];
      metaChanged = true;
      continue;
    }

    const syncTracks = allTracks.filter((track) => isShareableTrack(track));
    const publishable = pl.origin !== "saved" && !getLocalPlaylistPublishBlockReason(pl.id, allTracks);
    const row = localPlaylistToCloudRow(pl, userId, syncTracks, publishable);

    let cloudId = existingCloudId;
    let serverUpdatedAt: string | null = null;
    if (cloudId) {
      const { data, error } = await supabase
        .from("opentune_playlists")
        .update(row)
        .eq("id", cloudId)
        .eq("owner_id", userId)
        .select("updated_at")
        .single();
      if (error) throw error;
      serverUpdatedAt = (data as any)?.updated_at ?? null;
    } else {
      const { data, error } = await supabase
        .from("opentune_playlists")
        .insert(row)
        .select("id,updated_at")
        .single();
      if (error) throw error;
      cloudId = String((data as any).id);
      meta.playlistIdMap[localId] = cloudId;
      serverUpdatedAt = (data as any)?.updated_at ?? null;
    }

    // Replace tracks only for dirty playlists; batched to keep requests small on free tier.
    await supabase
      .from("opentune_playlist_tracks")
      .delete()
      .eq("playlist_id", cloudId)
      .eq("owner_id", userId);
    if (syncTracks.length > 0) {
      const nowIso = new Date().toISOString();
      for (let offset = 0; offset < syncTracks.length; offset += TRACK_INSERT_BATCH) {
        const batch = syncTracks.slice(offset, offset + TRACK_INSERT_BATCH).map((t, idx) => ({
          playlist_id: cloudId,
          owner_id: userId,
          client_id: getDeviceId(),
          position: offset + idx,
          track: t,
          is_deleted: false,
          updated_at: nowIso,
        }));
        const { error: trackErr } = await supabase.from("opentune_playlist_tracks").insert(batch);
        if (trackErr) throw trackErr;
      }
    }

    localUpdates.set(localId, {
      updatedAt: Date.parse(serverUpdatedAt ?? "") || Date.now(),
      cloudId,
    });
    delete meta.dirtyPlaylistIds[localId];
    metaChanged = true;
  }

  for (const [localId] of deletedEntries) {
    const cloudId = meta.playlistIdMap[localId];
    if (cloudId) {
      await supabase
        .from("opentune_playlists")
        .update({ is_deleted: true, updated_at: new Date().toISOString(), privacy: "private", published_at: null, track_count: 0 })
        .eq("id", cloudId)
        .eq("owner_id", userId);
      await supabase
        .from("opentune_playlist_tracks")
        .delete()
        .eq("playlist_id", cloudId)
        .eq("owner_id", userId);
    }
    delete meta.deletedPlaylistIds[localId];
    delete meta.playlistIdMap[localId];
    metaChanged = true;
  }

  if (localUpdates.size > 0) {
    const current = getLocalPlaylists();
    let touched = false;
    const next = current.map((pl) => {
      const update = localUpdates.get(pl.id);
      if (!update) return pl;
      touched = true;
      return { ...pl, cloudId: update.cloudId ?? pl.cloudId, updatedAt: Math.max(pl.updatedAt ?? 0, update.updatedAt) };
    });
    if (touched) writeLocalPlaylists(next);
  }

  if (metaChanged) {
    await saveMeta();
    updatePendingCount();
  }
  return metaChanged;
}

function toTrackPayload(track: Track) {
  return {
    id: track.id,
    source: track.source,
    title: track.title,
    artist: track.artist,
    artists: track.artists,
    album: track.album,
    durationSec: track.durationSec,
    artworkUrl: track.artworkUrl,
    playlistItemId: track.playlistItemId,
  };
}

async function pushLibrary(userId: string): Promise<void> {
  if (!supabase || !meta.dirtyLibrary) return;
  const lib = getLocalLibraryData();
  const now = new Date().toISOString();
  const rows: any[] = [];
  const liveKeys = new Set<string>();
  for (const t of lib.likedSongs) {
    const item_key = `track:${t.id}`;
    liveKeys.add(`liked_track::${item_key}`);
    rows.push({ owner_id: userId, kind: "liked_track", item_key, payload: toTrackPayload(t), is_deleted: false, client_id: getDeviceId(), updated_at: now });
  }
  for (const a of lib.albums) {
    const item_key = `album:${a.id}`;
    liveKeys.add(`saved_album::${item_key}`);
    rows.push({ owner_id: userId, kind: "saved_album", item_key, payload: a, is_deleted: false, client_id: getDeviceId(), updated_at: now });
  }
  for (const a of lib.artists) {
    const key = (a.id || a.name || "").toLowerCase();
    if (!key) continue;
    const item_key = `artist:${key}`;
    liveKeys.add(`followed_artist::${item_key}`);
    rows.push({ owner_id: userId, kind: "followed_artist", item_key, payload: a, is_deleted: false, client_id: getDeviceId(), updated_at: now });
  }
  // Merge remote play_history & profile_state BEFORE upserting so a newer device/tab
  // with fewer plays never wipes another device's listening history or profile layout.
  let remoteProfileState: Record<string, any> | null = null;
  try {
    const { data: existingMetaRows } = await supabase
      .from("opentune_library_entries")
      .select("kind,payload")
      .eq("owner_id", userId)
      .in("kind", ["play_history", "profile_state"]);
    for (const row of (existingMetaRows ?? []) as any[]) {
      if (row.kind === "play_history" && Array.isArray(row.payload?.entries)) {
        mergeRemotePlayHistory(row.payload.entries);
      } else if (row.kind === "profile_state" && row.payload && typeof row.payload === "object") {
        remoteProfileState = row.payload as Record<string, any>;
      }
    }
  } catch {
    // Non-fatal: continue pushing local snapshot if pre-merge fetch fails.
  }

  // Compact snapshot of recent listening history (1 row per user) so Home recommendations
  // and Jump back in stay identical across Desktop, Web, and Android without extra tables.
  const recentHistory = getPlayHistory()
    .slice(0, 200)
    .map((entry) => ({
      playedAt: entry.playedAt,
      track: toTrackPayload(entry.track),
    }));
  if (recentHistory.length > 0) {
    rows.push({
      owner_id: userId,
      kind: "play_history",
      item_key: "recent_v1",
      payload: { entries: recentHistory },
      is_deleted: false,
      client_id: getDeviceId(),
      updated_at: now,
    });
  }
  const localPins = getPinnedPlaylistIds();
  const localLayout = (() => {
    try {
      const raw = localStorage.getItem("opentune:profile-layout:v1");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();
  const remotePins = Array.isArray(remoteProfileState?.pinnedPlaylists)
    ? (remoteProfileState.pinnedPlaylists as string[])
    : [];
  const mergedPins = localPins.length > 0 ? localPins : remotePins;
  const mergedLayout = localLayout ?? remoteProfileState?.profileLayout ?? null;
  rows.push({
    owner_id: userId,
    kind: "profile_state",
    item_key: "prefs_v1",
    payload: {
      userStatus: getManualUserStatus(),
      pinnedPlaylists: mergedPins,
      profileLayout: mergedLayout,
    },
    is_deleted: false,
    client_id: getDeviceId(),
    updated_at: now,
  });
  if (rows.length > 0) {
    const { error } = await supabase.from("opentune_library_entries").upsert(rows, { onConflict: "owner_id,kind,item_key" });
    if (error) throw error;
  }

  // Tombstone remote entries that were removed locally.
  const { data: remoteRows, error: remoteErr } = await supabase
    .from("opentune_library_entries")
    .select("kind,item_key,is_deleted")
    .eq("owner_id", userId)
    .in("kind", [...LIBRARY_TYPES])
    .limit(5000);
  if (remoteErr) throw remoteErr;
  const deletions = ((remoteRows ?? []) as any[])
    .filter((r) => !r.is_deleted && !liveKeys.has(`${r.kind}::${r.item_key}`))
    .map((r) => ({
      owner_id: userId,
      kind: r.kind,
      item_key: r.item_key,
      payload: {},
      is_deleted: true,
      client_id: getDeviceId(),
      updated_at: now,
    }));
  if (deletions.length > 0) {
    const { error: delErr } = await supabase.from("opentune_library_entries").upsert(deletions, { onConflict: "owner_id,kind,item_key" });
    if (delErr) throw delErr;
  }

  meta.dirtyLibrary = false;
  await saveMeta();
  updatePendingCount();
}

export async function markLibraryItemRemoved(
  kind: "liked_track" | "saved_album" | "followed_artist" | "saved_playlist",
  itemKey: string,
): Promise<void> {
  await loadMeta();
  const userId = await getSignedInUserId();
  if (!supabase || !userId) return;
  try {
    await supabase.from("opentune_library_entries").upsert({
      owner_id: userId,
      kind,
      item_key: itemKey,
      payload: {},
      is_deleted: true,
      client_id: getDeviceId(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "owner_id,kind,item_key" });
  } catch (error) {
    if (!isMissingTableError(error)) console.warn("cloud remove failed", error);
  }
}

async function fetchTracksForPlaylistIds(
  userId: string,
  cloudIds: string[],
): Promise<Map<string, Track[]>> {
  const result = new Map<string, Track[]>();
  if (!supabase || cloudIds.length === 0) return result;
  for (let offset = 0; offset < cloudIds.length; offset += TRACK_FETCH_CHUNK) {
    const chunk = cloudIds.slice(offset, offset + TRACK_FETCH_CHUNK);
    const { data, error } = await supabase
      .from("opentune_playlist_tracks")
      .select("playlist_id,track,position,is_deleted")
      .eq("owner_id", userId)
      .in("playlist_id", chunk)
      .order("position", { ascending: true })
      .limit(1000);
    if (error) throw error;
    for (const row of (data ?? []) as any[]) {
      if (row.is_deleted || !row.track || typeof row.track !== "object") continue;
      const id = String(row.playlist_id);
      const list = result.get(id) ?? [];
      list.push(row.track as Track);
      result.set(id, list);
    }
  }
  return result;
}

async function pullRemote(userId: string, options?: { force?: boolean }): Promise<void> {
  if (!supabase) return;
  const { data: playlists, error } = await supabase
    .from("opentune_playlists")
    .select("id,title,description,artwork_url,source_kind,source_url,source_provider,origin,privacy,track_count,updated_at,is_deleted")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw error;

  const list = (playlists ?? []) as any[];
  const local = getLocalPlaylists();
  const localTracks = readLocalPlaylistTracks();
  let changedPlaylists = false;
  let changedTracks = false;
  const merged = [...local];
  const nextTracks: Record<string, Track[]> = { ...localTracks };
  const cloudToLocal = new Map<string, string>();
  for (const [localId, cloudId] of Object.entries(meta.playlistIdMap)) {
    cloudToLocal.set(cloudId, localId);
  }

  const trackIdsToFetch = new Set<string>();

  for (const row of list) {
    const cloudId = String(row.id);
    let localId = cloudToLocal.get(cloudId);
    if (row.is_deleted) {
      if (localId) {
        const idx = merged.findIndex((p) => p.id === localId);
        if (idx >= 0) {
          merged.splice(idx, 1);
          delete nextTracks[localId];
          changedPlaylists = true;
          changedTracks = true;
        }
        delete meta.playlistIdMap[localId];
      }
      continue;
    }
    if (localId) {
      const idx = merged.findIndex((p) => p.id === localId);
      if (idx < 0) {
        // Mapping points to a playlist that no longer exists locally; drop the stale mapping.
        delete meta.playlistIdMap[localId];
        cloudToLocal.delete(cloudId);
        localId = undefined;
      } else if (!meta.dirtyPlaylistIds[localId]) {
        const lp = merged[idx];
        const remoteUpdated = Date.parse(row.updated_at ?? row.created_at ?? 0) || 0;
        const nextDescription = row.description ?? undefined;
        const nextArtwork = row.artwork_url ?? lp.artworkPath;
        const nextPrivacy: "public" | "private" = row.privacy === "public" ? "public" : "private";
        const nextSourceKind = row.source_kind ?? lp.sourceKind;
        const nextSourceUrl = row.source_url ?? undefined;
        const nextSourceProvider = row.source_provider ?? undefined;
        const nextOrigin = row.origin ?? lp.origin;
        const nextUpdatedAt = remoteUpdated || lp.updatedAt;
        const changed =
          lp.name !== (row.title ?? lp.name) ||
          lp.description !== nextDescription ||
          lp.artworkPath !== nextArtwork ||
          (lp.privacy ?? "private") !== nextPrivacy ||
          lp.sourceKind !== nextSourceKind ||
          lp.sourceUrl !== nextSourceUrl ||
          lp.sourceProvider !== nextSourceProvider ||
          lp.origin !== nextOrigin ||
          lp.cloudId !== cloudId ||
          lp.updatedAt !== nextUpdatedAt;
        if (changed) {
          merged[idx] = {
            ...lp,
            name: row.title ?? lp.name,
            description: nextDescription,
            artworkPath: nextArtwork,
            privacy: nextPrivacy,
            sourceKind: nextSourceKind,
            sourceUrl: nextSourceUrl,
            sourceProvider: nextSourceProvider,
            origin: nextOrigin,
            cloudId,
            updatedAt: nextUpdatedAt,
          };
          changedPlaylists = true;
        }
        const localUpdated = lp.updatedAt ?? 0;
        const localHasTracks = Object.prototype.hasOwnProperty.call(localTracks, localId);
        if (
          options?.force ||
          remoteUpdated > localUpdated ||
          (!localHasTracks && Number(row.track_count ?? 0) > 0)
        ) {
          trackIdsToFetch.add(cloudId);
        }
      }
    } else {
      // New remote playlist -> create local shell.
      const newLocalId = `local-playlist:cloud-${cloudId}`;
      meta.playlistIdMap[newLocalId] = cloudId;
      cloudToLocal.set(cloudId, newLocalId);
      merged.unshift({
        id: newLocalId,
        name: row.title ?? "Imported playlist",
        paths: [],
        artworkPath: row.artwork_url ?? undefined,
        description: row.description ?? undefined,
        privacy: row.privacy === "public" ? "public" : "private",
        sourceKind: row.source_kind ?? "imported",
        sourceUrl: row.source_url ?? undefined,
        sourceProvider: row.source_provider ?? undefined,
        origin: row.origin ?? "imported",
        cloudId,
        updatedAt: Date.parse(row.updated_at ?? row.created_at ?? 0) || Date.now(),
      } as LocalPlaylist);
      trackIdsToFetch.add(cloudId);
      changedPlaylists = true;
    }
  }

  if (trackIdsToFetch.size > 0) {
    const fetched = await fetchTracksForPlaylistIds(userId, Array.from(trackIdsToFetch));
    for (const cloudId of trackIdsToFetch) {
      const localId = cloudToLocal.get(cloudId);
      if (!localId) continue;
      const tracks = fetched.get(cloudId) ?? [];
      const prev = nextTracks[localId];
      if (tracks.length === 0) {
        if (prev && prev.length > 0) {
          delete nextTracks[localId];
          changedTracks = true;
        } else if (!prev) {
          delete nextTracks[localId];
        }
      } else if (!prev || JSON.stringify(prev) !== JSON.stringify(tracks)) {
        nextTracks[localId] = tracks;
        changedTracks = true;
      }
    }
  }

  if (changedPlaylists) writeLocalPlaylists(merged);
  if (changedTracks) writeLocalPlaylistTracks(nextTracks);

  // Pull library entries. Incremental pulls only ask for recently changed rows,
  // unless forced or the local device is still missing history/liked songs.
  const localLibSnapshot = getLocalLibraryData();
  const shouldForceFullPull =
    Boolean(options?.force) ||
    !meta.lastPulledAt ||
    (getPlayHistory().length < 10 || localLibSnapshot.likedSongs.length === 0);
  const since = !shouldForceFullPull && meta.lastPulledAt
    ? new Date(Date.parse(meta.lastPulledAt) - 5 * 60_000).toISOString()
    : null;
  let libQuery = supabase
    .from("opentune_library_entries")
    .select("kind,item_key,payload,is_deleted,updated_at")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .limit(2000);
  if (since) libQuery = libQuery.gt("updated_at", since);
  const { data: libRows, error: libErr } = await libQuery;
  if (libErr) throw libErr;
  let pulledLibraryChanged = false;
  for (const row of (libRows ?? []) as any[]) {
    const payload = row.payload;
    if (row.is_deleted) {
      if (row.kind === "liked_track") {
        const id = String(payload?.id ?? row.item_key ?? "").replace(/^track:/, "");
        if (id) {
          setLocalTrackLiked({ id, title: "", artist: "", source: "youtube" } as Track, false);
          pulledLibraryChanged = true;
        }
      } else if (row.kind === "saved_album") {
        const id = String(payload?.id ?? row.item_key ?? "").replace(/^album:/, "");
        if (id) {
          setLocalAlbumSaved({ id, title: "", artist: "" } as Album, false);
          pulledLibraryChanged = true;
        }
      } else if (row.kind === "followed_artist") {
        const name = String(payload?.name ?? row.item_key ?? "").replace(/^artist:/, "");
        const id = String(payload?.id ?? "");
        if (name || id) {
          setLocalArtistSubscribed({ id, name: name || id } as Artist, false);
          pulledLibraryChanged = true;
        }
      }
      continue;
    }
    if (!payload || typeof payload !== "object") continue;
    if (row.kind === "liked_track" && payload.id) {
      setLocalTrackLiked(payload as Track, true);
      pulledLibraryChanged = true;
    } else if (row.kind === "saved_album" && payload.id) {
      setLocalAlbumSaved(payload as Album, true);
      pulledLibraryChanged = true;
    } else if (row.kind === "followed_artist" && (payload.id || payload.name)) {
      setLocalArtistSubscribed(payload as Artist, true);
      pulledLibraryChanged = true;
    } else if (row.kind === "play_history" && Array.isArray(payload.entries)) {
      if (mergeRemotePlayHistory(payload.entries)) {
        pulledLibraryChanged = true;
      }
    } else if (row.kind === "profile_state") {
      if (typeof payload.userStatus === "string") {
        setUserStatus(payload.userStatus as UserPresenceStatus, { skipCloudDirty: true });
      }
      if (Array.isArray(payload.pinnedPlaylists)) {
        replacePinnedPlaylistIds(payload.pinnedPlaylists as string[], { skipCloudDirty: true });
      }
      if (payload.profileLayout && typeof payload.profileLayout === "object") {
        try {
          localStorage.setItem("opentune:profile-layout:v1", JSON.stringify(payload.profileLayout));
          window.dispatchEvent(new Event("opentune:profile-layout:change"));
        } catch {}
      }
      pulledLibraryChanged = true;
    }
  }
  if (pulledLibraryChanged && typeof window !== "undefined") {
    window.dispatchEvent(new Event("opentune:local-library-synced"));
  }

  meta.lastPulledAt = new Date().toISOString();
  await saveMeta();
}

let lastSyncStartedAt = 0;

export async function syncCloudLibrary(options?: { silent?: boolean; force?: boolean }): Promise<void> {
  await loadMeta();
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const userId = await getSignedInUserId();
    updateState({ signedIn: Boolean(userId), status: supabase ? "offline" : "disabled" });
    return;
  }
  if (typeof document !== "undefined" && document.visibilityState === "hidden" && !options?.force) {
    return;
  }
  const userId = await getSignedInUserId();
  updateState({ signedIn: Boolean(userId) });
  if (!supabase || !userId) {
    updateState({ status: supabase ? "idle" : "disabled" });
    return;
  }
  if (syncing) return syncing;
  lastSyncStartedAt = Date.now();
  syncing = (async () => {
    updateState({ status: "syncing", lastError: null });
    try {
      // First sign-in/bootstrap: upload local playlists once.
      if (bootstrappedUserId !== userId) {
        bootstrappedUserId = userId;
        for (const pl of getLocalPlaylists()) {
          if (!meta.playlistIdMap[pl.id]) meta.dirtyPlaylistIds[pl.id] = Date.now();
        }
        meta.dirtyLibrary = true;
        updatePendingCount();
      }
      await pushDirtyPlaylists(userId);
      await pushLibrary(userId);
      await pullRemote(userId, { force: options?.force });
      updateState({ status: "idle", lastSyncedAt: Date.now(), lastError: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingTableError(error)) {
        updateState({
          status: "error",
          lastError: "Cloud sync not set up yet. Run the Supabase migrations in supabase/migrations/.",
        });
      } else {
        updateState({ status: navigator.onLine === false ? "offline" : "error", lastError: message });
      }
      if (!options?.silent) throw error;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// =============================================================================
// Tuners Playlists (public community playlists + owner profile)
// =============================================================================

export async function fetchCommunityPlaylists(
  limit = 24,
): Promise<Array<Playlist & { playCount?: number; saveCount?: number; sourceUrl?: string }>> {
  if (!supabase) return [];
  const capped = Math.max(1, Math.min(limit, 60));
  try {
    const { data, error } = await supabase.rpc("opentune_list_public_playlists", { p_limit: capped });
    if (error) throw error;
    const rows = Array.isArray(data) ? (data as any[]) : [];
    const visibleRows = rows.filter((r) => Number(r.track_count ?? 0) > 0);
    const artByPlaylist = new Map<string, string>();
    const missingArtIds = visibleRows
      .filter((r) => !r.artwork_url)
      .map((r) => String(r.id ?? ""))
      .filter(Boolean);
    if (missingArtIds.length > 0) {
      try {
        const { data: artRows } = await supabase
          .from("opentune_playlist_tracks")
          .select("playlist_id,position,track")
          .in("playlist_id", missingArtIds)
          .eq("is_deleted", false)
          .order("position", { ascending: true })
          .limit(200);
        for (const row of (artRows ?? []) as any[]) {
          const playlistId = String(row.playlist_id ?? "");
          const artwork = row.track?.artworkUrl;
          if (playlistId && typeof artwork === "string" && artwork && !artByPlaylist.has(playlistId)) {
            artByPlaylist.set(playlistId, artwork);
          }
        }
      } catch {
        // Cover backfill is best-effort.
      }
    }
    const localPlaylists = getLocalPlaylists();
    return visibleRows.map((r) => {
      const username = String(r.username ?? "OpenTune User");
      const localId = Object.entries(meta.playlistIdMap)
        .find(([, cloudId]) => cloudId === String(r.id))?.[0];
      const localArtwork = localId
        ? localPlaylists.find((pl) => pl.id === localId)?.artworkPath
        : undefined;
      const artworkUrl = r.artwork_url
        ?? (localArtwork && /^(https?:|data:)/i.test(localArtwork) ? localArtwork : undefined)
        ?? artByPlaylist.get(String(r.id));
      return {
        id: `community-playlist:${r.id}`,
        title: String(r.title ?? "Playlist"),
        owner: username,
        ownerUsername: username,
        ownerAvatarUrl: r.avatar_url ?? undefined,
        artworkUrl,
        description: r.description ?? undefined,
        kind: "community" as any,
        isEditable: false,
        privacy: "public" as const,
        sourceUrl: r.source_url ?? undefined,
        playCount: Number(r.play_count ?? 0),
        saveCount: Number(r.save_count ?? 0),
      };
    });
  } catch (error) {
    if (!isMissingSchemaError(error)) console.warn("fetchCommunityPlaylists rpc failed, using fallback", error);
    try {
      const { data, error: fallbackError } = await supabase
        .from("opentune_playlists")
        .select("id,owner_id,title,description,artwork_url,source_url,track_count,play_count,save_count,updated_at")
        .eq("privacy", "public")
        .eq("is_deleted", false)
        .gt("track_count", 0)
        .neq("origin", "saved")
        .order("updated_at", { ascending: false })
        .limit(capped);
      if (fallbackError) throw fallbackError;
      const rows = (data ?? []) as any[];
      const selfId = await getSignedInUserId();
      const selfProfile = getStoredProfile();
      const localPlaylists = getLocalPlaylists();
      const ownerIds = Array.from(
        new Set(rows.map((r) => String(r.owner_id ?? "")).filter(Boolean)),
      );
      const owners = new Map<string, { username?: string; avatarUrl?: string }>();
      if (ownerIds.length > 0) {
        // Without the community migration's RPC the owner profile is not embedded in the
        // playlist row, so it is read from the public profile table instead.
        try {
          const { data: profileRows } = await supabase
            .from("profiles")
            .select("user_id,display_name,avatar_url")
            .in("user_id", ownerIds);
          for (const p of (profileRows ?? []) as any[]) {
            const id = String(p.user_id ?? "");
            if (!id) continue;
            owners.set(id, {
              username: typeof p.display_name === "string" ? p.display_name.trim() || undefined : undefined,
              avatarUrl: typeof p.avatar_url === "string" ? p.avatar_url.trim() || undefined : undefined,
            });
          }
        } catch {
          // Profile lookup is best-effort; the playlist still renders without it.
        }
      }
      const artByPlaylist = new Map<string, string>();
      const missingArtIds = rows
        .filter((r) => !r.artwork_url)
        .map((r) => String(r.id ?? ""))
        .filter(Boolean);
      if (missingArtIds.length > 0) {
        try {
          const { data: artRows } = await supabase
            .from("opentune_playlist_tracks")
            .select("playlist_id,position,track")
            .in("playlist_id", missingArtIds)
            .eq("is_deleted", false)
            .order("position", { ascending: true })
            .limit(200);
          for (const row of (artRows ?? []) as any[]) {
            const playlistId = String(row.playlist_id ?? "");
            const artwork = row.track?.artworkUrl;
            if (playlistId && typeof artwork === "string" && artwork && !artByPlaylist.has(playlistId)) {
              artByPlaylist.set(playlistId, artwork);
            }
          }
        } catch {
          // Cover fallback only.
        }
      }
      return rows
        .filter((r) => !/\b(topic|official artist|vevo)\b/i.test(String(r.title ?? "")))
        .map((r) => {
          const ownerId = String(r.owner_id ?? "");
          const owner = owners.get(ownerId);
          const isSelf = Boolean(selfId && ownerId === selfId);
          const username = (isSelf ? selfProfile?.username : undefined)
            || owner?.username
            || (isSelf ? selfProfile?.username : undefined)
            || "OpenTune User";
          const avatarUrl = (isSelf ? selfProfile?.avatarUrl : undefined) || owner?.avatarUrl;
          // The public row only carries http(s) artwork; for the signed-in owner the local
          // playlist may have a richer cover (mosaic/data URL) worth showing instead.
          const localId = Object.entries(meta.playlistIdMap)
            .find(([, cloudId]) => cloudId === String(r.id))?.[0];
          const localArtwork = localId
            ? localPlaylists.find((pl) => pl.id === localId)?.artworkPath
            : undefined;
          const artworkUrl = r.artwork_url
            ?? (localArtwork && /^(https?:|data:)/i.test(localArtwork) ? localArtwork : undefined)
            ?? artByPlaylist.get(String(r.id));
          return {
            id: `community-playlist:${r.id}`,
            title: String(r.title ?? "Playlist"),
            owner: username,
            ownerUsername: username,
            ownerAvatarUrl: avatarUrl || undefined,
            artworkUrl,
            description: r.description ?? undefined,
            kind: "community" as any,
            isEditable: false,
            privacy: "public" as const,
            sourceUrl: r.source_url ?? undefined,
            playCount: Number(r.play_count ?? 0),
            saveCount: Number(r.save_count ?? 0),
          };
        });
    } catch (fallbackError) {
      if (!isMissingTableError(fallbackError)) console.warn("fetchCommunityPlaylists failed", fallbackError);
      return [];
    }
  }
}

export async function fetchCommunityPlaylistTracks(cloudPlaylistId: string): Promise<Track[]> {
  if (!supabase) return [];
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  const { data, error } = await supabase
    .from("opentune_playlist_tracks")
    .select("track,position,is_deleted")
    .eq("playlist_id", id)
    .eq("is_deleted", false)
    .order("position", { ascending: true })
    .limit(1000);
  if (error) throw error;
  return ((data ?? []) as any[])
    .filter((r) => !r.is_deleted && r.track && typeof r.track === "object")
    .map((r) => r.track as Track)
    .filter((track) => isShareableTrack(track));
}

export async function incrementCommunityPlayCount(cloudPlaylistId: string): Promise<void> {
  if (!supabase) return;
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  try { await supabase.rpc("opentune_increment_playlist_play", { target_playlist_id: id }); } catch {}
}

// =============================================================================
// Community listening stats (Top picks from what OpenTune users actually play)
// =============================================================================

type CommunityTopRow = {
  item_key: string;
  payload: any;
  total_plays: number | string;
  listener_count: number | string;
};

const communityTopCache = new Map<string, { ts: number; data: any[] }>();
const COMMUNITY_TOP_TTL_MS = 5 * 60_000;
let communityStatsUnavailable = false;

function truncateText(value: unknown, max = 200): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function communityTrackKey(track: Track): string {
  return `track:${track.source}:${track.id}`.slice(0, 300);
}

function communityAlbumKey(albumName: string, artistName: string): string {
  const norm = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return `album:${norm(albumName)}::${norm(artistName)}`.slice(0, 300);
}

function sanitizeCommunityArtwork(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed) || trimmed.length > 600) return undefined;
  return trimmed;
}

function buildCommunityTrackPayload(track: Track) {
  return {
    id: truncateText(track.id, 120),
    source: track.source,
    title: truncateText(track.title, 200),
    artist: truncateText(track.artist, 200),
    album: truncateText(track.album, 200) || undefined,
    albumId: truncateText(track.albumId, 120) || undefined,
    durationSec: typeof track.durationSec === "number" ? Math.round(track.durationSec) : undefined,
    artworkUrl: sanitizeCommunityArtwork(track.artworkUrl),
  };
}

function buildCommunityAlbumPayload(track: Track) {
  const album = truncateText(track.album, 200);
  const artist = truncateText(track.artist, 200);
  if (!album || !artist) return null;
  return {
    albumKey: communityAlbumKey(album, artist),
    payload: {
      id: truncateText(track.albumId, 120) || undefined,
      albumId: truncateText(track.albumId, 120) || undefined,
      title: album,
      artist,
      artworkUrl: sanitizeCommunityArtwork(track.artworkUrl),
    },
  };
}

/**
 * Reports one real playback to the community Top picks counters. Fire-and-forget:
 * failures (offline, migration missing) are silently ignored.
 */
export async function recordListeningPlay(track: Track | null | undefined): Promise<void> {
  if (!supabase || !track?.id || !track.title || track.source === "local" || !isShareableTrack(track)) return;
  if (communityStatsUnavailable) return;
  const trackKey = communityTrackKey(track);
  const trackPayload = buildCommunityTrackPayload(track);
  if (JSON.stringify(trackPayload).length > 4000) return;
  const albumInfo = buildCommunityAlbumPayload(track);
  try {
    const { error } = await supabase.rpc("opentune_record_play", {
      p_track_key: trackKey,
      p_track_payload: trackPayload,
      p_album_key: albumInfo?.payload ? albumInfo.albumKey : null,
      p_album_payload: albumInfo?.payload ?? null,
      p_client_id: getDeviceId(),
    });
    if (error) throw error;
  } catch (firstError) {
    // Fallback for deployments that only ran the single-row RPC from an earlier migration.
    try {
      const { error } = await supabase.rpc("opentune_record_listening", {
        p_kind: "track",
        p_item_key: trackKey,
        p_payload: trackPayload,
        p_client_id: getDeviceId(),
      });
      if (error) throw error;
    } catch (error) {
      if (isMissingSchemaError(error) || isMissingSchemaError(firstError)) {
        communityStatsUnavailable = true;
      } else {
        console.warn("recordListeningPlay failed", error);
      }
    }
  }
}

async function fetchCommunityTopRows(kind: "track" | "album", limit: number): Promise<CommunityTopRow[]> {
  if (!supabase || communityStatsUnavailable) return [];
  const capped = Math.max(1, Math.min(limit, 60));
  const cacheKey = `${kind}:${capped}`;
  const cached = communityTopCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < COMMUNITY_TOP_TTL_MS) {
    return cached.data as CommunityTopRow[];
  }
  try {
    const { data, error } = await supabase.rpc("opentune_get_community_top", {
      p_kind: kind,
      p_limit: capped,
    });
    if (error) throw error;
    const rows = (Array.isArray(data) ? data : []) as CommunityTopRow[];
    communityTopCache.set(cacheKey, { ts: Date.now(), data: rows });
    return rows;
  } catch (error) {
    if (isMissingSchemaError(error)) {
      communityStatsUnavailable = true;
    } else {
      console.warn("fetchCommunityTop failed", error);
    }
    return [];
  }
}

let communityPoolCache: { ts: number; promise: Promise<{ tracks: Track[]; albums: Album[] }> } | null = null;
const COMMUNITY_POOL_TTL_MS = 10 * 60_000;

/**
 * Community content without the stats migration.
 *
 * Aggregates the tracks of public Tuners playlists, weighted by saves and plays, into a
 * Top-picks-shaped pool. Everything here is user-contributed content, never the local
 * listener's own history, and it is cached for five minutes so Home cannot hammer the DB.
 */
function loadCommunityPlaylistPool(): Promise<{ tracks: Track[]; albums: Album[] }> {
  const empty = { tracks: [], albums: [] };
  if (!supabase) return Promise.resolve(empty);
  if (communityPoolCache && Date.now() - communityPoolCache.ts < COMMUNITY_POOL_TTL_MS) {
    return communityPoolCache.promise;
  }
  const promise = (async () => {
    try {
      const selfId = await getSignedInUserId();
      let playlistsQuery = supabase
        .from("opentune_playlists")
        .select("id,play_count,save_count")
        .eq("is_deleted", false)
        .gt("track_count", 0)
        .neq("origin", "saved")
        .order("save_count", { ascending: false })
        .order("play_count", { ascending: false })
        .limit(16);
      // Public playlists are the community pool. The signed-in user's own playlists are
      // included too so Top picks is never empty on a fresh deployment with one listener.
      playlistsQuery = selfId
        ? playlistsQuery.or(`privacy.eq.public,owner_id.eq.${selfId}`)
        : playlistsQuery.eq("privacy", "public");
      const { data: playlists, error } = await playlistsQuery;
      if (error) throw error;
      const rows = (playlists ?? []) as any[];
      if (rows.length === 0) return empty;
      const weights = new Map<string, number>();
      for (const row of rows) {
        weights.set(
          String(row.id),
          1 + Number(row.save_count ?? 0) * 3 + Number(row.play_count ?? 0),
        );
      }
      const { data: trackRows, error: tracksError } = await supabase
        .from("opentune_playlist_tracks")
        .select("playlist_id,track,is_deleted")
        .in("playlist_id", [...weights.keys()])
        .eq("is_deleted", false)
        .limit(800);
      if (tracksError) throw tracksError;
      const scored = new Map<string, { track: Track; score: number }>();
      for (const row of (trackRows ?? []) as any[]) {
        if (row.is_deleted) continue;
        const track = row.track as Track;
        if (!track?.id || !track.title || !track.artist) continue;
        if (track.source === "local" || !isShareableTrack(track)) continue;
        const key = `${track.source}:${track.id}`;
        const weight = weights.get(String(row.playlist_id)) ?? 1;
        const existing = scored.get(key);
        if (existing) existing.score += weight;
        else scored.set(key, { track, score: weight });
      }
      const ranked = [...scored.values()]
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.track);
      const albums: Album[] = [];
      const seenAlbums = new Set<string>();
      for (const track of ranked) {
        const albumTitle = track.album?.trim();
        const artist = track.artist?.trim();
        if (!albumTitle || !artist) continue;
        const key = `${albumTitle.toLowerCase()}::${artist.toLowerCase()}`;
        if (seenAlbums.has(key)) continue;
        seenAlbums.add(key);
        albums.push({
          id: track.albumId || key,
          title: albumTitle,
          artist,
          artworkUrl: track.artworkUrl,
        });
        if (albums.length >= 16) break;
      }
      return { tracks: ranked.slice(0, 24), albums };
    } catch {
      return empty;
    }
  })();
  communityPoolCache = { ts: Date.now(), promise };
  return promise;
}

export async function fetchCommunityTopTracks(limit = 12): Promise<Track[]> {
  const rows = await fetchCommunityTopRows("track", limit);
  if (rows.length === 0) {
    // Migration not deployed yet (or no listening stats): fall back to what the community's
    // public playlists actually contain, so Top picks still reflects OpenTune users.
    const pool = await loadCommunityPlaylistPool();
    return pool.tracks.slice(0, limit);
  }
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const payload = row?.payload;
    if (!payload || typeof payload !== "object") continue;
    const id = truncateText(payload.id, 120);
    const title = truncateText(payload.title, 200);
    const artist = truncateText(payload.artist, 200);
    const source = payload.source;
    if (!id || !title || !artist) continue;
    if (source !== "youtube" && source !== "soundcloud" && source !== "spotify") continue;
    const dedupeKey = `${source}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id,
      source,
      title,
      artist,
      album: truncateText(payload.album, 200) || undefined,
      albumId: truncateText(payload.albumId, 120) || undefined,
      durationSec: typeof payload.durationSec === "number" ? payload.durationSec : undefined,
      artworkUrl: sanitizeCommunityArtwork(payload.artworkUrl),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function fetchCommunityTopAlbums(limit = 12): Promise<Album[]> {
  const rows = await fetchCommunityTopRows("album", limit);
  if (rows.length === 0) {
    const pool = await loadCommunityPlaylistPool();
    return pool.albums.slice(0, limit);
  }
  const out: Album[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const payload = row?.payload;
    if (!payload || typeof payload !== "object") continue;
    const albumId = truncateText(payload.albumId ?? payload.id, 120);
    const title = truncateText(payload.title, 200);
    const artist = truncateText(payload.artist, 200);
    if (!albumId || !title || !artist) continue;
    const key = `${albumId}::${title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: albumId,
      title,
      artist,
      artworkUrl: sanitizeCommunityArtwork(payload.artworkUrl),
    });
    if (out.length >= limit) break;
  }
  return out;
}

// =============================================================================
// Sync lifecycle (realtime + polling), guarded against duplicate setup and loops
// =============================================================================

let realtimeChannel: any = null;
let realtimeUserId: string | null = null;
let realtimeSetupInFlight: Promise<void> | null = null;
let pollTimer: number | null = null;
let realtimePullTimer: number | null = null;
let lastRealtimeSyncAt = 0;
let initialized = false;
let authUnsubscribe: (() => void) | null = null;
let lastAmbientTriggerAt = 0;
let visibilityHandler: (() => void) | null = null;
let focusHandler: (() => void) | null = null;
let onlineHandler: (() => void) | null = null;
let pageshowHandler: (() => void) | null = null;
let dirtyHandler: ((event: Event) => void) | null = null;

async function getCurrentUserId(): Promise<string | null> {
  return getSignedInUserId();
}

function isOwnChangePayload(payload: any): boolean {
  const record = payload?.new ?? payload?.old ?? null;
  if (!record) return false;
  return Boolean(record.client_id) && record.client_id === getDeviceId();
}

function handleRealtimeChange(payload: any): void {
  if (isOwnChangePayload(payload)) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  const now = Date.now();
  const trigger = () => {
    lastRealtimeSyncAt = Date.now();
    realtimePullTimer = null;
    void syncCloudLibrary({ silent: true });
  };
  if (realtimePullTimer) return;
  const wait = Math.max(2500, 15_000 - (now - lastRealtimeSyncAt));
  realtimePullTimer = window.setTimeout(trigger, wait);
}

async function teardownRealtimeSubscription(): Promise<void> {
  if (realtimePullTimer) {
    window.clearTimeout(realtimePullTimer);
    realtimePullTimer = null;
  }
  if (realtimeChannel && supabase) {
    const channel = realtimeChannel;
    realtimeChannel = null;
    realtimeUserId = null;
    try { await supabase.removeChannel(channel); } catch {}
  } else {
    realtimeChannel = null;
    realtimeUserId = null;
  }
}

async function ensureRealtimeSubscription(): Promise<void> {
  if (!supabase) return;
  if (realtimeSetupInFlight) return realtimeSetupInFlight;
  realtimeSetupInFlight = (async () => {
    const userId = await getCurrentUserId();
    if (!userId) return;
    if (realtimeChannel && realtimeUserId === userId) return;
    if (realtimeChannel) await teardownRealtimeSubscription();
    realtimeUserId = userId;
    const filter = `owner_id=eq.${userId}`;
    realtimeChannel = supabase
      .channel(`opentune-cloud-sync:${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "opentune_playlists", filter }, (payload: any) => handleRealtimeChange(payload))
      .on("postgres_changes", { event: "*", schema: "public", table: "opentune_playlist_tracks", filter }, (payload: any) => handleRealtimeChange(payload))
      .on("postgres_changes", { event: "*", schema: "public", table: "opentune_library_entries", filter }, (payload: any) => handleRealtimeChange(payload))
      .subscribe();
  })().finally(() => {
    realtimeSetupInFlight = null;
  });
  return realtimeSetupInFlight;
}

function canRunAmbientSync(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  if (!supabase) return false;
  return true;
}

function maybeAmbientSync(minIntervalMs = 60_000): void {
  if (!canRunAmbientSync()) return;
  const now = Date.now();
  if (now - lastAmbientTriggerAt < minIntervalMs) return;
  if (now - lastSyncStartedAt < minIntervalMs) return;
  lastAmbientTriggerAt = now;
  scheduleSync("ambient", 1500);
}

function startCloudSyncPolling(): void {
  if (typeof window === "undefined" || pollTimer) return;
  // Every 5 minutes is plenty for a personal library sync and keeps Supabase free-tier usage low.
  pollTimer = window.setInterval(() => {
    if (!canRunAmbientSync()) return;
    if (Date.now() - lastSyncStartedAt < 4 * 60_000) return;
    void syncCloudLibrary({ silent: true });
  }, 5 * 60_000);
}

export function initCloudLibrarySync(): void {
  if (typeof window === "undefined") return;
  if (initialized) return;
  initialized = true;

  void loadMeta().then(() => {
    scheduleSync("init", 1800);
  });

  dirtyHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail as { kind?: string; playlistId?: string } | undefined;
    if (!detail) return;
    if (detail.kind === "playlist" && detail.playlistId) markPlaylistDirty(detail.playlistId);
    if (detail.kind === "playlist-delete" && detail.playlistId) markPlaylistDeleted(detail.playlistId);
    if (detail.kind === "library") markLibraryDirty();
  };
  window.addEventListener("opentune:cloud-dirty", dirtyHandler);

  focusHandler = () => maybeAmbientSync(2 * 60_000);
  pageshowHandler = () => maybeAmbientSync(2 * 60_000);
  onlineHandler = () => {
    lastAmbientTriggerAt = 0;
    maybeAmbientSync(5_000);
  };
  visibilityHandler = () => {
    if (document.visibilityState === "visible") maybeAmbientSync(2 * 60_000);
  };
  window.addEventListener("focus", focusHandler);
  window.addEventListener("pageshow", pageshowHandler);
  window.addEventListener("online", onlineHandler);
  document.addEventListener("visibilitychange", visibilityHandler);

  startCloudSyncPolling();

  if (supabase) {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      const signedIn = Boolean(session?.user?.id);
      updateState({ signedIn });
      if (signedIn) {
        void ensureRealtimeSubscription();
        scheduleSync("auth", 2000);
      } else {
        bootstrappedUserId = null;
        void teardownRealtimeSubscription();
      }
    });
    authUnsubscribe = () => {
      try { data.subscription.unsubscribe(); } catch {}
    };
  }

  void ensureRealtimeSubscription();
}

/** Test/hot-reload helper: tears down listeners, timers and realtime channels. */
export function teardownCloudLibrarySync(): void {
  if (typeof window === "undefined") return;
  if (syncTimer) { window.clearTimeout(syncTimer); syncTimer = null; }
  if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
  if (dirtyHandler) window.removeEventListener("opentune:cloud-dirty", dirtyHandler);
  if (focusHandler) window.removeEventListener("focus", focusHandler);
  if (pageshowHandler) window.removeEventListener("pageshow", pageshowHandler);
  if (onlineHandler) window.removeEventListener("online", onlineHandler);
  if (visibilityHandler) document.removeEventListener("visibilitychange", visibilityHandler);
  dirtyHandler = null;
  focusHandler = null;
  pageshowHandler = null;
  onlineHandler = null;
  visibilityHandler = null;
  authUnsubscribe?.();
  authUnsubscribe = null;
  void teardownRealtimeSubscription();
  initialized = false;
  lastAmbientTriggerAt = 0;
}

export async function saveCommunityPlaylist(cloudPlaylistId: string): Promise<Playlist | null> {
  if (!supabase) return null;
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  const { data: row, error } = await supabase
    .from("opentune_playlists")
    .select("id,title,description,artwork_url,source_url,source_provider,owner_id")
    .eq("id", id)
    .maybeSingle();
  if (error || !row) throw error ?? new Error("Playlist not found");
  const tracks = await fetchCommunityPlaylistTracks(id);
  const created = (await import("./localPlaylists")).createLocalPlaylist(String((row as any).title ?? "Community Playlist"));
  const playlists = getLocalPlaylists().map((p) => p.id === created.id ? {
    ...p,
    description: (row as any).description ?? undefined,
    artworkPath: (row as any).artwork_url ?? p.artworkPath,
    sourceKind: "community" as const,
    sourceUrl: (row as any).source_url ?? undefined,
    sourceProvider: (row as any).source_provider ?? undefined,
    origin: "saved" as const,
    privacy: "private" as const,
    communitySourceId: id,
    updatedAt: Date.now(),
  } : p);
  writeLocalPlaylists(playlists as any);
  const trackMap = readLocalPlaylistTracks();
  trackMap[created.id] = tracks;
  writeLocalPlaylistTracks(trackMap);
  try { await supabase.rpc("opentune_set_playlist_saved", { target_playlist_id: id, should_save: true }); } catch {}
  markPlaylistDirty(created.id);
  return {
    id: created.id,
    title: created.name,
    owner: "Saved from Community",
    kind: "local",
    isEditable: true,
    privacy: "private",
  } as any;
}
