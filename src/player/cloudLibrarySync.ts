import { supabase } from "../lib/supabaseClient";
import type { Album, Artist, Playlist, Track } from "../datasource/types";
import {
  getLocalLibraryData,
  setLocalAlbumSaved,
  setLocalArtistSubscribed,
  setLocalTrackLiked,
} from "./localLibraryStore";
import {
  getLocalPlaylists,
  readLocalPlaylistTracks,
  type LocalPlaylist,
} from "./localPlaylists";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

export type CloudSyncState = {
  status: "idle" | "syncing" | "error" | "disabled" | "offline";
  lastSyncedAt: number | null;
  lastError: string | null;
  pendingChanges: number;
  signedIn: boolean;
};

const SYNC_META_KEY = "opentune:cloud-sync-meta:v1";
const DEVICE_ID_KEY = "opentune:device-id:v1";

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
const listeners = new Set<() => void>();
let bootstrappedUserId: string | null = null;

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
      meta = { ...DEFAULT_META, ...stored, playlistIdMap: { ...(stored.playlistIdMap ?? {}) }, deletedPlaylistIds: { ...(stored.deletedPlaylistIds ?? {}) }, dirtyPlaylistIds: { ...(stored.dirtyPlaylistIds ?? {}) } };
    }
  } catch {
    // ignore
  }
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SyncMeta;
      meta = { ...meta, ...parsed, playlistIdMap: { ...meta.playlistIdMap, ...(parsed.playlistIdMap ?? {}) }, deletedPlaylistIds: { ...meta.deletedPlaylistIds, ...(parsed.deletedPlaylistIds ?? {}) }, dirtyPlaylistIds: { ...meta.dirtyPlaylistIds, ...(parsed.dirtyPlaylistIds ?? {}) } };
    }
  } catch {
    // ignore
  }
  updatePendingCount();
}

async function saveMeta(): Promise<void> {
  try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta)); } catch {}
  await setAppSetting(SYNC_META_KEY, meta);
}

function updatePendingCount() {
  const pending = Object.keys(meta.dirtyPlaylistIds).length + (meta.dirtyLibrary ? 1 : 0) + Object.keys(meta.deletedPlaylistIds).length;
  if (state.pendingChanges !== pending) updateState({ pendingChanges: pending });
}

function isMissingTableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String((error as any)?.message ?? error ?? "");
  return /relation .* does not exist|Could not find the table|schema cache|PGRST/i.test(msg);
}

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
  void scheduleSync("playlist-dirty");
}

export function markPlaylistDeleted(localPlaylistId: string): void {
  meta.deletedPlaylistIds[localPlaylistId] = new Date().toISOString();
  delete meta.dirtyPlaylistIds[localPlaylistId];
  updatePendingCount();
  void saveMeta();
  void scheduleSync("playlist-deleted");
}

export function markLibraryDirty(): void {
  meta.dirtyLibrary = true;
  updatePendingCount();
  void saveMeta();
  void scheduleSync("library-dirty");
}

let syncTimer: number | null = null;
export function scheduleSync(_reason: string): void {
  if (typeof window === "undefined") return;
  if (syncTimer) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    void syncCloudLibrary({ silent: true });
  }, 1500);
}

function localPlaylistToCloudRow(pl: LocalPlaylist, ownerId: string, tracks: Track[]) {
  const cloudId = meta.playlistIdMap[pl.id];
  const now = new Date().toISOString();
  const isPublic = pl.privacy === "public";
  const sourceKind = pl.sourceKind ?? (pl.sourceUrl ? "imported" : "local");
  return {
    ...(cloudId ? { id: cloudId } : {}),
    owner_id: ownerId,
    client_id: getDeviceId(),
    title: pl.name,
    description: pl.description ?? null,
    artwork_url: pl.artworkPath?.startsWith("http") ? pl.artworkPath : null,
    source_kind: sourceKind,
    source_url: pl.sourceUrl ?? null,
    source_provider: pl.sourceProvider ?? null,
    origin: pl.origin ?? (sourceKind === "imported" ? "imported" : "created"),
    privacy: isPublic ? "public" : "private",
    is_deleted: false,
    track_count: tracks.length,
    published_at: isPublic ? (pl.publishedAt ?? now) : null,
    updated_at: now,
  };
}

function canPublishPlaylist(pl: LocalPlaylist, tracks: Track[]): boolean {
  if (pl.origin === "saved") return false;
  if (tracks.length === 0) return false;
  // Exclude local-file-only playlists.
  const hasOnlyLocal = tracks.every((t) => t.source === "local" || Boolean(t.localPath && !/^https?:/i.test(t.localPath)));
  if (hasOnlyLocal) return false;
  // Exclude official-looking playlists by source/title heuristics.
  const title = pl.name.toLowerCase();
  if (/\b(topic|official|vevo|records|label|channel)\b/.test(title) && (pl.sourceKind !== "imported" && pl.origin !== "created")) return false;
  return true;
}

async function pushDirtyPlaylists(userId: string): Promise<void> {
  if (!supabase) return;
  const playlists = getLocalPlaylists();
  const tracksByPlaylist = readLocalPlaylistTracks();
  const dirtyIds = Object.keys(meta.dirtyPlaylistIds);
  for (const localId of dirtyIds) {
    const pl = playlists.find((p) => p.id === localId);
    if (!pl) {
      delete meta.dirtyPlaylistIds[localId];
      continue;
    }
    const tracks = (tracksByPlaylist[localId] ?? []).filter((t) => t && t.id);
    const publishable = canPublishPlaylist(pl, tracks);
    const row = localPlaylistToCloudRow(pl, userId, tracks);
    if (row.privacy === "public" && !publishable) {
      row.privacy = "private";
      row.published_at = null;
    }

    let cloudId = meta.playlistIdMap[localId];
    if (cloudId) {
      const { error } = await supabase.from("opentune_playlists").update(row).eq("id", cloudId).eq("owner_id", userId);
      if (error) throw error;
    } else {
      const { data, error } = await supabase.from("opentune_playlists").insert(row).select("id").single();
      if (error) throw error;
      cloudId = String((data as any).id);
      meta.playlistIdMap[localId] = cloudId;
    }

    // Replace tracks (simple, reliable). Only sync non-local-file tracks; local files stay device-local.
    const syncTracks = tracks.filter((t) => !(t.source === "local" || (t.localPath && !/^https?:/i.test(String(t.localPath ?? "")))));
    // delete existing then insert
    await supabase.from("opentune_playlist_tracks").delete().eq("playlist_id", cloudId).eq("owner_id", userId);
    if (syncTracks.length > 0) {
      const rows = syncTracks.map((t, index) => ({
        playlist_id: cloudId,
        owner_id: userId,
        client_id: getDeviceId(),
        position: index,
        track: t,
        is_deleted: false,
        updated_at: new Date().toISOString(),
      }));
      const { error: trackErr } = await supabase.from("opentune_playlist_tracks").insert(rows);
      if (trackErr) throw trackErr;
    }

    delete meta.dirtyPlaylistIds[localId];
    await saveMeta();
    updatePendingCount();
  }

  // deletions
  for (const [localId, deletedAt] of Object.entries(meta.deletedPlaylistIds)) {
    const cloudId = meta.playlistIdMap[localId];
    if (cloudId) {
      await supabase.from("opentune_playlists").update({ is_deleted: true, updated_at: deletedAt, privacy: "private" }).eq("id", cloudId).eq("owner_id", userId);
    }
    delete meta.deletedPlaylistIds[localId];
    delete meta.playlistIdMap[localId];
    await saveMeta();
    updatePendingCount();
  }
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
  if (rows.length > 0) {
    const { error } = await supabase.from("opentune_library_entries").upsert(rows, { onConflict: "owner_id,kind,item_key" });
    if (error) throw error;
  }

  // Tombstone remote entries that were removed locally.
  const { data: remoteRows, error: remoteErr } = await supabase
    .from("opentune_library_entries")
    .select("kind,item_key,is_deleted")
    .eq("owner_id", userId)
    .in("kind", ["liked_track", "saved_album", "followed_artist"]);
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

export async function markLibraryItemRemoved(kind: "liked_track" | "saved_album" | "followed_artist" | "saved_playlist", itemKey: string): Promise<void> {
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

async function pullRemote(userId: string): Promise<void> {
  if (!supabase) return;
  // Pull playlists owned by user
  const { data: playlists, error } = await supabase
    .from("opentune_playlists")
    .select("*")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw error;

  const list = (playlists ?? []) as any[];
  const local = getLocalPlaylists();
  const { writeLocalPlaylists, writeLocalPlaylistTracks, readLocalPlaylistTracks } = await import("./localPlaylists");
  const localTracks = readLocalPlaylistTracks();
  let changedPlaylists = false;
  const merged = [...local];
  const nextTracks = { ...localTracks };

  for (const row of list) {
    const cloudId = String(row.id);
    const localId = Object.entries(meta.playlistIdMap).find(([, v]) => v === cloudId)?.[0];
    if (row.is_deleted) {
      if (localId) {
        const idx = merged.findIndex((p) => p.id === localId);
        if (idx >= 0) { merged.splice(idx, 1); delete nextTracks[localId]; changedPlaylists = true; }
        delete meta.playlistIdMap[localId];
      }
      continue;
    }
    if (localId) {
      const idx = merged.findIndex((p) => p.id === localId);
      if (idx >= 0) {
        const lp = merged[idx];
        const remoteUpdated = Date.parse(row.updated_at ?? row.created_at ?? 0);
        const localDirty = Boolean(meta.dirtyPlaylistIds[localId]);
        if (!localDirty) {
          merged[idx] = {
            ...lp,
            name: row.title ?? lp.name,
            description: row.description ?? lp.description,
            artworkPath: row.artwork_url ?? lp.artworkPath,
            privacy: row.privacy === "public" ? "public" : "private",
            sourceKind: row.source_kind ?? lp.sourceKind,
            sourceUrl: row.source_url ?? lp.sourceUrl,
            sourceProvider: row.source_provider ?? lp.sourceProvider,
            origin: row.origin ?? lp.origin,
            cloudId,
            updatedAt: remoteUpdated || lp.updatedAt,
          };
          changedPlaylists = true;
        }
      }
    } else {
      // New remote playlist -> create local shell
      const newLocalId = `local-playlist:cloud-${cloudId}`;
      meta.playlistIdMap[newLocalId] = cloudId;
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
      } as any);
      // fetch tracks
      const { data: trackRows } = await supabase
        .from("opentune_playlist_tracks")
        .select("track,position,is_deleted")
        .eq("playlist_id", cloudId)
        .eq("owner_id", userId)
        .order("position", { ascending: true });
      const tracks = ((trackRows ?? []) as any[])
        .filter((r) => !r.is_deleted && r.track && typeof r.track === "object")
        .map((r) => r.track as Track);
      nextTracks[newLocalId] = tracks;
      changedPlaylists = true;
    }
  }

  // For existing mapped playlists, refresh tracks if not dirty.
  for (const [localId, cloudId] of Object.entries(meta.playlistIdMap)) {
    if (meta.dirtyPlaylistIds[localId]) continue;
    if (!merged.some((p) => p.id === localId)) continue;
    if (nextTracks[localId] && nextTracks[localId].length > 0) continue; // already loaded (new)
    const { data: trackRows, error: trackErr } = await supabase
      .from("opentune_playlist_tracks")
      .select("track,position,is_deleted,updated_at")
      .eq("playlist_id", cloudId)
      .eq("owner_id", userId)
      .order("position", { ascending: true });
    if (trackErr) throw trackErr;
    const tracks = ((trackRows ?? []) as any[])
      .filter((r) => !r.is_deleted && r.track && typeof r.track === "object")
      .map((r) => r.track as Track);
    // only overwrite when remote has tracks or local has none
    if (tracks.length > 0 || !(localTracks[localId]?.length)) {
      nextTracks[localId] = tracks;
      changedPlaylists = true;
    }
  }

  if (changedPlaylists) {
    writeLocalPlaylists(merged);
    writeLocalPlaylistTracks(nextTracks);
  }

  // Pull library entries
  const { data: libRows, error: libErr } = await supabase
    .from("opentune_library_entries")
    .select("kind,item_key,payload,is_deleted,updated_at")
    .eq("owner_id", userId)
    .limit(2000);
  if (libErr) throw libErr;
  for (const row of (libRows ?? []) as any[]) {
    const payload = row.payload;
    if (row.is_deleted) {
      if (row.kind === "liked_track") {
        const id = String(payload?.id ?? row.item_key ?? "").replace(/^track:/, "");
        if (id) setLocalTrackLiked({ id, title: "", artist: "", source: "youtube" } as Track, false);
      } else if (row.kind === "saved_album") {
        const id = String(payload?.id ?? row.item_key ?? "").replace(/^album:/, "");
        if (id) setLocalAlbumSaved({ id, title: "", artist: "" } as Album, false);
      } else if (row.kind === "followed_artist") {
        const name = String(payload?.name ?? row.item_key ?? "").replace(/^artist:/, "");
        const id = String(payload?.id ?? "");
        if (name || id) setLocalArtistSubscribed({ id, name: name || id } as Artist, false);
      }
      continue;
    }
    if (!payload || typeof payload !== "object") continue;
    if (row.kind === "liked_track" && payload.id) {
      setLocalTrackLiked(payload as Track, true);
    } else if (row.kind === "saved_album" && payload.id) {
      setLocalAlbumSaved(payload as Album, true);
    } else if (row.kind === "followed_artist" && (payload.id || payload.name)) {
      setLocalArtistSubscribed(payload as Artist, true);
    }
  }

  meta.lastPulledAt = new Date().toISOString();
  await saveMeta();
}

export async function syncCloudLibrary(options?: { silent?: boolean; force?: boolean }): Promise<void> {
  await loadMeta();
  const userId = await getSignedInUserId();
  updateState({ signedIn: Boolean(userId) });
  if (!supabase || !userId) {
    updateState({ status: supabase ? "idle" : "disabled" });
    return;
  }
  if (syncing) return syncing;
  syncing = (async () => {
    updateState({ status: "syncing", lastError: null });
    try {
      // First sign-in/bootstrap: mark all local playlists dirty once so they upload.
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
      await pullRemote(userId);
      updateState({ status: "idle", lastSyncedAt: Date.now(), lastError: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingTableError(error)) {
        updateState({ status: "error", lastError: "Cloud sync not set up yet. Run the Supabase migration (supabase/migrations/20260522_opentune_cloud_sync.sql)." });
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

export async function fetchCommunityPlaylists(limit = 24): Promise<Array<Playlist & { playCount?: number; saveCount?: number; sourceUrl?: string }>> {
  if (!supabase) return [];
  try {
    const { data, error } = await supabase
      .from("opentune_playlists")
      .select("id,title,description,artwork_url,source_kind,source_url,source_provider,track_count,play_count,save_count,updated_at,owner_id,privacy,origin")
      .eq("privacy", "public")
      .eq("is_deleted", false)
      .order("updated_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    const rows = (data ?? []) as any[];
    return rows
      .filter((r) => (r.track_count ?? 0) > 0)
      .filter((r) => r.origin !== "saved")
      .filter((r) => !/\b(topic|official artist|vevo)\b/i.test(String(r.title ?? "")))
      .map((r) => ({
        id: `community-playlist:${r.id}`,
        title: String(r.title ?? "Playlist"),
        owner: "OpenTune Community",
        artworkUrl: r.artwork_url ?? undefined,
        description: r.description ?? undefined,
        kind: "community" as any,
        isEditable: false,
        privacy: "public" as const,
        sourceKind: r.source_kind,
        sourceUrl: r.source_url ?? undefined,
        playCount: Number(r.play_count ?? 0),
        saveCount: Number(r.save_count ?? 0),
      }));
  } catch (error) {
    if (!isMissingTableError(error)) console.warn("fetchCommunityPlaylists failed", error);
    return [];
  }
}

export async function fetchCommunityPlaylistTracks(cloudPlaylistId: string): Promise<Track[]> {
  if (!supabase) return [];
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  const { data, error } = await supabase
    .from("opentune_playlist_tracks")
    .select("track,position,is_deleted")
    .eq("playlist_id", id)
    .order("position", { ascending: true })
    .limit(1000);
  if (error) throw error;
  return ((data ?? []) as any[])
    .filter((r) => !r.is_deleted && r.track && typeof r.track === "object")
    .map((r) => r.track as Track);
}

export async function incrementCommunityPlayCount(cloudPlaylistId: string): Promise<void> {
  if (!supabase) return;
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  try { await supabase.rpc("opentune_increment_playlist_play", { target_playlist_id: id }); } catch {}
}


export function initCloudLibrarySync(): void {
  if (typeof window === "undefined") return;
  void loadMeta().then(() => {
    void syncCloudLibrary({ silent: true });
  });
  window.addEventListener("opentune:cloud-dirty", (event: Event) => {
    const detail = (event as CustomEvent).detail as { kind?: string; playlistId?: string } | undefined;
    if (!detail) return;
    if (detail.kind === "playlist" && detail.playlistId) markPlaylistDirty(detail.playlistId);
    if (detail.kind === "playlist-delete" && detail.playlistId) markPlaylistDeleted(detail.playlistId);
    if (detail.kind === "library") markLibraryDirty();
  });
  window.addEventListener("focus", () => { void syncCloudLibrary({ silent: true }); });
  window.addEventListener("online", () => { void syncCloudLibrary({ silent: true }); });
  if (supabase) {
    supabase.auth.onAuthStateChange((_event, session) => {
      updateState({ signedIn: Boolean(session?.user?.id) });
      if (session?.user?.id) void syncCloudLibrary({ silent: true });
    });
  }
}
export async function saveCommunityPlaylist(cloudPlaylistId: string): Promise<Playlist | null> {
  if (!supabase) return null;
  const id = cloudPlaylistId.replace(/^community-playlist:/, "");
  const { data: row, error } = await supabase
    .from("opentune_playlists")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !row) throw error ?? new Error("Playlist not found");
  const tracks = await fetchCommunityPlaylistTracks(id);
  const { createLocalPlaylist, writeLocalPlaylists, writeLocalPlaylistTracks, getLocalPlaylists, readLocalPlaylistTracks } = await import("./localPlaylists");
  const created = createLocalPlaylist(String((row as any).title ?? "Community Playlist"));
  // attach metadata
  const playlists = getLocalPlaylists().map((p) => p.id === created.id ? {
    ...p,
    description: (row as any).description ?? undefined,
    artworkPath: (row as any).artwork_url ?? p.artworkPath,
    sourceKind: "community" as const,
    sourceUrl: (row as any).source_url ?? undefined,
    origin: "saved" as const,
    privacy: "private" as const,
    communitySourceId: id,
  } : p);
  writeLocalPlaylists(playlists as any);
  const trackMap = readLocalPlaylistTracks();
  trackMap[created.id] = tracks;
  writeLocalPlaylistTracks(trackMap);
  try { await supabase.rpc("opentune_set_playlist_saved", { target_playlist_id: id, should_save: true }); } catch {}
  markPlaylistDirty(created.id);
  return { id: created.id, title: created.name, owner: "Saved from Community", kind: "local", isEditable: true, privacy: "private" } as any;
}
