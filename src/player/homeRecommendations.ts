import type { Album, LibrarySnapshot, Track } from "../datasource/types";
import { getVideoArtworkFallback } from "../datasource/youtube/artwork";

const BLOCKED_ARTISTS_KEY = "amber_blocked_artists";

export function extractPrimaryArtist(artist: string): string {
  return artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]?.trim() ?? "";
}

export function normalizeTextKey(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
}

/**
 * YouTube video uploads often expose the auto-generated "Artist - Topic" channel name.
 * History may carry it; strip it so search queries use the real artist name.
 */
export function cleanArtistName(artist: string | undefined): string {
  return (artist ?? "").replace(/\s+-\s+topic\s*$/i, "").trim();
}

export function isValidRecommendedArtistName(artist: string | undefined): boolean {
  const clean = (artist ?? "").trim();
  if (!clean) return false;
  if (/^(unknown artist|various artists|topic|auto-generated|soundcloud)$/i.test(clean)) return false;
  if (/\s-\s*topic$/i.test(clean)) return false;
  if (/\.(com|net|org|ru|tv|gg)|ΓÖ¬|ΓÖ½/i.test(clean)) return false;
  return true;
}

/**
 * Strict artist verification for search results: the returned track/album must actually
 * belong to the queried artist (or its primary credit), never a random title match.
 */
export function artistMatchesTarget(returnedArtist: string | undefined, targetArtist: string): boolean {
  const returned = cleanArtistName(returnedArtist);
  const target = cleanArtistName(targetArtist);
  const retNorm = normalizeTextKey(returned);
  const tgtNorm = normalizeTextKey(target);
  if (!retNorm || !tgtNorm) return false;
  if (retNorm === tgtNorm) return true;
  const retPrimary = normalizeTextKey(extractPrimaryArtist(returned));
  const tgtPrimary = normalizeTextKey(extractPrimaryArtist(target));
  if (!retPrimary) return false;
  return retPrimary === tgtNorm || (tgtPrimary.length > 0 && retPrimary === tgtPrimary);
}

export function trackIdentityKey(track: { title?: string; artist?: string }): string {
  return `${normalizeTextKey(track.title)}::${normalizeTextKey(cleanArtistName(extractPrimaryArtist(track.artist ?? "")))}`;
}

const JUNK_TRACK_TITLE_PATTERN = new RegExp(
  [
    "top hits",
    "playlist",
    "compilation",
    "full album",
    "\\d+\\s*hours?",
    "best .* songs",
    "trending songs",
    "new single",
    "free download",
    "type beat",
    "karaoke",
    "instrumental cover",
    "horoscope",
    "tarot",
    "zodiac",
    "meditation",
    "sleep sounds?",
    "leak",
    "unreleased",
    "snippet",
    "white noise",
    "rain sounds?",
    "binaural",
    "asmr",
    "8d audio",
    "nightcore",
    "sped up",
    "speed up",
    "slowed",
    "reverb",
    "reaction",
    "interview",
    "podcast",
    "tutorial",
    "ringtone",
    "prank",
  ].join("|"),
  "i",
);

const JUNK_COLLECTION_TITLE_PATTERN =
  /\b(top\s*\d+|top hits|compilation|playlist|nonstop|jukebox|mashup|best of|greatest hits|hindi romantic|romantic songs|love songs|party songs|study music|sleep music|meditation|lofi mix|hits|horoscope|tarot|zodiac)\b/i;

/**
 * Clean music-only track filter (no videos, podcasts, compilations or long mixes).
 */
export function isCleanMusicTrack(track: Track | null | undefined): boolean {
  if (!track?.id || !track.title) return false;
  if (typeof track.durationSec === "number" && track.durationSec > 540) return false;
  if (JUNK_TRACK_TITLE_PATTERN.test(track.title)) return false;
  if (/\*\*/.test(track.title)) return false;
  return true;
}

export function hasUsableArtwork(track: { id?: string; artworkUrl?: string }): boolean {
  if (track.artworkUrl?.trim()) return true;
  return Boolean(track.id && getVideoArtworkFallback(track.id));
}

export function readBlockedArtists(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(BLOCKED_ARTISTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function normalizeBlockedArtistSet(names: Iterable<string>): Set<string> {
  const set = new Set<string>();
  for (const name of names) {
    const clean = name.trim().toLowerCase();
    if (!clean) continue;
    set.add(clean);
    const primary = extractPrimaryArtist(clean);
    if (primary) set.add(primary);
  }
  return set;
}

export function isBlockedArtist(artist: string | undefined, blockedArtists?: ReadonlySet<string>): boolean {
  if (!blockedArtists || blockedArtists.size === 0) return false;
  const clean = cleanArtistName(artist).toLowerCase();
  if (!clean) return false;
  if (blockedArtists.has(clean)) return true;
  const primary = extractPrimaryArtist(clean);
  return Boolean(primary && blockedArtists.has(primary));
}

/**
 * A track is eligible for "For you" when it is a real, clean, playable song with
 * trustworthy artist metadata and usable artwork (no "Unknown artist" placeholder cards).
 */
export function isEligibleForYouTrack(
  track: Track | null | undefined,
  blockedArtists?: ReadonlySet<string>,
): track is Track {
  if (!track?.id || !isCleanMusicTrack(track)) return false;
  if (track.source === "local") return false;
  if (!isValidRecommendedArtistName(track.artist)) return false;
  if (!hasUsableArtwork(track)) return false;
  if (isBlockedArtist(track.artist, blockedArtists)) return false;
  return true;
}

export function isEligibleForYouAlbum(
  album: Album | null | undefined,
  blockedArtists?: ReadonlySet<string>,
): album is Album {
  if (!album?.id || !album.title?.trim()) return false;
  if (JUNK_COLLECTION_TITLE_PATTERN.test(album.title)) return false;
  if (/^(various artists|various)$/i.test((album.artist ?? "").trim())) return false;
  if (!isValidRecommendedArtistName(album.artist)) return false;
  if (!album.artworkUrl?.trim()) return false;
  if (isBlockedArtist(album.artist, blockedArtists)) return false;
  return true;
}

export interface ListeningProfile {
  topArtists: string[];
  /** Unique artists ordered strictly by how recently the listener played them. */
  recentArtists: string[];
  recentNonLocalTracks: Track[];
  knownTrackIds: Set<string>;
  knownTrackKeys: Set<string>;
  albumListenCounts: Map<string, number>;
  tasteSeedKey: string;
}

export interface HistoryEntryLike {
  track: Track;
  playedAt?: number;
}

/**
 * Builds the listening profile that drives Home recommendations.
 *
 * `recentArtists` is newest-first so playing a brand new artist immediately promotes that
 * artist to the front of "For you" and "Albums for you". `tasteSeedKey` includes the newest
 * tracks and artists, so the Home feed refreshes as soon as a different song/artist is played
 * (instead of waiting for it to overtake an all-time top-5 list).
 */
export function computeListeningProfile(
  historyEntries: ReadonlyArray<HistoryEntryLike>,
  libraryState: Pick<{ library: LibrarySnapshot | null }, "library">,
): ListeningProfile {
  const artistScores = new Map<string, { displayName: string; score: number }>();
  const bumpArtist = (rawArtist: string | undefined, weight: number) => {
    const clean = cleanArtistName(extractPrimaryArtist(rawArtist ?? ""));
    if (!clean || !isValidRecommendedArtistName(clean)) return;
    const key = clean.toLowerCase();
    const existing = artistScores.get(key);
    if (existing) {
      existing.score += weight;
    } else {
      artistScores.set(key, { displayName: clean, score: weight });
    }
  };

  const historyTracks = historyEntries
    .map((entry) => entry?.track)
    .filter((track): track is Track => Boolean(track?.id));
  const likedSongs = libraryState.library?.likedSongs ?? [];
  const ytRecent = libraryState.library?.recentlyPlayed ?? [];
  const followedArtists = libraryState.library?.artists ?? [];

  // Recent listening order (newest first). Followed artists are only a cold-start fallback.
  const recentArtists: string[] = [];
  const seenRecentArtists = new Set<string>();
  const pushRecentArtist = (rawArtist: string | undefined) => {
    const clean = cleanArtistName(extractPrimaryArtist(rawArtist ?? ""));
    if (!clean || !isValidRecommendedArtistName(clean)) return;
    const key = clean.toLowerCase();
    if (seenRecentArtists.has(key)) return;
    seenRecentArtists.add(key);
    recentArtists.push(clean);
  };
  for (const track of historyTracks) {
    if (recentArtists.length >= 8) break;
    pushRecentArtist(track.artist);
  }
  if (recentArtists.length === 0) {
    for (const track of ytRecent) {
      if (recentArtists.length >= 8) break;
      pushRecentArtist(track.artist);
    }
  }
  if (recentArtists.length === 0) {
    for (const artist of followedArtists) {
      if (recentArtists.length >= 8) break;
      pushRecentArtist(artist.name);
    }
  }

  // Weighted taste ranking: the newest plays dominate, older plays decay quickly.
  historyTracks.slice(0, 80).forEach((track, idx) =>
    bumpArtist(track.artist, Math.max(0.45, 7.5 * Math.pow(0.86, idx))),
  );
  ytRecent.slice(0, 40).forEach((track, idx) =>
    bumpArtist(track.artist, Math.max(0.4, 3.0 * Math.pow(0.94, idx))),
  );
  likedSongs.slice(0, 60).forEach((track, idx) =>
    bumpArtist(track.artist, Math.max(0.35, 1.4 * Math.pow(0.97, idx))),
  );
  followedArtists.slice(0, 30).forEach((artist) => bumpArtist(artist.name, 1.8));

  const rankedArtists = Array.from(artistScores.entries()).sort((a, b) => b[1].score - a[1].score);
  const topArtists = rankedArtists.slice(0, 6).map(([, value]) => value.displayName);

  const knownTrackIds = new Set<string>();
  const knownTrackKeys = new Set<string>();
  const albumSongSets = new Map<string, Set<string>>();

  for (const track of [...historyTracks, ...likedSongs, ...ytRecent]) {
    if (!track?.id) continue;
    knownTrackIds.add(track.id);
    const key = trackIdentityKey(track);
    if (key !== "::") knownTrackKeys.add(key);
    const albKey = normalizeTextKey(track.album);
    if (albKey && albKey.length >= 2) {
      let songSet = albumSongSets.get(albKey);
      if (!songSet) {
        songSet = new Set<string>();
        albumSongSets.set(albKey, songSet);
      }
      songSet.add(key !== "::" ? key : track.id);
    }
  }

  const albumListenCounts = new Map<string, number>();
  for (const [albKey, songSet] of albumSongSets.entries()) {
    albumListenCounts.set(albKey, songSet.size);
  }

  const recentNonLocalTracks: Track[] = [];
  const seenTrackIds = new Set<string>();
  for (const track of [...historyTracks, ...ytRecent, ...likedSongs]) {
    if (!track?.id || track.source === "local" || seenTrackIds.has(track.id)) continue;
    seenTrackIds.add(track.id);
    recentNonLocalTracks.push(track);
    if (recentNonLocalTracks.length >= 20) break;
  }

  const latestTracks = recentNonLocalTracks.slice(0, 3);
  const trackSeed = latestTracks.map((track) => track.id).join(",");
  const titleSeed = latestTracks
    .slice(0, 2)
    .map((track) => normalizeTextKey(track.title))
    .join(",");
  const recentArtistSeed = recentArtists.slice(0, 4).map((name) => name.toLowerCase()).join(",");
  const topArtistSeed = topArtists.slice(0, 4).map((name) => name.toLowerCase()).join(",");
  const tasteSeedKey = [
    recentArtistSeed,
    trackSeed,
    titleSeed,
    topArtistSeed,
    likedSongs.length,
    followedArtists.length,
  ].join("|");

  return {
    topArtists,
    recentArtists,
    recentNonLocalTracks,
    knownTrackIds,
    knownTrackKeys,
    albumListenCounts,
    tasteSeedKey,
  };
}

/**
 * Picks "outside" artists similar to what the listener is playing from Queue/related
 * candidates. Candidates are inspected in bucket order (newest queue first).
 */
export function pickSimilarArtists(
  trackBuckets: ReadonlyArray<ReadonlyArray<Track>>,
  excludeArtists: Iterable<string>,
  limit = 4,
): string[] {
  const excluded = new Set<string>();
  for (const name of excludeArtists) {
    const norm = normalizeTextKey(name);
    if (norm) excluded.add(norm);
    const primary = normalizeTextKey(cleanArtistName(extractPrimaryArtist(name)));
    if (primary) excluded.add(primary);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const bucket of trackBuckets) {
    for (const track of bucket) {
      if (!isValidRecommendedArtistName(track.artist)) continue;
      const display = cleanArtistName(extractPrimaryArtist(track.artist ?? ""));
      const key = normalizeTextKey(display);
      if (!key || key.length < 2 || excluded.has(key) || seen.has(key)) continue;
      if (excluded.has(normalizeTextKey(track.artist))) continue;
      seen.add(key);
      out.push(display);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Deterministic shuffle so a given taste seed stays stable while still varying like Queue. */
export function shuffleBySeed<T>(items: ReadonlyArray<T>, seed: string): T[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const rand = () => {
    hash += 0x6d2b79f5;
    let t = hash;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function roundRobinStream<T>(buckets: ReadonlyArray<ReadonlyArray<T>>, perBucketCap: number): T[] {
  const capped = buckets.map((bucket) => bucket.slice(0, perBucketCap));
  const maxLen = capped.reduce((max, bucket) => Math.max(max, bucket.length), 0);
  const stream: T[] = [];
  for (let round = 0; round < maxLen; round += 1) {
    for (const bucket of capped) {
      if (bucket[round] !== undefined) stream.push(bucket[round]);
    }
  }
  return stream;
}

export interface TrackSelectionOptions {
  limit?: number;
  perArtistLimit?: number;
  relaxedPerArtistLimit?: number;
  excludeIds?: ReadonlySet<string>;
  excludeKeys?: ReadonlySet<string>;
  blockedArtists?: ReadonlySet<string>;
}

/**
 * Queue-style For you selection.
 *
 * Buckets are interleaved round-robin, then filtered for clean metadata, artwork, already
 * known/played tracks, blocked artists, per-artist caps and back-to-back artist repeats.
 */
export function selectDiverseTracks(
  buckets: ReadonlyArray<ReadonlyArray<Track>>,
  options: TrackSelectionOptions = {},
): Track[] {
  const limit = options.limit ?? 24;
  const perArtistLimit = Math.max(1, options.perArtistLimit ?? 3);
  const relaxedCap = Math.max(perArtistLimit + 1, options.relaxedPerArtistLimit ?? perArtistLimit + 3);
  const excludeIds = options.excludeIds ?? new Set<string>();
  const excludeKeys = options.excludeKeys ?? new Set<string>();

  const eligibleBuckets = buckets.map((bucket) =>
    bucket
      .filter((track) => isEligibleForYouTrack(track, options.blockedArtists))
      .filter((track) => !excludeIds.has(track.id))
      .filter((track) => {
        const key = trackIdentityKey(track);
        return key === "::" || !excludeKeys.has(key);
      }),
  );
  const stream = roundRobinStream(eligibleBuckets, Math.max(limit * 3, 48));

  const pickedIds = new Set<string>();
  const pickedKeys = new Set<string>();
  const artistCounts = new Map<string, number>();
  const out: Track[] = [];

  const pickPass = (cap: number) => {
    const pending = stream.filter((track) => {
      if (pickedIds.has(track.id)) return false;
      const key = trackIdentityKey(track);
      return key === "::" || !pickedKeys.has(key);
    });

    while (pending.length > 0 && out.length < limit) {
      const lastArtists = new Set(
        out.slice(-2).map((track) => normalizeTextKey(cleanArtistName(extractPrimaryArtist(track.artist ?? "")))),
      );
      let relaxedIdx = -1;
      let pickIdx = -1;

      for (let i = 0; i < pending.length; i += 1) {
        const candidate = pending[i];
        if (pickedIds.has(candidate.id)) {
          pending.splice(i, 1);
          i -= 1;
          continue;
        }
        const key = trackIdentityKey(candidate);
        if (key !== "::" && pickedKeys.has(key)) {
          pending.splice(i, 1);
          i -= 1;
          continue;
        }
        const artistKey = normalizeTextKey(cleanArtistName(extractPrimaryArtist(candidate.artist ?? "")));
        if ((artistCounts.get(artistKey) ?? 0) >= cap) continue;
        if (relaxedIdx === -1) relaxedIdx = i;
        if (!lastArtists.has(artistKey)) {
          pickIdx = i;
          break;
        }
      }

      if (pickIdx === -1) pickIdx = relaxedIdx;
      if (pickIdx === -1) break;

      const [chosen] = pending.splice(pickIdx, 1);
      const chosenKey = trackIdentityKey(chosen);
      const artistKey = normalizeTextKey(cleanArtistName(extractPrimaryArtist(chosen.artist ?? "")));
      pickedIds.add(chosen.id);
      if (chosenKey !== "::") pickedKeys.add(chosenKey);
      artistCounts.set(artistKey, (artistCounts.get(artistKey) ?? 0) + 1);
      out.push(chosen);
    }
  };

  pickPass(perArtistLimit);
  if (out.length < Math.min(limit, 12)) {
    pickPass(relaxedCap);
  }
  return out;
}

export interface AlbumSelectionOptions {
  limit?: number;
  perArtistLimit?: number;
  maxListenedSongs?: number;
  excludeIds?: ReadonlySet<string>;
  albumListenCounts?: ReadonlyMap<string, number>;
  blockedArtists?: ReadonlySet<string>;
}

/**
 * Queue-style Albums for you selection: interleaves album buckets (latest artist first,
 * then similar artists from Queue/related) and drops albums the listener already knows well.
 */
export function selectDiverseAlbums(
  buckets: ReadonlyArray<ReadonlyArray<Album>>,
  options: AlbumSelectionOptions = {},
): Album[] {
  const limit = options.limit ?? 18;
  const perArtistLimit = Math.max(1, options.perArtistLimit ?? 2);
  const maxListenedSongs = options.maxListenedSongs ?? 3;
  const excludeIds = options.excludeIds ?? new Set<string>();
  const albumListenCounts = options.albumListenCounts ?? new Map<string, number>();

  const eligibleBuckets = buckets.map((bucket) =>
    bucket.filter((album) => {
      if (!isEligibleForYouAlbum(album, options.blockedArtists)) return false;
      if (excludeIds.has(album.id)) return false;
      const listened = albumListenCounts.get(normalizeTextKey(album.title)) ?? 0;
      return listened <= maxListenedSongs;
    }),
  );
  const stream = roundRobinStream(eligibleBuckets, Math.max(limit * 2, 36));

  const pickedIds = new Set<string>();
  const pickedKeys = new Set<string>();
  const artistCounts = new Map<string, number>();
  const out: Album[] = [];

  for (const album of stream) {
    if (out.length >= limit) break;
    const key = `${normalizeTextKey(album.title)}::${normalizeTextKey(cleanArtistName(extractPrimaryArtist(album.artist ?? "")))}`;
    if (pickedIds.has(album.id) || pickedKeys.has(key)) continue;
    const artistKey = normalizeTextKey(cleanArtistName(extractPrimaryArtist(album.artist ?? "")));
    if ((artistCounts.get(artistKey) ?? 0) >= perArtistLimit) continue;
    pickedIds.add(album.id);
    pickedKeys.add(key);
    artistCounts.set(artistKey, (artistCounts.get(artistKey) ?? 0) + 1);
    out.push(album);
  }
  return out;
}

/**
 * Picks the newest non-local tracks that can actually seed the Queue radio (getUpNext).
 * YouTube video ids are preferred because SoundCloud/Spotify seeds have to be matched via
 * search first; those are still used when no YouTube seed exists.
 */
export function pickSeedTracks(tracks: ReadonlyArray<Track>, limit = 2): Track[] {
  const youtubeSeeds: Track[] = [];
  const otherSeeds: Track[] = [];
  for (const track of tracks) {
    if (!track?.id || !track.title || track.source === "local") continue;
    if (track.source === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(track.id)) {
      youtubeSeeds.push(track);
    } else if (track.source === "soundcloud" || track.source === "spotify") {
      otherSeeds.push(track);
    }
  }
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const track of [...youtubeSeeds, ...otherSeeds]) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= limit) break;
  }
  return out;
}

/** Deduplicates artist names while keeping the supplied priority order. */
export function uniqueArtistNames(names: Iterable<string>, limit = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const clean = cleanArtistName(raw);
    if (!isValidRecommendedArtistName(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}
