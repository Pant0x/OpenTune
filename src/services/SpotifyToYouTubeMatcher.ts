/**
 * Port/adaptation of sigma67/spotify_to_ytmusic matching ideas:
 * https://github.com/sigma67/spotify_to_ytmusic
 *
 * Matches imported playlist tracks to playable YouTube Music tracks.
 * Important: we keep the source track's display metadata (title/artist/album/artwork)
 * and only take the YouTube track's playback identity when the match is confident.
 */

import type { Track } from "../datasource/types";
import type { LibraryController } from "../player/LibraryController";
import { logInternalInfo, logInternalWarn } from "../internal/logging";

export interface SpotifyTrackInput {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  artworkUrl?: string;
  id?: string;
}

export interface MatchProgressCallback {
  (current: number, total: number, matchedCount: number, currentTrackTitle: string): void;
}

// v3 invalidates v2 entries produced by the broken normalizer/regex matcher, which
// could map a song to an unrelated video while keeping the original display metadata.
const LOOKUP_CACHE_STORAGE_KEY = "opentune_spotify_yt_lookup_v3";
const LEGACY_LOOKUP_CACHE_KEYS = ["opentune_spotify_yt_lookup_v2", "opentune_spotify_yt_lookup_v1"];
const lookupMemoryCache = new Map<string, Track>();

function loadLookupCache(): void {
  if (typeof localStorage === "undefined" || lookupMemoryCache.size > 0) return;
  try {
    for (const legacyKey of LEGACY_LOOKUP_CACHE_KEYS) {
      localStorage.removeItem(legacyKey);
    }
    const raw = localStorage.getItem(LOOKUP_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Track>;
    for (const [key, track] of Object.entries(parsed)) {
      if (track && track.id) lookupMemoryCache.set(key, track);
    }
  } catch {
    // Ignore corrupt storage
  }
}

function saveLookupCacheEntry(queryKey: string, track: Track): void {
  lookupMemoryCache.set(queryKey, track);
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(LOOKUP_CACHE_STORAGE_KEY);
    const data: Record<string, Track> = raw ? JSON.parse(raw) : {};
    data[queryKey] = track;
    const keys = Object.keys(data);
    if (keys.length > 1500) {
      for (const k of keys.slice(0, keys.length - 1500)) delete data[k];
    }
    localStorage.setItem(LOOKUP_CACHE_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function cleanSpotifyTrackTitle(title: string): string {
  let clean = String(title || "")
    .replace(/\s*\((?:feat|ft)\.?\s+[^)]+\)/gi, "")
    .replace(/\s*\[(?:feat|ft)\.?\s+[^\]]+\]/gi, "")
    .replace(/\s*-\s*(?:feat|ft)\.?\s+.+$/gi, "")
    .replace(/\s*-\s*bonus track/gi, "")
    .replace(/\s*-\s*(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?/gi, "")
    .replace(/\s*\((?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?\)/gi, "")
    .replace(/\s*-\s*live(?:\s+at\s+.+)?$/gi, "")
    .replace(/\s*[\[(](?:official\s+)?(?:music\s+video|lyric\s+video|audio|visualizer)[\])]/gi, "");
  clean = clean.replace(/\s+&(?=\s|$)/g, " ").replace(/\s+/g, " ");
  return clean.trim();
}

function cleanArtist(name: string): string {
  return String(name || "")
    .replace(/\s+&(?=\s|$)/g, " ")
    .replace(/\s*,\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sequenceMatcherRatio(a: string, b: string): number {
  const s1 = (a || "").toLowerCase().trim();
  const s2 = (b || "").toLowerCase().trim();
  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;

  function findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): [number, number, number] {
    let bestI = alo;
    let bestJ = blo;
    let bestSize = 0;
    for (let i = alo; i < ahi; i++) {
      for (let j = blo; j < bhi; j++) {
        let k = 0;
        while (i + k < ahi && j + k < bhi && s1[i + k] === s2[j + k]) k++;
        if (k > bestSize) { bestI = i; bestJ = j; bestSize = k; }
      }
    }
    return [bestI, bestJ, bestSize];
  }

  function getMatchingBlocks(alo: number, ahi: number, blo: number, bhi: number): number {
    const [i, j, k] = findLongestMatch(alo, ahi, blo, bhi);
    if (k === 0) return 0;
    let total = k;
    if (alo < i && blo < j) total += getMatchingBlocks(alo, i, blo, j);
    if (i + k < ahi && j + k < bhi) total += getMatchingBlocks(i + k, ahi, j + k, bhi);
    return total;
  }

  const matchingChars = getMatchingBlocks(0, s1.length, 0, s2.length);
  return (2 * matchingChars) / (s1.length + s2.length);
}

function normalizeForCompare(text: string): string {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function primaryArtist(artist: string): string {
  const raw = String(artist || "").split(/\s*(?:,|&|\bx\b|\bfeat\.?\b|\bfeaturing\b|\bft\.?\b|\bwith\b)\s*/i)[0] ?? "";
  return cleanArtist(raw || artist);
}

function durationScore(ytmSec?: number, spotiSec?: number): number | null {
  if (!ytmSec || !spotiSec || spotiSec <= 0) return null;
  return 1 - (Math.abs(ytmSec - spotiSec) * 2) / spotiSec;
}

interface FitResult {
  track: Track | null;
}

function evaluateBestFit(
  candidates: Track[],
  spoti: SpotifyTrackInput,
  relaxed: boolean,
): FitResult {
  if (candidates.length === 0) return { track: null };

  let bestTrack: Track | null = null;
  let bestScore = -Infinity;
  let bestTitleSim = 0;
  let bestArtistSim = 0;
  let bestDurationDiff: number | null = null;

  const spotiTitle = cleanSpotifyTrackTitle(spoti.title);
  const spotiTitleNorm = normalizeForCompare(spotiTitle);
  const spotiArtist = cleanArtist(spoti.artist);
  const spotiPrimaryArtist = primaryArtist(spoti.artist);
  const spotiAlbum = cleanSpotifyTrackTitle(spoti.album || "");
  const sourceNorm = normalizeForCompare(`${spoti.title} ${spoti.artist}`);
  const versionTags = ["cover", "remix", "live", "acoustic", "instrumental", "karaoke", "sped up", "nightcore", "slowed", "reverb"];

  for (const ytm of candidates) {
    if (!ytm.id || !ytm.title) continue;
    const isSong = !ytm.isVideo;

    let ytmTitle = ytm.title;
    if (ytm.isVideo) {
      const parts = ytmTitle.split("-");
      if (parts.length === 2) ytmTitle = parts[1].trim();
    }
    const ytmTitleClean = cleanSpotifyTrackTitle(ytmTitle);
    const ytmTitleNorm = normalizeForCompare(ytmTitleClean);
    const ytmArtists = cleanArtist(ytm.artists?.map((a) => a.name).join(" ") || ytm.artist || "");
    const ytmPrimaryArtist = primaryArtist(ytm.artists?.map((a) => a.name).join(", ") || ytm.artist || "");
    const ytmArtistNorm = normalizeForCompare(ytmArtists);
    const ytmPrimaryNorm = normalizeForCompare(ytmPrimaryArtist);

    const titleSim = Math.max(
      sequenceMatcherRatio(ytmTitleClean, spotiTitle),
      sequenceMatcherRatio(ytmTitleNorm, spotiTitleNorm),
    );
    const artistSim = Math.max(
      sequenceMatcherRatio(ytmArtistNorm, normalizeForCompare(spotiArtist)),
      sequenceMatcherRatio(ytmPrimaryNorm, normalizeForCompare(spotiPrimaryArtist)),
      sequenceMatcherRatio(ytmArtistNorm, normalizeForCompare(spotiPrimaryArtist)),
    );
    const dScore = durationScore(ytm.durationSec, spoti.durationSec);
    const durationDiff =
      ytm.durationSec && spoti.durationSec && spoti.durationSec > 0
        ? Math.abs(ytm.durationSec - spoti.durationSec)
        : null;

    const scores = [titleSim * 1.5, artistSim * 1.2];
    if (dScore !== null) scores.push(Math.max(-1, dScore) * 4);
    const avgScore = scores.reduce((sum, val) => sum + val, 0) / scores.length;
    let finalScore = avgScore * (isSong ? 1.8 : 1);
    if (isSong) finalScore += 0.15;
    if (/\s-\s*topic$/i.test(ytm.artist || "")) finalScore += 0.25;
    if (isSong && ytm.album && spotiAlbum) {
      finalScore += sequenceMatcherRatio(cleanSpotifyTrackTitle(ytm.album), spotiAlbum) * 0.15;
    }
    // Penalize version mismatches (cover/remix/live/acoustic) when source didn't ask for them.
    const candNorm = normalizeForCompare(`${ytm.title} ${ytmArtists}`);
    for (const tag of versionTags) {
      const srcHas = sourceNorm.includes(tag);
      const candHas = candNorm.includes(tag);
      if (candHas && !srcHas) finalScore -= 0.45;
    }
    // A SoundCloud upload can never outrank a clean YouTube/YouTube Music match.
    if (ytm.source === "soundcloud") finalScore *= 0.85;

    if (finalScore > bestScore) {
      bestScore = finalScore;
      bestTrack = ytm;
      bestTitleSim = titleSim;
      bestArtistSim = artistSim;
      bestDurationDiff = durationDiff;
    }
  }

  if (!bestTrack) return { track: null };

  // Duration gate: Spotify durations are authoritative. Reject clearly different recordings.
  if (bestDurationDiff !== null && spoti.durationSec && spoti.durationSec > 0) {
    const maxDiff = Math.max(relaxed ? 20 : 12, spoti.durationSec * (relaxed ? 0.3 : 0.2));
    if (bestDurationDiff > maxDiff) return { track: null };
  }

  const shortExactDuration = bestDurationDiff !== null && bestDurationDiff <= (relaxed ? 4 : 3);
  const acceptable = relaxed
    ? (bestTitleSim >= 0.78 && bestArtistSim >= 0.32)
      || (bestTitleSim >= 0.68 && bestArtistSim >= 0.48)
      || (bestTitleSim >= 0.9 && bestArtistSim >= 0.22)
      || (bestTitleSim >= 0.72 && shortExactDuration && bestArtistSim >= 0.25)
    : (bestTitleSim >= 0.86 && bestArtistSim >= 0.4)
      || (bestTitleSim >= 0.78 && bestArtistSim >= 0.55)
      || (bestTitleSim >= 0.64 && bestArtistSim >= 0.72)
      || (bestTitleSim >= 0.93 && bestArtistSim >= 0.28)
      || (bestTitleSim >= 0.8 && shortExactDuration && bestArtistSim >= 0.3);

  if (!acceptable) return { track: null };
  return { track: bestTrack };
}

export function getBestFitSong(
  candidates: Track[],
  spoti: SpotifyTrackInput,
  options: { relaxed?: boolean } = {},
): Track | null {
  const { relaxed = false } = options;
  if (candidates.length === 0) return null;

  // Spotify catalog rows and local files are metadata/virtual sources, never playback
  // identities for an imported playlist. Prefer playable YouTube/YouTube Music results over
  // SoundCloud uploads; only fall back to SoundCloud when no YouTube candidate is confident.
  const playable = candidates.filter((c) => c.source === "youtube" || c.source === "soundcloud");
  const ytCandidates = playable.filter((c) => c.source === "youtube");
  const scCandidates = playable.filter((c) => c.source === "soundcloud");
  const preferred = evaluateBestFit(ytCandidates, spoti, relaxed);
  if (preferred.track) return preferred.track;
  return evaluateBestFit(scCandidates, spoti, relaxed).track;
}

function buildQueries(spoti: SpotifyTrackInput): string[] {
  const title = cleanSpotifyTrackTitle(spoti.title);
  const artist = cleanArtist(spoti.artist);
  const primary = primaryArtist(spoti.artist);
  const album = cleanSpotifyTrackTitle(spoti.album || "");
  const raw = [
    `${artist} ${title}`.trim(),
    `${title} ${artist}`.trim(),
    primary && primary !== artist ? `${primary} ${title}`.trim() : "",
    album ? `${artist} ${title} ${album}`.trim() : "",
    title,
    `${artist} ${title} official`.trim(),
    `${title} ${artist} audio`.trim(),
    `${title} ${artist} remaster`.trim(),
  ].filter(Boolean);
  // De-duplicate while preserving order.
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of raw) {
    if (!seen.has(q)) { seen.add(q); out.push(q); }
  }
  return out.slice(0, 8);
}

function mergeById(items: Track[]): Track[] {
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = String(item?.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

export async function matchSpotifyTracksToYouTube(
  tracks: SpotifyTrackInput[],
  libraryController: LibraryController,
  onProgress?: MatchProgressCallback,
): Promise<{ matchedTracks: Track[]; failedTracks: SpotifyTrackInput[] }> {
  loadLookupCache();

  const matchedByIndex = new Array<Track | null>(tracks.length).fill(null);
  const failedTracks: SpotifyTrackInput[] = [];
  const total = tracks.length;
  let processed = 0;
  let matchedCount = 0;

  const CONCURRENCY = 3;
  let index = 0;

  async function worker(): Promise<void> {
    while (index < tracks.length) {
      const currentIndex = index++;
      const spoti = tracks[currentIndex];
      const cleanTitle = cleanSpotifyTrackTitle(spoti.title);
      const queryArtist = cleanArtist(spoti.artist);
      const cacheKey = `v3:::${queryArtist.toLowerCase()}:::${cleanTitle.toLowerCase()}:::${String(spoti.album || "").toLowerCase()}:::${spoti.durationSec || 0}`;

      let matched: Track | null = null;
      if (lookupMemoryCache.has(cacheKey)) {
        matched = lookupMemoryCache.get(cacheKey)!;
      } else {
        try {
          const queries = buildQueries(spoti);
          let candidates: Track[] = [];
          for (const q of queries) {
            const found = await libraryController.searchTracks(q);
            if (Array.isArray(found) && found.length > 0) {
              candidates = mergeById([...candidates, ...found]);
              if (candidates.length >= 20) break;
            }
          }
          const best = getBestFitSong(candidates, spoti);
          if (best) {
            // Keep YouTube playback identity, but preserve source display metadata.
            matched = {
              ...best,
              title: spoti.title || best.title,
              artist: spoti.artist || best.artist,
              artists: best.artists?.length ? best.artists : spoti.artist.split(/,\s*|\s*&\s*|\s+feat\.?\s+|\s+ft\.?\s+/i).filter(Boolean).map((name) => ({ id: "", name: name.trim() })),
              album: spoti.album || best.album,
              durationSec: spoti.durationSec || best.durationSec,
              artworkUrl: spoti.artworkUrl || best.artworkUrl,
            };
            saveLookupCacheEntry(cacheKey, matched);
          }
        } catch (error) {
          logInternalWarn("matchSpotifyTracksToYouTube search failed for track", {
            track: spoti.title,
            artist: spoti.artist,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      processed++;
      if (matched) {
        matchedByIndex[currentIndex] = matched;
        matchedCount++;
      }

      onProgress?.(processed, total, matchedCount, spoti.title);
    }
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, tracks.length) }, () => worker());
  await Promise.all(workers);

  // Second chance: tracks the strict pass rejected get one looser, title-led attempt.
  const retryIndices: number[] = [];
  for (let i = 0; i < tracks.length; i++) {
    if (!matchedByIndex[i]) retryIndices.push(i);
  }
  for (const i of retryIndices) {
    const spoti = tracks[i];
    try {
      const title = cleanSpotifyTrackTitle(spoti.title);
      const primary = primaryArtist(spoti.artist);
      const cleanTitleForCache = cleanSpotifyTrackTitle(spoti.title);
      const cacheKey = `v3:::${cleanArtist(spoti.artist).toLowerCase()}:::${cleanTitleForCache.toLowerCase()}:::${String(spoti.album || "").toLowerCase()}:::${spoti.durationSec || 0}`;
      const queries = Array.from(new Set([
        `${primary} ${title}`.trim(),
        title,
        `${cleanArtist(spoti.artist)} ${title}`.trim(),
      ].filter(Boolean)));
      let candidates: Track[] = [];
      for (const q of queries) {
        const found = await libraryController.searchTracks(q);
        if (Array.isArray(found) && found.length > 0) {
          candidates = mergeById([...candidates, ...found]);
        }
        if (candidates.length >= 24) break;
      }
      const best = getBestFitSong(candidates, spoti, { relaxed: true });
      if (best) {
        const matched = {
          ...best,
          title: spoti.title || best.title,
          artist: spoti.artist || best.artist,
          artists: best.artists?.length ? best.artists : spoti.artist.split(/,\s*|\s*&\s*|\s+feat\.?\s+|\s+ft\.?\s+/i).filter(Boolean).map((name) => ({ id: "", name: name.trim() })),
          album: spoti.album || best.album,
          durationSec: spoti.durationSec || best.durationSec,
          artworkUrl: spoti.artworkUrl || best.artworkUrl,
        };
        matchedByIndex[i] = matched;
        saveLookupCacheEntry(cacheKey, matched);
        matchedCount++;
      }
    } catch (error) {
      logInternalWarn("matchSpotifyTracksToYouTube retry failed", {
        track: spoti.title,
        artist: spoti.artist,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (let i = 0; i < tracks.length; i++) {
    if (!matchedByIndex[i]) failedTracks.push(tracks[i]);
  }

  const matchedTracks = matchedByIndex.filter((t): t is Track => Boolean(t));
  logInternalInfo("matchSpotifyTracksToYouTube completed", {
    total,
    matchedCount: matchedTracks.length,
    failedCount: failedTracks.length,
  });

  return { matchedTracks, failedTracks };
}
