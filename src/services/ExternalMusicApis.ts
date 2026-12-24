import type { Track } from "../datasource/types";
import { tauriFetch } from "../datasource/youtube/tauriFetch";
import { logInternalWarn } from "../internal/logging";
import {
  getDeezerCatalogFallbackEnabled,
  getItunesArtworkFallbackEnabled,
  getLastFmApiKey,
  getLastFmEnabled,
  getLastFmSessionKey,
  getLastFmSharedSecret,
  getMusicBrainzFallbackEnabled,
  getSpotifyClientId,
  getSpotifyClientSecret,
  getYouTubeDataApiKey,
  setLastFmEnabled,
  setLastFmSessionKey,
  setLastFmUsername,
} from "../ui/settings/externalApis";

const OPENTUNE_USER_AGENT = "OpenTune/2.0.2 (https://github.com/Pant0x/OpenTune)";
const COVER_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 14;
const coverMemoryCache = new Map<string, { url: string | null; at: number }>();

let lastMusicBrainzCallAt = 0;
let spotifyOfficialTokenCache: { token: string; expiresAt: number } | null = null;

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function apiFetch(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<Response> {
  if (isTauri()) {
    return tauriFetch(url, init);
  }
  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? 6000;
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: init?.signal ?? controller.signal,
    });
  } catch {
    return await tauriFetch(url, init);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export function normalizeLookupText(text: string): string {
  return text
    .replace(/\s*[\(\[][^\)\]]*(?:official|video|audio|visualizer|lyric|hd|4k|remaster(?:ed)?|feat\.?[^\)\]]*|ft\.?[^\)\]]*)[^\)\]]*[\)\]]/gi, " ")
    .replace(/\s+-\s+(?:official\s*)?(?:music\s*)?(?:video|visualizer|audio|lyrics?).*$/i, "")
    .replace(/["“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMatchToken(text: string): string {
  return normalizeLookupText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function upgradeItunesArtworkUrl(url?: string | null, size = 600): string | null {
  if (!url?.trim()) return null;
  return url
    .trim()
    .replace(/\/\d+x\d+bb(?:-\d+)?\.(jpg|jpeg|png|webp)$/i, `/${size}x${size}bb.$1`);
}

function scoreCandidate(
  targetTitle: string,
  targetArtist: string,
  targetAlbum: string | undefined,
  candTitle: string,
  candArtist: string,
  candAlbum?: string,
): number {
  const tTitle = normalizeMatchToken(targetTitle);
  const tArtist = normalizeMatchToken(targetArtist);
  const tAlbum = targetAlbum ? normalizeMatchToken(targetAlbum) : "";

  const cTitle = normalizeMatchToken(candTitle);
  const cArtist = normalizeMatchToken(candArtist);
  const cAlbum = candAlbum ? normalizeMatchToken(candAlbum) : "";

  if (!tTitle || !cTitle) return -1;

  let score = 0;
  if (cTitle === tTitle) score += 100;
  else if (cTitle.includes(tTitle) || tTitle.includes(cTitle)) score += 60;
  else return -1;

  if (tArtist) {
    if (cArtist === tArtist) score += 55;
    else if (cArtist.includes(tArtist) || tArtist.includes(cArtist)) score += 30;
    else return -1;
  }

  if (tAlbum && cAlbum) {
    if (cAlbum === tAlbum) score += 35;
    else if (cAlbum.includes(tAlbum) || tAlbum.includes(cAlbum)) score += 15;
  }

  return score;
}

// =============================================================================
// 1. PURE UTF-8 MD5 & LAST.FM SIGNATURE HELPERS
// =============================================================================

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0,
);

export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }

      const m = view.getUint32(offset + g * 4, true);
      const sum = (a + f + MD5_K[i]! + m) >>> 0;
      const shift = MD5_SHIFTS[i]!;
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;

      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);

  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildLastFmSignature(
  params: Record<string, string>,
  sharedSecret: string,
): string {
  const keys = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const canonical = keys.map((k) => `${k}${params[k]}`).join("") + sharedSecret;
  return md5Hex(canonical);
}

// =============================================================================
// 2. DEEZER PUBLIC API (FREE, NO ACCOUNT NEEDED)
// =============================================================================

export interface DeezerTrackResult {
  id: number;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  previewUrl: string | null;
  bpm: number | null;
  durationSec: number;
  link: string;
}

export async function searchDeezerTracks(
  query: string,
  limit = 6,
): Promise<DeezerTrackResult[]> {
  const cleanQuery = normalizeLookupText(query);
  if (!cleanQuery) return [];
  try {
    const url = `https://api.deezer.com/search?q=${encodeURIComponent(cleanQuery)}&limit=${Math.min(Math.max(1, limit), 25)}`;
    const res = await apiFetch(url, {
      headers: { Accept: "application/json" },
      timeoutMs: 5000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: number;
        title?: string;
        duration?: number;
        preview?: string;
        bpm?: number;
        link?: string;
        artist?: { name?: string };
        album?: {
          title?: string;
          cover_xl?: string;
          cover_big?: string;
          cover_medium?: string;
        };
      }>;
    };
    const items = Array.isArray(json.data) ? json.data : [];
    return items
      .filter((item) => item?.id && item.title)
      .map((item) => ({
        id: item.id!,
        title: item.title!,
        artist: item.artist?.name ?? "",
        album: item.album?.title ?? "",
        coverUrl:
          item.album?.cover_xl ||
          item.album?.cover_big ||
          item.album?.cover_medium ||
          null,
        previewUrl: item.preview || null,
        bpm: typeof item.bpm === "number" && item.bpm > 0 ? item.bpm : null,
        durationSec: typeof item.duration === "number" ? item.duration : 0,
        link: item.link || `https://www.deezer.com/track/${item.id}`,
      }));
  } catch (error) {
    logInternalWarn("ExternalMusicApis.searchDeezerTracks failed", {
      query: cleanQuery,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export async function resolveDeezerCover(
  title: string,
  artist: string,
  album?: string,
): Promise<string | null> {
  const cleanTitle = normalizeLookupText(title);
  const cleanArtist = normalizeLookupText(artist);
  if (!cleanTitle) return null;

  const query = [cleanArtist, cleanTitle].filter(Boolean).join(" ");
  const results = await searchDeezerTracks(query, 6);
  let bestUrl: string | null = null;
  let bestScore = -1;

  for (const item of results) {
    if (!item.coverUrl) continue;
    const score = scoreCandidate(cleanTitle, cleanArtist, album, item.title, item.artist, item.album);
    if (score > bestScore) {
      bestScore = score;
      bestUrl = item.coverUrl;
    }
  }
  return bestUrl;
}

// =============================================================================
// 3. ITUNES SEARCH API (FREE, NO ACCOUNT NEEDED)
// =============================================================================

export interface ItunesTrackResult {
  trackId: number;
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  previewUrl: string | null;
  durationSec: number;
  genre: string | null;
  releaseDate: string | null;
  trackViewUrl: string | null;
}

export async function searchItunesTracks(
  query: string,
  limit = 6,
): Promise<ItunesTrackResult[]> {
  const cleanQuery = normalizeLookupText(query);
  if (!cleanQuery) return [];
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQuery)}&media=music&entity=song&limit=${Math.min(Math.max(1, limit), 25)}`;
    const res = await apiFetch(url, {
      headers: { Accept: "application/json" },
      timeoutMs: 5000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
        artworkUrl60?: string;
        previewUrl?: string;
        trackTimeMillis?: number;
        primaryGenreName?: string;
        releaseDate?: string;
        trackViewUrl?: string;
      }>;
    };
    const items = Array.isArray(json.results) ? json.results : [];
    return items
      .filter((item) => item?.trackId && item.trackName)
      .map((item) => ({
        trackId: item.trackId!,
        title: item.trackName!,
        artist: item.artistName ?? "",
        album: item.collectionName ?? "",
        coverUrl: upgradeItunesArtworkUrl(item.artworkUrl100 || item.artworkUrl60, 600),
        previewUrl: item.previewUrl || null,
        durationSec: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 0,
        genre: item.primaryGenreName || null,
        releaseDate: item.releaseDate || null,
        trackViewUrl: item.trackViewUrl || null,
      }));
  } catch (error) {
    logInternalWarn("ExternalMusicApis.searchItunesTracks failed", {
      query: cleanQuery,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export async function resolveItunesCover(
  title: string,
  artist: string,
  album?: string,
): Promise<string | null> {
  const cleanTitle = normalizeLookupText(title);
  const cleanArtist = normalizeLookupText(artist);
  if (!cleanTitle) return null;

  const query = [cleanArtist, cleanTitle].filter(Boolean).join(" ");
  const results = await searchItunesTracks(query, 6);
  let bestUrl: string | null = null;
  let bestScore = -1;

  for (const item of results) {
    if (!item.coverUrl) continue;
    const score = scoreCandidate(cleanTitle, cleanArtist, album, item.title, item.artist, item.album);
    if (score > bestScore) {
      bestScore = score;
      bestUrl = item.coverUrl;
    }
  }
  return bestUrl;
}

// =============================================================================
// 4. MUSICBRAINZ & COVER ART ARCHIVE (FREE, NO ACCOUNT NEEDED)
// =============================================================================

export interface MusicBrainzRecordingResult {
  recordingId: string;
  title: string;
  artist: string;
  releaseId: string | null;
  releaseTitle: string | null;
  genres: string[];
  coverArtUrl: string | null;
}

async function waitMusicBrainzRateLimit(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastMusicBrainzCallAt;
  if (elapsed < 1050) {
    await new Promise((resolve) => globalThis.setTimeout(resolve, 1050 - elapsed));
  }
  lastMusicBrainzCallAt = Date.now();
}

export async function getCoverArtArchiveFrontUrl(
  releaseMbid: string,
): Promise<string | null> {
  const cleanId = releaseMbid.trim();
  if (!/^[0-9a-f-]{36}$/i.test(cleanId)) return null;
  try {
    const res = await apiFetch(`https://coverartarchive.org/release/${cleanId}`, {
      headers: {
        Accept: "application/json",
        "User-Agent": OPENTUNE_USER_AGENT,
      },
      timeoutMs: 5000,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      images?: Array<{
        front?: boolean;
        image?: string;
        thumbnails?: { large?: string; "500"?: string; "1200"?: string };
      }>;
    };
    const images = Array.isArray(json.images) ? json.images : [];
    const front = images.find((img) => img.front) ?? images[0];
    return (
      front?.thumbnails?.["500"] ||
      front?.thumbnails?.large ||
      front?.image ||
      null
    );
  } catch {
    return null;
  }
}

export async function searchMusicBrainzRecordings(
  title: string,
  artist?: string,
  limit = 4,
): Promise<MusicBrainzRecordingResult[]> {
  const cleanTitle = normalizeLookupText(title);
  const cleanArtist = artist ? normalizeLookupText(artist) : "";
  if (!cleanTitle) return [];

  try {
    await waitMusicBrainzRateLimit();
    const qParts = [`recording:"${cleanTitle.replace(/"/g, "")}"`];
    if (cleanArtist) qParts.push(`artist:"${cleanArtist.replace(/"/g, "")}"`);
    const url = `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(qParts.join(" AND "))}&fmt=json&limit=${Math.min(Math.max(1, limit), 10)}`;
    const res = await apiFetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": OPENTUNE_USER_AGENT,
      },
      timeoutMs: 6000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      recordings?: Array<{
        id?: string;
        title?: string;
        "artist-credit"?: Array<{ name?: string; artist?: { name?: string } }>;
        releases?: Array<{ id?: string; title?: string }>;
        tags?: Array<{ name?: string }>;
      }>;
    };

    const items = Array.isArray(json.recordings) ? json.recordings : [];
    return items
      .filter((item) => item?.id && item.title)
      .map((item) => {
        const artistName =
          item["artist-credit"]
            ?.map((c) => c.name || c.artist?.name)
            .filter(Boolean)
            .join(", ") || "";
        const release = item.releases?.[0];
        const genres = (item.tags ?? [])
          .map((t) => t.name)
          .filter((g): g is string => Boolean(g))
          .slice(0, 5);
        return {
          recordingId: item.id!,
          title: item.title!,
          artist: artistName,
          releaseId: release?.id ?? null,
          releaseTitle: release?.title ?? null,
          genres,
          coverArtUrl: null,
        };
      });
  } catch (error) {
    logInternalWarn("ExternalMusicApis.searchMusicBrainzRecordings failed", {
      title: cleanTitle,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export async function resolveCoverArtArchiveCover(
  title: string,
  artist: string,
): Promise<string | null> {
  const recordings = await searchMusicBrainzRecordings(title, artist, 3);
  for (const rec of recordings) {
    if (!rec.releaseId) continue;
    const front = await getCoverArtArchiveFrontUrl(rec.releaseId);
    if (front) return front;
  }
  return null;
}

// =============================================================================
// 5. UNIFIED FALLBACK COVER RESOLVER (ITUNES -> DEEZER -> MUSICBRAINZ/CAA -> OFFICIAL SPOTIFY)
// =============================================================================

export async function resolveFallbackCoverArt(
  title: string,
  artist: string,
  album?: string,
): Promise<string | null> {
  const cleanTitle = normalizeLookupText(title);
  const cleanArtist = normalizeLookupText(artist);
  if (!cleanTitle) return null;

  const key = `${cleanTitle.toLowerCase()}|${cleanArtist.toLowerCase()}|${(album || "").trim().toLowerCase()}`;
  const mem = coverMemoryCache.get(key);
  if (mem && Date.now() - mem.at < COVER_CACHE_TTL_MS) {
    return mem.url;
  }

  const storageKey = `ext_cover_v1_${key.replace(/[^\w-]/g, "_").slice(0, 80)}`;
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { url?: string | null; at?: number };
        if (parsed?.at && Date.now() - parsed.at < COVER_CACHE_TTL_MS && parsed.url) {
          coverMemoryCache.set(key, { url: parsed.url, at: parsed.at });
          return parsed.url;
        }
      }
    } catch {}
  }

  let resolved: string | null = null;

  if (!resolved && getItunesArtworkFallbackEnabled()) {
    resolved = await resolveItunesCover(cleanTitle, cleanArtist, album);
  }
  if (!resolved && getDeezerCatalogFallbackEnabled()) {
    resolved = await resolveDeezerCover(cleanTitle, cleanArtist, album);
  }
  if (!resolved && getSpotifyClientId() && getSpotifyClientSecret()) {
    resolved = await resolveSpotifyOfficialCover(cleanTitle, cleanArtist, album);
  }
  if (!resolved && getMusicBrainzFallbackEnabled()) {
    resolved = await resolveCoverArtArchiveCover(cleanTitle, cleanArtist);
  }

  coverMemoryCache.set(key, { url: resolved, at: Date.now() });
  if (resolved && typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ url: resolved, at: Date.now() }));
    } catch {}
  }
  return resolved;
}

// =============================================================================
// 6. OPTIONAL API-KEY INTEGRATIONS (SPOTIFY WEB API, YOUTUBE DATA V3, GENIUS, LAST.FM)
// =============================================================================

async function getSpotifyOfficialAccessToken(): Promise<string | null> {
  const clientId = getSpotifyClientId();
  const clientSecret = getSpotifyClientSecret();
  if (!clientId || !clientSecret) return null;

  if (spotifyOfficialTokenCache && Date.now() < spotifyOfficialTokenCache.expiresAt - 30_000) {
    return spotifyOfficialTokenCache.token;
  }

  try {
    const basicAuth =
      typeof btoa === "function"
        ? btoa(`${clientId}:${clientSecret}`)
        : "";
    if (!basicAuth) return null;

    const res = await apiFetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      timeoutMs: 5000,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    spotifyOfficialTokenCache = {
      token: json.access_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  } catch {
    return null;
  }
}

export async function resolveSpotifyOfficialCover(
  title: string,
  artist: string,
  album?: string,
): Promise<string | null> {
  const token = await getSpotifyOfficialAccessToken();
  if (!token) return null;
  try {
    const query = [normalizeLookupText(artist), normalizeLookupText(title)]
      .filter(Boolean)
      .join(" ");
    const res = await apiFetch(
      `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=5`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        timeoutMs: 5000,
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      tracks?: {
        items?: Array<{
          name?: string;
          artists?: Array<{ name?: string }>;
          album?: {
            name?: string;
            images?: Array<{ url?: string; width?: number }>;
          };
        }>;
      };
    };

    let bestCover: string | null = null;
    let bestScore = -1;
    for (const item of json.tracks?.items ?? []) {
      const artistName = item.artists?.map((a) => a.name).filter(Boolean).join(", ") || "";
      const score = scoreCandidate(
        title,
        artist,
        album,
        item.name || "",
        artistName,
        item.album?.name,
      );
      const img = [...(item.album?.images ?? [])].sort(
        (a, b) => (b.width ?? 0) - (a.width ?? 0),
      )[0]?.url;
      if (score > bestScore && img) {
        bestScore = score;
        bestCover = img;
      }
    }
    return bestCover;
  } catch {
    return null;
  }
}

export async function searchYouTubeDataApi(
  query: string,
  maxResults = 10,
): Promise<Track[]> {
  const apiKey = getYouTubeDataApiKey();
  const cleanQuery = query.trim();
  if (!apiKey || !cleanQuery) return [];

  try {
    const url =
      `https://www.googleapis.com/youtube/v3/search` +
      `?part=snippet&type=video&videoCategoryId=10&maxResults=${Math.min(Math.max(1, maxResults), 25)}` +
      `&q=${encodeURIComponent(cleanQuery)}&key=${encodeURIComponent(apiKey)}`;
    const res = await apiFetch(url, {
      headers: { Accept: "application/json" },
      timeoutMs: 6000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      items?: Array<{
        id?: { videoId?: string };
        snippet?: {
          title?: string;
          channelTitle?: string;
          channelId?: string;
          thumbnails?: {
            high?: { url?: string };
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
      }>;
    };

    return (json.items ?? [])
      .filter((item) => item?.id?.videoId && item.snippet?.title)
      .map((item) => ({
        id: item.id!.videoId!,
        title: item.snippet!.title!,
        artist: (item.snippet?.channelTitle || "YouTube").replace(/\s*-\s*Topic$/i, ""),
        artists: item.snippet?.channelTitle
          ? [
              {
                id: item.snippet.channelId || "",
                name: item.snippet.channelTitle.replace(/\s*-\s*Topic$/i, ""),
              },
            ]
          : undefined,
        artworkUrl:
          item.snippet?.thumbnails?.high?.url ||
          item.snippet?.thumbnails?.medium?.url ||
          item.snippet?.thumbnails?.default?.url,
        source: "youtube" as const,
      }));
  } catch (error) {
    logInternalWarn("ExternalMusicApis.searchYouTubeDataApi failed", {
      query: cleanQuery,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export interface GeniusOfficialSearchHit {
  id?: number;
  title?: string;
  full_title?: string;
  url?: string;
  header_image_url?: string;
  song_art_image_url?: string;
  primary_artist?: { name?: string };
  release_date_for_display?: string;
}

export async function searchGeniusOfficialApi(
  query: string,
  accessToken: string,
): Promise<GeniusOfficialSearchHit[]> {
  if (!accessToken.trim() || !query.trim()) return [];
  try {
    const url = `https://api.genius.com/search?q=${encodeURIComponent(query.trim())}`;
    const res = await apiFetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        Accept: "application/json",
      },
      timeoutMs: 5000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      response?: {
        hits?: Array<{ type?: string; result?: GeniusOfficialSearchHit }>;
      };
    };
    return (json.response?.hits ?? [])
      .map((h) => h.result)
      .filter((r): r is GeniusOfficialSearchHit => Boolean(r?.id && r.title));
  } catch {
    return [];
  }
}

// =============================================================================
// 7. LAST.FM API (SCROBBLING, NOW PLAYING, SIMILAR TRACKS)
// =============================================================================

const LASTFM_ENDPOINT = "https://ws.audioscrobbler.com/2.0/";

export async function lastFmRequestToken(): Promise<string> {
  const apiKey = getLastFmApiKey();
  if (!apiKey) {
    throw new Error("Enter your Last.fm API Key first.");
  }
  const url = `${LASTFM_ENDPOINT}?method=auth.gettoken&api_key=${encodeURIComponent(apiKey)}&format=json`;
  const res = await apiFetch(url, { headers: { Accept: "application/json" }, timeoutMs: 6000 });
  if (!res.ok) {
    throw new Error(`Last.fm returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as { token?: string; message?: string };
  if (!json.token) {
    throw new Error(json.message || "Last.fm did not return an authorization token.");
  }
  return json.token;
}

export function getLastFmAuthorizationUrl(apiKey: string, token: string): string {
  return `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(token)}`;
}

export async function lastFmCompleteSession(token: string): Promise<{
  sessionKey: string;
  username: string;
}> {
  const apiKey = getLastFmApiKey();
  const secret = getLastFmSharedSecret();
  if (!apiKey || !secret) {
    throw new Error("Both Last.fm API Key and Shared Secret are required to finish linking.");
  }
  const params: Record<string, string> = {
    method: "auth.getSession",
    api_key: apiKey,
    token: token.trim(),
  };
  const apiSig = buildLastFmSignature(params, secret);
  const query = new URLSearchParams({
    ...params,
    api_sig: apiSig,
    format: "json",
  });
  const res = await apiFetch(`${LASTFM_ENDPOINT}?${query.toString()}`, {
    headers: { Accept: "application/json" },
    timeoutMs: 6000,
  });
  if (!res.ok) {
    throw new Error(`Last.fm session request failed (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    session?: { name?: string; key?: string };
    message?: string;
  };
  if (!json.session?.key) {
    throw new Error(json.message || "Last.fm authorization was not approved yet.");
  }
  setLastFmSessionKey(json.session.key);
  setLastFmUsername(json.session.name || "");
  setLastFmEnabled(true);
  return {
    sessionKey: json.session.key,
    username: json.session.name || "",
  };
}

async function callLastFmSignedPost(
  method: string,
  extraParams: Record<string, string>,
): Promise<boolean> {
  if (!getLastFmEnabled()) return false;
  const apiKey = getLastFmApiKey();
  const secret = getLastFmSharedSecret();
  const sessionKey = getLastFmSessionKey();
  if (!apiKey || !secret || !sessionKey) return false;

  const params: Record<string, string> = {
    method,
    api_key: apiKey,
    sk: sessionKey,
    ...extraParams,
  };
  const apiSig = buildLastFmSignature(params, secret);
  const body = new URLSearchParams({
    ...params,
    api_sig: apiSig,
    format: "json",
  });

  try {
    const res = await apiFetch(LASTFM_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
      timeoutMs: 6000,
    });
    return res.ok;
  } catch (error) {
    logInternalWarn(`Last.fm ${method} failed`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function lastFmUpdateNowPlaying(track: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
}): Promise<boolean> {
  if (!track.title.trim() || !track.artist.trim()) return false;
  const params: Record<string, string> = {
    track: track.title.trim(),
    artist: track.artist.trim(),
  };
  if (track.album?.trim()) params.album = track.album.trim();
  if (track.durationSec && track.durationSec > 0) {
    params.duration = String(Math.floor(track.durationSec));
  }
  return callLastFmSignedPost("track.updateNowPlaying", params);
}

export async function lastFmScrobbleTrack(
  track: {
    title: string;
    artist: string;
    album?: string;
    durationSec?: number;
  },
  startedTimestampSec: number,
): Promise<boolean> {
  if (!track.title.trim() || !track.artist.trim()) return false;
  const params: Record<string, string> = {
    track: track.title.trim(),
    artist: track.artist.trim(),
    timestamp: String(Math.floor(startedTimestampSec)),
  };
  if (track.album?.trim()) params.album = track.album.trim();
  if (track.durationSec && track.durationSec > 0) {
    params.duration = String(Math.floor(track.durationSec));
  }
  return callLastFmSignedPost("track.scrobble", params);
}

export async function lastFmGetSimilarTracks(
  title: string,
  artist: string,
  limit = 10,
): Promise<Array<{ title: string; artist: string; match: number }>> {
  const apiKey = getLastFmApiKey();
  if (!apiKey || !title.trim() || !artist.trim()) return [];
  try {
    const query = new URLSearchParams({
      method: "track.getsimilar",
      track: title.trim(),
      artist: artist.trim(),
      api_key: apiKey,
      autocorrect: "1",
      limit: String(limit),
      format: "json",
    });
    const res = await apiFetch(`${LASTFM_ENDPOINT}?${query.toString()}`, {
      headers: { Accept: "application/json" },
      timeoutMs: 5000,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      similartracks?: {
        track?: Array<{ name?: string; artist?: { name?: string }; match?: number | string }>;
      };
    };
    return (json.similartracks?.track ?? [])
      .filter((t) => t?.name && t.artist?.name)
      .map((t) => ({
        title: t.name!,
        artist: t.artist!.name!,
        match: Number(t.match ?? 0) || 0,
      }));
  } catch {
    return [];
  }
}

// =============================================================================
// 8. DIAGNOSTIC TEST FOR SETTINGS UI
// =============================================================================

export interface ExternalLookupDiagnostic {
  itunesCover: string | null;
  itunesPreview: string | null;
  deezerCover: string | null;
  deezerBpm: number | null;
  musicBrainzId: string | null;
  coverArtArchiveUrl: string | null;
}

export async function testExternalMetadataLookup(
  title: string,
  artist: string,
): Promise<ExternalLookupDiagnostic> {
  const query = [artist, title].filter(Boolean).join(" ").trim();
  const [itunesList, deezerList, mbList] = await Promise.all([
    searchItunesTracks(query, 3),
    searchDeezerTracks(query, 3),
    searchMusicBrainzRecordings(title, artist, 1),
  ]);
  const topItunes = itunesList[0];
  const topDeezer = deezerList[0];
  const topMb = mbList[0];
  const caaUrl = topMb?.releaseId
    ? await getCoverArtArchiveFrontUrl(topMb.releaseId)
    : null;

  return {
    itunesCover: topItunes?.coverUrl ?? null,
    itunesPreview: topItunes?.previewUrl ?? null,
    deezerCover: topDeezer?.coverUrl ?? null,
    deezerBpm: topDeezer?.bpm ?? null,
    musicBrainzId: topMb?.recordingId ?? null,
    coverArtArchiveUrl: caaUrl,
  };
}
