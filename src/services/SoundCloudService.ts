/**
 * Public SoundCloud v2 catalog search, track metadata, related radio, and stream resolver.
 *
 * Uses SoundCloud's public web client_id extracted from public frontend bundles (no account or
 * API key required). Ported cleanly for OpenTune.
 */

import type { Album, ArtistPage, Track } from "../datasource/types";
import { tauriFetch } from "../datasource/youtube/tauriFetch";
import { isTauriEnvironment } from "../lib/oauthService";

const SOUNDCLOUD_HOME = "https://soundcloud.com";
const SOUNDCLOUD_API = "https://api-v2.soundcloud.com";
const BUNDLE_SCRIPT_RE = /src="((?:https:)?\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g;
const CLIENT_ID_RE = /client_id\s*[:=]\s*"([a-zA-Z0-9]{32})"/;
const BLOCKED_POLICIES = new Set(["SNIP", "BLOCK"]);
const ARTWORK_SIZE_RE = /-(?:large|t\d+x\d+|crop|original)(?=\.[a-z]+$)/i;
const PREVIEW_DIFF_THRESHOLD_MS = 5000;

export interface SoundCloudSearchHit {
  track: Track;
  uploader: string;
  publisherArtist?: string;
  plays: number;
}

export type SoundCloudResolvedStream =
  | { kind: "url"; url: string; mimeType: string }
  | { kind: "bytes"; bytes: ArrayBuffer; mimeType: string };

export type SoundCloudFastStream =
  | { kind: "url"; url: string; mimeType: string }
  | { kind: "hls"; url: string; mimeType: string };

interface SoundCloudTrackMedia {
  policy: string;
  streamable: boolean;
  durationMs?: number;
  fullDurationMs?: number;
  trackAuthorization?: string;
  transcodings: SoundCloudTranscoding[];
}

const SC_CLIENT_ID_STORAGE_KEY = "sc_client_id_v1";
const SC_USER_AVATAR_PREFIX = "sc_user_avatar_v1_";
const DEFAULT_STREAM_TTL_MS = 10 * 60 * 1000;

interface SoundCloudTranscoding {
  url: string;
  preset: string;
  protocol: string;
  mimeType: string;
  snipped: boolean;
}

async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isTauriEnvironment()) {
    return tauriFetch(url, init);
  }
  return fetch(url, init);
}

function formatDurationSec(durationSec: number): string {
  const rounded = Math.max(0, Math.round(durationSec));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function isSoundCloudId(id?: string): boolean {
  return typeof id === "string" && /^sc[:_]/i.test(id.trim());
}

export function extractSoundCloudNumericId(id: string): string | null {
  const match = /^(?:sc:|soundcloud:(?:tracks?:)?)?(\d+)$/i.exec(id.trim());
  return match ? match[1] : null;
}

function upgradeSoundCloudArtwork(url?: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(ARTWORK_SIZE_RE, "-t500x500");
}

function normalizeUserAvatarUrl(url?: unknown): string | undefined {
  const upgraded = upgradeSoundCloudArtwork(url);
  if (!upgraded || /default_avatar/i.test(upgraded)) return undefined;
  return upgraded;
}

const userAvatarMemCache = new Map<string, string>();

function rememberUserAvatar(userId?: string | number, _username?: string, avatarUrl?: string): void {
  if (!avatarUrl) return;
  if (userId !== undefined) {
    const idKey = `id:${String(userId).replace(/^sc_user_/i, "")}`;
    userAvatarMemCache.set(idKey, avatarUrl);
    if (typeof localStorage !== "undefined") {
      try { localStorage.setItem(`${SC_USER_AVATAR_PREFIX}${idKey}`, avatarUrl); } catch {}
    }
  }
}

function parseUrlExpiryMs(streamUrl: string): number {
  try {
    const parsed = new URL(streamUrl);
    const expiresRaw = parsed.searchParams.get("Expires") || parsed.searchParams.get("expires");
    if (expiresRaw) {
      const sec = Number(expiresRaw);
      if (Number.isFinite(sec) && sec > 1_000_000_000) {
        return Math.max(Date.now() + 30_000, sec * 1000 - 30_000);
      }
    }
  } catch {}
  return Date.now() + DEFAULT_STREAM_TTL_MS;
}

function isPlayableSoundCloudItem(raw: any): boolean {
  if (!raw || typeof raw !== "object" || raw.streamable === false) return false;
  const policy = typeof raw.policy === "string" ? raw.policy.trim().toUpperCase() : "";
  return !policy || !BLOCKED_POLICIES.has(policy);
}

function toSoundCloudTrack(raw: any): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const numericId = typeof raw.id === "number" ? raw.id : null;
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (numericId === null || !title) return null;

  const user = raw.user && typeof raw.user === "object" ? raw.user : null;
  const userId = typeof user?.id === "number" ? user.id : undefined;
  const username = typeof user?.username === "string" && user.username.trim()
    ? user.username.trim()
    : "SoundCloud";
  const userAvatar = normalizeUserAvatarUrl(user?.avatar_url);
  rememberUserAvatar(userId, username, userAvatar);

  const publisherMeta = raw.publisher_metadata && typeof raw.publisher_metadata === "object"
    ? raw.publisher_metadata
    : null;

  const durationMs = typeof raw.duration === "number" && Number.isFinite(raw.duration)
    ? Math.max(0, raw.duration)
    : 0;
  const durationSec = Math.round(durationMs / 1000);
  const artworkUrl =
    upgradeSoundCloudArtwork(raw.artwork_url) ??
    userAvatar;

  return {
    id: `sc:${numericId}`,
    source: "soundcloud",
    title,
    artist: username,
    artists: userId !== undefined
      ? [{ id: `sc_user_${userId}`, name: username, artworkUrl: userAvatar }]
      : undefined,
    durationSec: durationSec > 0 ? durationSec : undefined,
    duration: durationSec > 0 ? formatDurationSec(durationSec) : undefined,
    artworkUrl,
    externalUrl: typeof raw.permalink_url === "string" ? raw.permalink_url : undefined,
    isExplicit: publisherMeta?.explicit === true ? true : undefined,
    viewCount: typeof raw.playback_count === "number" && raw.playback_count >= 0
      ? raw.playback_count
      : undefined,
  };
}

function parseTranscoding(raw: any): SoundCloudTranscoding | null {
  if (!raw || typeof raw !== "object") return null;
  const url = typeof raw.url === "string" && raw.url.length > 0 ? raw.url : "";
  const protocol = typeof raw.format?.protocol === "string" ? raw.format.protocol : "";
  if (!url || !protocol) return null;
  return {
    url,
    preset: typeof raw.preset === "string" ? raw.preset : "",
    protocol,
    mimeType: (typeof raw.format?.mime_type === "string" ? raw.format.mime_type : "").toLowerCase(),
    snipped: raw.snipped === true,
  };
}

function transcodingMime(t: SoundCloudTranscoding): string {
  if (t.mimeType.includes("opus") || t.preset.startsWith("opus")) {
    return "audio/ogg";
  }
  if (t.mimeType.includes("mp4") || t.mimeType.includes("aac") || t.preset.startsWith("aac")) {
    return "audio/mp4";
  }
  return "audio/mpeg";
}

function transcodingPriority(t: SoundCloudTranscoding): number {
  const isMp3 = transcodingMime(t) === "audio/mpeg";
  if (t.protocol === "progressive") return isMp3 ? 0 : 1;
  if (isMp3) return 2;
  if (t.mimeType.includes("mp4")) return 3;
  return 4;
}

function isUsableTranscoding(t: SoundCloudTranscoding): boolean {
  if (t.snipped) return false;
  if (t.protocol === "progressive") return true;
  return t.protocol === "hls" && !t.mimeType.includes("mpegurl");
}

function parseHlsPlaylist(body: string, baseUrl: string): {
  variant?: string;
  initSegment?: string;
  segments?: string[];
} {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines[0] !== "#EXTM3U") {
    throw new Error("SoundCloud HLS response is not a valid M3U8 playlist.");
  }
  const resolveUrl = (entry: string) => new URL(entry, baseUrl).toString();
  const segments: string[] = [];
  let initSegment: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      const variant = lines.slice(i + 1).find((next) => !next.startsWith("#"));
      if (!variant) throw new Error("SoundCloud HLS master playlist has no variants.");
      return { variant: resolveUrl(variant) };
    }
    if (line.startsWith("#EXT-X-KEY")) {
      const method = /METHOD=([A-Z0-9-]+)/.exec(line)?.[1];
      if (method && method !== "NONE") {
        throw new Error("SoundCloud HLS stream is encrypted.");
      }
      continue;
    }
    if (line.startsWith("#EXT-X-MAP")) {
      const uri = /URI="([^"]+)"/.exec(line)?.[1];
      if (uri) initSegment = resolveUrl(uri);
      continue;
    }
    if (!line.startsWith("#")) {
      segments.push(resolveUrl(line));
    }
  }

  if (segments.length === 0) {
    throw new Error("SoundCloud HLS playlist has no audio segments.");
  }
  return { initSegment, segments };
}

async function fetchHlsSegmentBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await safeFetch(url, { signal });
      if (!res.ok) throw new Error(`SoundCloud HLS segment returned HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to download SoundCloud HLS segment.");
}

async function downloadHlsStream(playlistUrl: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  let targetUrl = playlistUrl;
  let parsed = parseHlsPlaylist(
    await (async () => {
      const res = await safeFetch(targetUrl, { signal });
      if (!res.ok) throw new Error(`SoundCloud HLS playlist returned HTTP ${res.status}`);
      return res.text();
    })(),
    targetUrl,
  );

  if (parsed.variant) {
    targetUrl = parsed.variant;
    const res = await safeFetch(targetUrl, { signal });
    if (!res.ok) throw new Error(`SoundCloud HLS variant returned HTTP ${res.status}`);
    parsed = parseHlsPlaylist(await res.text(), targetUrl);
  }

  const segmentUrls = [
    ...(parsed.initSegment ? [parsed.initSegment] : []),
    ...(parsed.segments ?? []),
  ];

  // Fetch segments with bounded parallelism of 6 (matching Liner) so fallback HLS loads fast.
  const chunks = new Array<Uint8Array>(segmentUrls.length);
  let cursor = 0;
  const workerCount = Math.min(6, segmentUrls.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < segmentUrls.length) {
        const index = cursor++;
        chunks[index] = await fetchHlsSegmentBytes(segmentUrls[index], signal);
      }
    }),
  );

  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.byteLength;
  const joined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined.buffer;
}

class SoundCloudServiceManager {
  private clientId: string | null = this.readPersistedClientId();
  private clientIdPromise: Promise<string | null> | null = null;
  private trackCache = new Map<string, Track>();
  private mediaCache = new Map<string, SoundCloudTrackMedia>();
  private resolvedUrlCache = new Map<string, SoundCloudFastStream & { expiresAtMs: number }>();
  private userAvatarInflight = new Map<string, Promise<string | undefined>>();

  private readPersistedClientId(): string | null {
    if (typeof localStorage === "undefined") return null;
    try {
      const value = localStorage.getItem(SC_CLIENT_ID_STORAGE_KEY)?.trim();
      return value && value.length >= 16 ? value : null;
    } catch {
      return null;
    }
  }

  private persistClientId(cid: string | null): void {
    this.clientId = cid;
    if (typeof localStorage === "undefined") return;
    try {
      if (cid) localStorage.setItem(SC_CLIENT_ID_STORAGE_KEY, cid);
      else localStorage.removeItem(SC_CLIENT_ID_STORAGE_KEY);
    } catch {}
  }

  private cacheMediaFromRaw(raw: any): SoundCloudTrackMedia | null {
    const numericId = typeof raw?.id === "number" ? String(raw.id) : null;
    const rawTranscodings: any[] = Array.isArray(raw?.media?.transcodings) ? raw.media.transcodings : [];
    if (!numericId || rawTranscodings.length === 0) return null;
    const media: SoundCloudTrackMedia = {
      policy: typeof raw?.policy === "string" ? raw.policy.trim().toUpperCase() : "ALLOW",
      streamable: raw?.streamable !== false,
      durationMs: typeof raw?.duration === "number" ? raw.duration : undefined,
      fullDurationMs: typeof raw?.full_duration === "number" ? raw.full_duration : undefined,
      trackAuthorization:
        typeof raw?.track_authorization === "string" && raw.track_authorization
          ? raw.track_authorization
          : undefined,
      transcodings: rawTranscodings.map(parseTranscoding).filter((t): t is SoundCloudTranscoding => t !== null),
    };
    this.mediaCache.set(numericId, media);
    return media;
  }

  getCachedUserAvatar(artistId?: string, _artistName?: string): string | undefined {
    // Only resolve SoundCloud user avatars for explicit sc_user_<id> artists so uploader PFPs
    // never override official artist images (e.g. Spotify) on non-SoundCloud tracks.
    if (artistId && /^sc_user_/i.test(artistId)) {
      const idKey = `id:${artistId.replace(/^sc_user_/i, "")}`;
      const mem = userAvatarMemCache.get(idKey);
      if (mem) return mem;
      if (typeof localStorage !== "undefined") {
        try {
          const saved = localStorage.getItem(`${SC_USER_AVATAR_PREFIX}${idKey}`);
          if (saved) {
            userAvatarMemCache.set(idKey, saved);
            return saved;
          }
        } catch {}
      }
    }
    return undefined;
  }

  async getUserAvatar(scUserId: string, artistName?: string): Promise<string | undefined> {
    const cached = this.getCachedUserAvatar(scUserId, artistName);
    if (cached) return cached;
    const numericId = scUserId.replace(/^sc_user_/i, "").trim();
    if (!/^\d+$/.test(numericId)) return undefined;
    const inflight = this.userAvatarInflight.get(numericId);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const raw = await this.apiJson<any>(`/users/${numericId}`, {}, AbortSignal.timeout(4000));
        const avatarUrl = normalizeUserAvatarUrl(raw?.avatar_url);
        rememberUserAvatar(numericId, typeof raw?.username === "string" ? raw.username : artistName, avatarUrl);
        return avatarUrl;
      } catch {
        return undefined;
      } finally {
        this.userAvatarInflight.delete(numericId);
      }
    })();
    this.userAvatarInflight.set(numericId, promise);
    return promise;
  }

  private async fetchText(url: string, init?: RequestInit): Promise<string | null> {
    try {
      const res = await safeFetch(url, init);
      return res.ok ? await res.text() : null;
    } catch {
      return null;
    }
  }

  private async discoverClientId(signal?: AbortSignal): Promise<string | null> {
    if (this.clientIdPromise) return this.clientIdPromise;
    this.clientIdPromise = (async () => {
      try {
        const html = await this.fetchText(SOUNDCLOUD_HOME, {
          headers: { accept: "text/html,application/xhtml+xml" },
          signal,
        });
        if (!html) return null;
        const scriptUrls = [...html.matchAll(BUNDLE_SCRIPT_RE)]
          .map((m) => (m[1].startsWith("//") ? `https:${m[1]}` : m[1]))
          .reverse();
        for (const scriptUrl of scriptUrls) {
          if (signal?.aborted) break;
          const body = await this.fetchText(scriptUrl, { signal });
          const clientId = body?.match(CLIENT_ID_RE)?.[1];
          if (clientId) {
            this.persistClientId(clientId);
            return clientId;
          }
        }
        return null;
      } finally {
        this.clientIdPromise = null;
      }
    })();
    return this.clientIdPromise;
  }

  private async getClientId(signal?: AbortSignal): Promise<string> {
    if (this.clientId) return this.clientId;
    const discovered = await this.discoverClientId(signal);
    if (!discovered) {
      throw new Error("SoundCloud is unavailable right now.");
    }
    return discovered;
  }

  private async apiRequest(
    pathOrUrl: string,
    params: Record<string, string | number> = {},
    signal?: AbortSignal,
  ): Promise<Response> {
    const buildUrl = (cid: string): string => {
      const url = new URL(pathOrUrl, SOUNDCLOUD_API);
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, String(v));
      }
      url.searchParams.set("client_id", cid);
      return url.toString();
    };

    let clientId = await this.getClientId(signal);
    let res = await safeFetch(buildUrl(clientId), { signal });
    if (res.status === 401 || res.status === 403) {
      this.persistClientId(null);
      const refreshed = await this.discoverClientId(signal);
      if (refreshed) {
        clientId = refreshed;
        res = await safeFetch(buildUrl(clientId), { signal });
      }
    }
    return res;
  }

  private async apiJson<T = any>(
    pathOrUrl: string,
    params: Record<string, string | number> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await this.apiRequest(pathOrUrl, params, signal);
    if (!res.ok) {
      throw new Error(`SoundCloud request failed (HTTP ${res.status}).`);
    }
    return res.json() as Promise<T>;
  }

  async searchTracks(
    query: string,
    limit = 20,
    signal?: AbortSignal,
  ): Promise<SoundCloudSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const data = await this.apiJson<{ collection?: any[] }>(
      "/search/tracks",
      { q: trimmed, limit },
      signal,
    );
    const collection = Array.isArray(data?.collection) ? data.collection : [];
    const hits: SoundCloudSearchHit[] = [];
    for (const raw of collection) {
      if (!isPlayableSoundCloudItem(raw)) continue;
      const track = toSoundCloudTrack(raw);
      if (!track) continue;
      this.trackCache.set(track.id, track);
      this.cacheMediaFromRaw(raw);
      const uploader = typeof raw?.user?.username === "string" ? raw.user.username.trim() : track.artist;
      const publisherArtist =
        typeof raw?.publisher_metadata?.artist === "string" && raw.publisher_metadata.artist.trim()
          ? raw.publisher_metadata.artist.trim()
          : undefined;
      hits.push({
        track,
        uploader,
        publisherArtist,
        plays: typeof raw?.playback_count === "number" ? raw.playback_count : 0,
      });
    }
    return hits;
  }

  async getTrack(scId: string, signal?: AbortSignal): Promise<Track> {
    const cached = this.trackCache.get(scId);
    if (cached) return cached;
    const numericId = extractSoundCloudNumericId(scId);
    if (!numericId) throw new Error(`Invalid SoundCloud track id: ${scId}`);
    const raw = await this.apiJson<any>(`/tracks/${numericId}`, {}, signal);
    const track = toSoundCloudTrack(raw);
    if (!track) throw new Error("SoundCloud track not found.");
    this.trackCache.set(track.id, track);
    this.cacheMediaFromRaw(raw);
    return track;
  }

  async getArtistPage(scUserId: string, signal?: AbortSignal): Promise<ArtistPage> {
    const numericId = scUserId.replace(/^sc_user_/i, "").trim();
    if (!/^\d+$/.test(numericId)) {
      throw new Error(`Invalid SoundCloud artist id: ${scUserId}`);
    }

    const extractList = (res: any): any[] =>
      Array.isArray(res?.collection) ? res.collection : [];

    const [userRaw, topRes, tracksRes, albumsRes] = await Promise.all([
      this.apiJson<any>(`/users/${numericId}`, {}, signal),
      this.apiJson<any>(`/users/${numericId}/toptracks`, { limit: 10 }, signal).catch(() => null),
      this.apiJson<any>(`/users/${numericId}/tracks`, { limit: 50 }, signal).catch(() => null),
      this.apiJson<any>(`/users/${numericId}/albums`, { limit: 50 }, signal).catch(() => null),
    ]);

    if (!userRaw || typeof userRaw !== "object" || typeof userRaw.id !== "number") {
      throw new Error("SoundCloud user not found.");
    }

    const userAvatar = normalizeUserAvatarUrl(userRaw.avatar_url);
    const displayName =
      (typeof userRaw.full_name === "string" && userRaw.full_name.trim()) ||
      (typeof userRaw.username === "string" && userRaw.username.trim()) ||
      "SoundCloud Artist";
    rememberUserAvatar(userRaw.id, displayName, userAvatar);

    const parseTrackList = (rawList: any[]): Track[] => {
      const out: Track[] = [];
      for (const raw of rawList) {
        if (!isPlayableSoundCloudItem(raw)) continue;
        const track = toSoundCloudTrack(raw);
        if (!track) continue;
        this.trackCache.set(track.id, track);
        this.cacheMediaFromRaw(raw);
        out.push(track);
      }
      return out;
    };

    const topTracks = parseTrackList(extractList(topRes));
    const recentTracks = parseTrackList(extractList(tracksRes));
    const seenIds = new Set<string>();
    const combinedTracks: Track[] = [];
    for (const t of [...topTracks, ...recentTracks]) {
      if (seenIds.has(t.id)) continue;
      seenIds.add(t.id);
      combinedTracks.push(t);
    }

    const releases: Album[] = [];
    for (const rawPl of extractList(albumsRes)) {
      if (!rawPl || typeof rawPl !== "object" || !rawPl.id || !rawPl.title) continue;
      releases.push({
        id: `sc_pl_${rawPl.id}`,
        title: String(rawPl.title).trim(),
        artist: displayName,
        artworkUrl: upgradeSoundCloudArtwork(rawPl.artwork_url) ?? userAvatar,
        releaseType: rawPl.is_album === false ? "ep" : "album",
      });
    }

    return {
      artist: {
        id: `sc_user_${userRaw.id}`,
        name: displayName,
        artworkUrl: userAvatar,
        bannerUrl: userAvatar,
        followersCount: typeof userRaw.followers_count === "number" ? userRaw.followers_count : undefined,
        verified: userRaw.verified === true,
        bio: typeof userRaw.description === "string" && userRaw.description.trim()
          ? userRaw.description.trim()
          : undefined,
        isCreator: userRaw.verified !== true,
      },
      popularSongs: combinedTracks.slice(0, 20),
      allSongs: combinedTracks,
      releases,
      playlists: [],
      isCreator: false,
    };
  }

  async getRelatedTracks(
    scId: string,
    limit = 25,
    signal?: AbortSignal,
  ): Promise<Track[]> {
    const numericId = extractSoundCloudNumericId(scId);
    if (!numericId) return [];
    try {
      const data = await this.apiJson<{ collection?: any[] }>(
        `/tracks/${numericId}/related`,
        { limit, linked_partitioning: 1 },
        signal,
      );
      const collection = Array.isArray(data?.collection) ? data.collection : [];
      const tracks: Track[] = [];
      for (const raw of collection) {
        if (!isPlayableSoundCloudItem(raw)) continue;
        const track = toSoundCloudTrack(raw);
        if (!track) continue;
        this.trackCache.set(track.id, track);
        this.cacheMediaFromRaw(raw);
        tracks.push(track);
      }
      return tracks;
    } catch {
      return [];
    }
  }

  /**
   * Resolves the playable stream URL (progressive or HLS m3u8) without downloading audio bytes
   * in JS — reusing media transcodings cached during search/related fetches whenever present.
   */
  async resolveStreamUrlFast(
    scId: string,
    signal?: AbortSignal,
  ): Promise<SoundCloudFastStream> {
    const numericId = extractSoundCloudNumericId(scId);
    if (!numericId) throw new Error(`Invalid SoundCloud track id: ${scId}`);

    const cachedResolved = this.resolvedUrlCache.get(numericId);
    if (cachedResolved && Date.now() < cachedResolved.expiresAtMs) {
      return { kind: cachedResolved.kind, url: cachedResolved.url, mimeType: cachedResolved.mimeType };
    }

    let media = this.mediaCache.get(numericId) ?? null;
    if (!media) {
      const raw = await this.apiJson<any>(`/tracks/${numericId}`, {}, signal);
      const track = toSoundCloudTrack(raw);
      if (track) this.trackCache.set(track.id, track);
      media = this.cacheMediaFromRaw(raw) ?? {
        policy: typeof raw?.policy === "string" ? raw.policy.trim().toUpperCase() : "ALLOW",
        streamable: raw?.streamable !== false,
        durationMs: typeof raw?.duration === "number" ? raw.duration : undefined,
        fullDurationMs: typeof raw?.full_duration === "number" ? raw.full_duration : undefined,
        trackAuthorization:
          typeof raw?.track_authorization === "string" && raw.track_authorization
            ? raw.track_authorization
            : undefined,
        transcodings: [],
      };
    }

    if (media.policy === "BLOCK") throw new Error("This SoundCloud track is blocked in your region.");
    if (!media.streamable) throw new Error("This SoundCloud track is not streamable.");

    const isPreviewOnly =
      media.policy === "SNIP" ||
      (media.transcodings.length > 0 && media.transcodings.every((t) => t.snipped)) ||
      (media.durationMs !== undefined &&
        media.fullDurationMs !== undefined &&
        media.durationMs < media.fullDurationMs - PREVIEW_DIFF_THRESHOLD_MS);
    if (isPreviewOnly) {
      throw new Error("SoundCloud Go+ preview-only tracks cannot be streamed in full.");
    }

    const candidates = media.transcodings
      .filter(isUsableTranscoding)
      .sort((a, b) => transcodingPriority(a) - transcodingPriority(b));
    if (candidates.length === 0) {
      throw new Error("No playable SoundCloud audio stream found.");
    }

    const trackAuth = media.trackAuthorization
      ? { track_authorization: media.trackAuthorization }
      : undefined;

    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        const res = await this.apiRequest(candidate.url, trackAuth ?? {}, signal);
        if (!res.ok) throw new Error(`SoundCloud stream lookup failed (HTTP ${res.status}).`);
        const json = await res.json();
        const streamUrl = typeof json?.url === "string" ? json.url : "";
        if (!streamUrl) throw new Error("SoundCloud stream lookup returned no URL.");

        const mimeType = transcodingMime(candidate);
        const fast: SoundCloudFastStream =
          candidate.protocol === "progressive"
            ? { kind: "url", url: streamUrl, mimeType }
            : { kind: "hls", url: streamUrl, mimeType };
        this.resolvedUrlCache.set(numericId, {
          ...fast,
          expiresAtMs: parseUrlExpiryMs(streamUrl),
        });
        return fast;
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error;
      }
    }

    throw lastError instanceof Error ? lastError : new Error("SoundCloud stream resolution failed.");
  }

  async resolveStream(
    scId: string,
    signal?: AbortSignal,
  ): Promise<SoundCloudResolvedStream> {
    const resolved = await this.resolveStreamUrlFast(scId, signal);
    if (resolved.kind === "url") {
      return resolved;
    }
    const bytes = await downloadHlsStream(resolved.url, signal);
    return { kind: "bytes", bytes, mimeType: resolved.mimeType };
  }
}

export const SoundCloudService = new SoundCloudServiceManager();
