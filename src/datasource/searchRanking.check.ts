import { dedupeAndRankAlbums, dedupeAndRankTracks } from "./searchRanking";
import type { Album, Track } from "./types";

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

// 1. Official studio track must outrank slowed/reverb and video duplicates
const tracks: Track[] = [
  {
    id: "v1",
    source: "youtube",
    title: "Silk Face (Slowed + Reverb)",
    artist: "Fan Channel",
    isVideo: true,
  },
  {
    id: "t1",
    source: "youtube",
    title: "Silk Facë",
    artist: "Yeat",
    albumId: "MPREb_123",
    isVideo: false,
  },
  {
    id: "t2",
    source: "youtube",
    title: "Silk Face",
    artist: "Yeat",
    isVideo: true,
  },
];

const rankedTracks = dedupeAndRankTracks(tracks, "yeat silk face");
equal(rankedTracks[0]?.id, "t1", "Studio track should rank first over slowed/reverb and video dup");
equal(rankedTracks.length, 2, "Video duplicate of same song/artist should be deduplicated while keeping slowed variant");

// 2. When user explicitly asks for slowed, slowed version should NOT be penalized out of top
const slowedQuery = dedupeAndRankTracks(tracks, "silk face slowed");
equal(slowedQuery[0]?.id, "v1", "Explicit slowed query should match the slowed version");

// 3. Album ranking boosts exact match and deduplicates identical title+artist
const albums: Album[] = [
  { id: "a1", title: "Graduation", artist: "Kanye West", releaseType: "album" },
  { id: "a2", title: "Graduation", artist: "Kanye West", releaseType: "album" },
  { id: "a3", title: "Graduation Instrumentals", artist: "Other", releaseType: "album" },
];
const rankedAlbums = dedupeAndRankAlbums(albums, "graduation kanye");
equal(rankedAlbums.length, 2, "Identical title+artist albums should be deduplicated");
equal(rankedAlbums[0]?.id, "a1", "Exact album match should rank first");

console.log("searchRanking checks passed.");
