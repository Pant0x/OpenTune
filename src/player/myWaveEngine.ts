import type { LibraryController, LibraryState } from "./LibraryController";
import type { SearchController } from "./SearchController";
import type { Track } from "../datasource/types";
import { getPlayHistory } from "./playHistory";

function getMergedRecentTracks(libraryState: LibraryState): Track[] {
  const localRecent = getPlayHistory().map((entry) => entry.track);
  const libraryRecent = libraryState.library?.recentlyPlayed ?? [];
  const merged: Track[] = [];
  const seen = new Set<string>();
  for (const track of [...localRecent, ...libraryRecent]) {
    if (!track?.id || seen.has(track.id)) continue;
    seen.add(track.id);
    merged.push(track);
  }
  return merged;
}

function readBlockedArtists(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem("amber_blocked_artists");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

const WAVE_CACHE_KEY = "opentune_my_wave_v1";
const WAVE_CACHE_TTL_MS = 30 * 60_000;

interface WaveCacheEntry {
  tracks: Track[];
  seedKey: string;
  updatedAt: number;
}

function normalizeText(value?: string): string {
  return (value || "")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, " ")
    .trim();
}

function primaryArtistOf(artist?: string): string {
  if (!artist) return "";
  return artist.split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b/i)[0].trim().toLowerCase();
}

function trackFingerprint(track: Track): string {
  return `${normalizeText(track.title)}::${primaryArtistOf(track.artist)}`;
}

/**
 * Interleaves tracks so listeners get variety without consecutive repeats from the same artist.
 */
export function mixTracksByArtistDiversity(
  scored: Array<{ track: Track; score: number }>,
  limit = 40,
): Track[] {
  const sorted = [...scored].sort((a, b) => b.score - a.score);
  const result: Track[] = [];
  const remaining = [...sorted];

  while (remaining.length > 0 && result.length < limit) {
    const recentArtists = result.slice(-2).map((t) => primaryArtistOf(t.artist));
    let pickedIndex = remaining.findIndex((item) => {
      const pa = primaryArtistOf(item.track.artist);
      return !pa || !recentArtists.includes(pa);
    });
    if (pickedIndex === -1) pickedIndex = 0;
    result.push(remaining.splice(pickedIndex, 1)[0].track);
  }
  return result;
}

/**
 * Builds an instant local My Wave mix from liked songs, play history, and followed artists.
 */
export function buildLocalWaveTracks(
  libraryState: LibraryState,
  extraCandidates: Track[] = [],
  blockedOverride?: string[],
): Track[] {
  const blockedSet = new Set(
    (blockedOverride ?? readBlockedArtists()).map((name: string) => name.trim().toLowerCase()),
  );
  const isBlocked = (track: Track): boolean => {
    const primary = primaryArtistOf(track.artist);
    return Boolean(primary && blockedSet.has(primary));
  };

  const artistAffinity = new Map<string, number>();
  const bumpArtist = (name: string | undefined, weight: number) => {
    const key = primaryArtistOf(name);
    if (!key) return;
    artistAffinity.set(key, (artistAffinity.get(key) ?? 0) + weight);
  };

  const liked = libraryState.library?.likedSongs ?? [];
  const recent = getMergedRecentTracks(libraryState);
  const followedArtists = libraryState.library?.artists ?? [];

  for (const a of followedArtists) bumpArtist(a.name, 4.0);
  liked.slice(0, 60).forEach((t, idx) => bumpArtist(t.artist, Math.max(1.5, 3.5 - idx * 0.03)));
  recent.slice(0, 50).forEach((t, idx) => bumpArtist(t.artist, Math.max(1.2, 3.8 - idx * 0.05)));

  const seenIds = new Set<string>();
  const seenFingerprints = new Set<string>();
  const scored: Array<{ track: Track; score: number }> = [];

  const pushCandidate = (track: Track, baseScore: number) => {
    if (!track?.id || !track.title || isBlocked(track)) return;
    const fp = trackFingerprint(track);
    if (seenIds.has(track.id) || (fp !== "::" && seenFingerprints.has(fp))) return;
    seenIds.add(track.id);
    if (fp !== "::") seenFingerprints.add(fp);

    const affinity = artistAffinity.get(primaryArtistOf(track.artist)) ?? 0;
    scored.push({ track, score: baseScore + affinity * 0.45 });
  };

  // Extra related/trending tracks get balanced against user's favorites so Wave feels fresh yet familiar
  extraCandidates.forEach((t, idx) => pushCandidate(t, 5.4 - idx * 0.04));
  liked.slice(0, 40).forEach((t, idx) => pushCandidate(t, 5.2 - idx * 0.05));
  recent.slice(0, 30).forEach((t, idx) => pushCandidate(t, 4.6 - idx * 0.05));

  return mixTracksByArtistDiversity(scored, 36);
}

function computeSeedKey(libraryState: LibraryState): string {
  const likedIds = (libraryState.library?.likedSongs ?? []).slice(0, 5).map((t) => t.id).join(",");
  const recentIds = getMergedRecentTracks(libraryState).slice(0, 6).map((t) => t.id).join(",");
  const artistNames = (libraryState.library?.artists ?? []).slice(0, 5).map((a) => a.name).join(",");
  return `${likedIds}|${recentIds}|${artistNames}`;
}

export function getCachedWaveTracks(): Track[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(WAVE_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as WaveCacheEntry;
    if (!Array.isArray(parsed?.tracks) || parsed.tracks.length === 0) return [];
    if (Date.now() - parsed.updatedAt > WAVE_CACHE_TTL_MS) return parsed.tracks;
    return parsed.tracks;
  } catch {
    return [];
  }
}

function saveWaveCache(tracks: Track[], seedKey: string): void {
  if (typeof localStorage === "undefined" || tracks.length === 0) return;
  try {
    const entry: WaveCacheEntry = { tracks: tracks.slice(0, 40), seedKey, updatedAt: Date.now() };
    localStorage.setItem(WAVE_CACHE_KEY, JSON.stringify(entry));
  } catch {}
}

/**
 * Fetches related discoveries for the listener's top seed tracks & artists in parallel,
 * merges with local tastes, caches in localStorage, and returns the personalized Wave queue.
 */
export async function buildPersonalizedWave(
  libraryState: LibraryState,
  libraryController: LibraryController,
  searchController: SearchController,
  fallbackTracks: Track[] = [],
  forceRefresh = false,
): Promise<Track[]> {
  const seedKey = computeSeedKey(libraryState);
  if (!forceRefresh && typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(WAVE_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as WaveCacheEntry;
        if (
          Array.isArray(parsed?.tracks) &&
          parsed.tracks.length >= 12 &&
          parsed.seedKey === seedKey &&
          Date.now() - parsed.updatedAt < WAVE_CACHE_TTL_MS
        ) {
          return parsed.tracks;
        }
      }
    } catch {}
  }

  const liked = libraryState.library?.likedSongs ?? [];
  const recent = getMergedRecentTracks(libraryState);
  const artists = libraryState.library?.artists ?? [];

  const seedPool: Track[] = [];
  const seenSeedArtists = new Set<string>();
  for (const t of [...recent.slice(0, 4), ...liked.slice(0, 4), ...recent.slice(4), ...liked.slice(4)]) {
    if (!t?.id || t.source === "local") continue;
    const pa = primaryArtistOf(t.artist);
    if (pa && seenSeedArtists.has(pa)) continue;
    if (pa) seenSeedArtists.add(pa);
    seedPool.push(t);
    if (seedPool.length >= 4) break;
  }

  const recentArtistsRanked: string[] = [];
  const seenRecentArtists = new Set<string>();
  for (const t of [...recent.slice(0, 20), ...liked.slice(0, 20)]) {
    const firstArtist = t.artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]?.trim();
    if (!firstArtist) continue;
    const key = firstArtist.toLowerCase();
    if (seenRecentArtists.has(key) || seenSeedArtists.has(key)) continue;
    seenRecentArtists.add(key);
    recentArtistsRanked.push(firstArtist);
  }

  const artistSeedNames = [
    ...artists
      .map((a) => a.name)
      .filter((name) => name && !seenSeedArtists.has(name.toLowerCase())),
    ...recentArtistsRanked,
  ].slice(0, 3);

  const discoveryPromises: Array<Promise<Track[]>> = [];

  for (const seedTrack of seedPool) {
    discoveryPromises.push(
      Promise.race([
        libraryController
          .getRelated(seedTrack)
          .then((shelves) => shelves.flatMap((shelf) => shelf.tracks ?? []))
          .catch(() => [] as Track[]),
        new Promise<Track[]>((resolve) => setTimeout(() => resolve([]), 4500)),
      ]),
    );
  }

  for (const artistName of artistSeedNames) {
    discoveryPromises.push(
      Promise.race([
        searchController
          .searchCategory(`${artistName} top songs`, "song")
          .then((res) => res.tracks.slice(0, 8))
          .catch(() => []),
        new Promise<Track[]>((resolve) => setTimeout(() => resolve([]), 4500)),
      ]),
    );
  }

  const resolvedLists = await Promise.all(discoveryPromises);
  const discovered = [...resolvedLists.flat(), ...fallbackTracks];
  const waveTracks = buildLocalWaveTracks(libraryState, discovered);
  saveWaveCache(waveTracks, seedKey);
  return waveTracks;
}
