/**
 * Multi-source catalog merge, deduplication, and Liner-style relevance ranking
 * across YouTube Music, SoundCloud, and Spotify catalog results.
 */

import type { SoundCloudSearchHit } from "../services/SoundCloudService";
import type {
  SpotifyCatalogSearchResult,
  SpotifyCatalogTrack,
} from "../services/SpotifyService";
import type { SearchResults, Track } from "./types";

const VERSION_TAG_RE =
  /\b(?:remix|slowed|sped\s*up|speed\s*up|reverb|nightcore|edit|flip|mix|mashup|bootleg|prod\.?|type\s*beat|instrumental|cover|live|acoustic|unreleased|demo|leak|deluxe)\b/gi;
const NOISE_BRACKET_RE = /[[({][^)\]}]*[)\]}]/g;
const NON_ALNUM_RE = /[^\p{L}\p{N}\s]/gu;
const EXPLICIT_QUERY_TOKEN_RE = /\b(?:remix|slowed|sped|speed|reverb|nightcore|live|acoustic|instrumental|demo|unreleased|leak|cover|edit)\b/i;

function normalizeText(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(NON_ALNUM_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(raw: string): string[] {
  const norm = normalizeText(raw);
  return norm ? norm.split(" ").filter(Boolean) : [];
}

function cleanTrackTitleForCompare(rawTitle: string): string {
  let title = rawTitle.normalize("NFKC");
  // Strip uploader dash prefixes like "Yeat - SMDP" -> wait: keep both halves matchable if needed
  title = title.replace(NOISE_BRACKET_RE, " ");
  title = title.replace(/\b(?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics|audio|hd|hq|4k)\b/gi, " ");
  return normalizeText(title);
}

function splitDashTitle(rawTitle: string): { left: string; right: string } | null {
  const match = rawTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!match) return null;
  return { left: match[1].trim(), right: match[2].trim() };
}

function extractVersionTags(rawTitle: string): string[] {
  const tags = rawTitle.toLowerCase().match(VERSION_TAG_RE) ?? [];
  return [...new Set(tags.map((t) => t.replace(/\s+/g, " ").trim()))].sort();
}

function cleanWords(rawTitle: string): string[] {
  return cleanTrackTitleForCompare(rawTitle)
    .split(" ")
    .filter((w) => w.length > 1);
}

function tokenCoverage(sourceTokens: string[], targetTokens: string[]): number {
  if (sourceTokens.length === 0) return 0;
  let hits = 0;
  for (const tok of sourceTokens) {
    if (targetTokens.includes(tok)) hits += 1;
  }
  return hits / sourceTokens.length;
}

function hasVersionMismatch(query: string, trackTitle: string): boolean {
  const queryTags = extractVersionTags(query);
  const trackTags = extractVersionTags(trackTitle);
  if (trackTags.length === 0) return false;
  return trackTags.some((tag) => !queryTags.includes(tag) && !EXPLICIT_QUERY_TOKEN_RE.test(query));
}

function hasQueryNoisePenalty(query: string, trackTitle: string): boolean {
  const qSet = new Set(tokenize(query));
  for (const tag of extractVersionTags(trackTitle)) {
    if (!qSet.has(tag)) return true;
  }
  return false;
}

export function scoreRelevanceTrack(query: string, track: Track, rankIndex: number): number {
  const qTokens = tokenize(query);
  const combinedTarget = tokenize(`${track.title} ${track.artist}`);
  const qCoverage = qTokens.length === 0 ? 1 : tokenCoverage(qTokens, combinedTarget);
  const titleMatch = tokenCoverage(cleanWords(track.title), tokenize(query));
  const rankBoost = 1 / (1 + Math.max(0, rankIndex) / 5);

  let base = 0.55 * qCoverage + 0.25 * titleMatch + 0.20 * rankBoost;
  if (hasVersionMismatch(query, track.title)) base *= 0.5;
  else if (hasQueryNoisePenalty(query, track.title)) base *= 0.7;
  return base;
}

function hasAtLeastOneQueryToken(query: string, track: Track): boolean {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return true;
  const haystack = new Set(tokenize(`${track.title} ${track.artist}`));
  return qTokens.some((t) => haystack.has(t));
}

function stringSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    const shorter = Math.min(a.length, b.length);
    const longer = Math.max(a.length, b.length);
    return shorter / Math.max(1, longer);
  }
  const aSet = new Set(a.split(" ").filter(Boolean));
  const bSet = new Set(b.split(" ").filter(Boolean));
  if (aSet.size === 0 || bSet.size === 0) return 0;
  let overlap = 0;
  for (const tok of aSet) {
    if (bSet.has(tok)) overlap += 1;
  }
  return overlap / Math.max(aSet.size, bSet.size);
}

function artistsOverlap(a: Track, b: Track, extraArtistA?: string): boolean {
  const candidatesA = [
    a.artist,
    ...(a.artists?.map((x) => x.name) ?? []),
    extraArtistA ?? "",
    splitDashTitle(a.title)?.left ?? "",
    splitDashTitle(a.title)?.right ?? "",
  ]
    .map(normalizeText)
    .filter(Boolean);

  const candidatesB = [
    b.artist,
    ...(b.artists?.map((x) => x.name) ?? []),
    splitDashTitle(b.title)?.left ?? "",
    splitDashTitle(b.title)?.right ?? "",
  ]
    .map(normalizeText)
    .filter(Boolean);

  for (const ca of candidatesA) {
    for (const cb of candidatesB) {
      if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
    }
  }
  return false;
}

export function isSameRecording(a: Track, b: Track, extraArtistA?: string): boolean {
  if (Boolean(a.isVideo) !== Boolean(b.isVideo)) return false;
  const tagsA = extractVersionTags(a.title);
  const tagsB = extractVersionTags(b.title);
  if (tagsA.join(",") !== tagsB.join(",")) return false;

  const titlesA = [
    cleanTrackTitleForCompare(a.title),
    splitDashTitle(a.title)?.right ? cleanTrackTitleForCompare(splitDashTitle(a.title)!.right) : "",
    splitDashTitle(a.title)?.left ? cleanTrackTitleForCompare(splitDashTitle(a.title)!.left) : "",
  ].filter(Boolean);
  const titlesB = [
    cleanTrackTitleForCompare(b.title),
    splitDashTitle(b.title)?.right ? cleanTrackTitleForCompare(splitDashTitle(b.title)!.right) : "",
    splitDashTitle(b.title)?.left ? cleanTrackTitleForCompare(splitDashTitle(b.title)!.left) : "",
  ].filter(Boolean);

  let bestTitleSim = 0;
  for (const ta of titlesA) {
    for (const tb of titlesB) {
      bestTitleSim = Math.max(bestTitleSim, stringSimilarity(ta, tb));
    }
  }
  if (bestTitleSim < 0.85) return false;

  const durationDelta =
    a.durationSec && b.durationSec ? Math.abs(a.durationSec - b.durationSec) : undefined;
  if (durationDelta !== undefined && durationDelta > 10) return false;

  const sameArtist = artistsOverlap(a, b, extraArtistA);
  if (sameArtist) return true;
  if (a.source === "soundcloud" || b.source === "soundcloud") return false;
  return bestTitleSim >= 0.92 && (titlesA[0]?.length ?? 0) >= 4 && durationDelta !== undefined && durationDelta <= 2;
}

function scoreSoundCloudHit(query: string, hit: SoundCloudSearchHit, rankIndex: number): number {
  const base = scoreRelevanceTrack(query, hit.track, rankIndex);
  const parsedArtist = splitDashTitle(hit.track.title)?.left;
  const uploaderNorm = normalizeText(hit.uploader);
  const artistSignals = [hit.publisherArtist, parsedArtist].filter((x): x is string => Boolean(x));
  const uploaderVerified =
    artistSignals.length > 0 &&
    artistSignals.every((sig) => {
      const n = normalizeText(sig);
      return Boolean(n && (n === uploaderNorm || n.includes(uploaderNorm) || uploaderNorm.includes(n)));
    });
  const boost = uploaderVerified ? 1.15 : 1;
  return base * boost + 0.01 * Math.log10((hit.plays || 0) + 1);
}

function toSpotifyTrack(sp: SpotifyCatalogTrack): Track {
  const artistRefs = sp.artist
    .split(/,\s*/)
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ id: "", name }));

  return {
    id: sp.id,
    source: "spotify",
    spotifyId: sp.spotifyId,
    title: sp.title,
    artist: sp.artist,
    artists: artistRefs.length > 0 ? artistRefs : undefined,
    album: sp.album,
    artworkUrl: sp.artworkUrl,
    durationSec: sp.durationSec,
    duration: sp.duration,
    isExplicit: sp.isExplicit,
  };
}

export function mergeMultiSourceSearch(params: {
  query: string;
  ytResults: SearchResults;
  scHits?: SoundCloudSearchHit[];
  spotifyCatalog?: SpotifyCatalogSearchResult;
}): SearchResults {
  const { query, ytResults, scHits = [], spotifyCatalog } = params;

  const scoredYt = ytResults.tracks.map((track, idx) => ({
    track,
    score: scoreRelevanceTrack(query, track, idx) + (track.isVideo ? 0 : 0.45),
  }));

  // 1. Score & deduplicate SoundCloud hits against YouTube tracks (Liner $G / XG algorithm)
  const uniqueSc: Array<{ track: Track; score: number }> = [];
  const filteredSc = scHits
    .filter((hit) => hasAtLeastOneQueryToken(query, hit.track))
    .map((hit, idx) => ({
      hit,
      score: scoreSoundCloudHit(query, hit, idx) + 0.15,
    }))
    .sort((a, b) => b.score - a.score);

  for (const item of filteredSc) {
    const matchedYt = scoredYt.find((yt) =>
      isSameRecording(item.hit.track, yt.track, item.hit.publisherArtist),
    );
    if (matchedYt) {
      matchedYt.score += 0.1;
      continue;
    }
    const alreadyInSc = uniqueSc.some((sc) =>
      isSameRecording(item.hit.track, sc.track, item.hit.publisherArtist),
    );
    if (!alreadyInSc) {
      uniqueSc.push({ track: item.hit.track, score: item.score });
    }
  }

  // Merge YT official releases -> SoundCloud -> YT video uploads in priority order
  scoredYt.sort((a, b) => {
    if (Boolean(a.track.isVideo) !== Boolean(b.track.isVideo)) {
      return a.track.isVideo ? 1 : -1;
    }
    return b.score - a.score;
  });
  const mergedTracks: Track[] = [];
  let yi = 0;
  let si = 0;
  while (yi < scoredYt.length || si < uniqueSc.length) {
    if (yi < scoredYt.length && !scoredYt[yi].track.isVideo) {
      if (si >= uniqueSc.length || scoredYt[yi].score >= uniqueSc[si].score) {
        mergedTracks.push(scoredYt[yi++].track);
      } else {
        mergedTracks.push(uniqueSc[si++].track);
      }
    } else if (si < uniqueSc.length && (yi >= scoredYt.length || uniqueSc[si].score >= scoredYt[yi].score)) {
      mergedTracks.push(uniqueSc[si++].track);
    } else {
      mergedTracks.push(scoredYt[yi++].track);
    }
  }

  // 2. Match & enrich with Spotify Catalog (tag matching YT/SC tracks with spotifyId + surface unique Spotify tracks)
  if (spotifyCatalog && spotifyCatalog.tracks.length > 0) {
    const spConverted = spotifyCatalog.tracks.map((sp) => ({
      sp,
      track: toSpotifyTrack(sp),
    }));

    for (let i = 0; i < mergedTracks.length; i += 1) {
      const candidate = mergedTracks[i];
      const match = spConverted.find((entry) => isSameRecording(candidate, entry.track));
      if (match) {
        mergedTracks[i] = {
          ...candidate,
          spotifyId: match.sp.spotifyId,
          isExplicit: candidate.isExplicit || match.sp.isExplicit,
          album: candidate.album || match.sp.album,
        };
      }
    }

    // Add up to 3 high-relevance Spotify tracks behind directly playable YouTube / SoundCloud matches
    const uniqueSpToAdd: Track[] = [];
    for (const entry of spConverted) {
      if (uniqueSpToAdd.length >= 3) break;
      if (!hasAtLeastOneQueryToken(query, entry.track)) continue;
      if (scoreRelevanceTrack(query, entry.track, 0) < 0.72) continue;
      const alreadyPresent =
        mergedTracks.some((t) => isSameRecording(t, entry.track)) ||
        uniqueSpToAdd.some((t) => isSameRecording(t, entry.track));
      if (!alreadyPresent) {
        uniqueSpToAdd.push(entry.track);
      }
    }
    if (uniqueSpToAdd.length > 0) {
      mergedTracks.push(...uniqueSpToAdd);
    }
  }

  // 3. Enrich existing YouTube Music artists/albums/playlists with Spotify high-res artwork cleanly
  const artists = [...ytResults.artists];
  if (spotifyCatalog) {
    for (const spArtist of spotifyCatalog.artists) {
      const key = normalizeText(spArtist.name);
      if (!key) continue;
      const existing = artists.find((a) => normalizeText(a.name) === key);
      if (existing && !existing.artworkUrl && spArtist.artworkUrl) {
        existing.artworkUrl = spArtist.artworkUrl;
      }
    }
  }

  const albums = [...ytResults.albums];
  if (spotifyCatalog) {
    for (const spAlbum of spotifyCatalog.albums) {
      const key = `${normalizeText(spAlbum.title)}::${normalizeText(spAlbum.artist)}`;
      const existing = albums.find(
        (a) => `${normalizeText(a.title)}::${normalizeText(a.artist)}` === key,
      );
      if (existing && !existing.artworkUrl && spAlbum.artworkUrl) {
        existing.artworkUrl = spAlbum.artworkUrl;
      }
    }
  }

  const playlists = [...ytResults.playlists];
  if (spotifyCatalog) {
    for (const spPl of spotifyCatalog.playlists) {
      const key = normalizeText(spPl.title);
      const existing = playlists.find((p) => normalizeText(p.title) === key);
      if (existing && !existing.artworkUrl && spPl.artworkUrl) {
        existing.artworkUrl = spPl.artworkUrl;
      }
    }
  }

  return {
    artists,
    tracks: mergedTracks,
    albums,
    playlists,
  };
}
