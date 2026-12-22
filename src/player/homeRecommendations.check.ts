/**
 * Self-check for listening-driven Home recommendations. Run with `npm run check`.
 */
export {};

import type { Album, LibrarySnapshot, Track } from "../datasource/types";
import {
  artistMatchesTarget,
  cleanArtistName,
  computeListeningProfile,
  extractPrimaryArtist,
  isBlockedArtist,
  isCleanMusicTrack,
  isEligibleForYouAlbum,
  isEligibleForYouTrack,
  isValidRecommendedArtistName,
  normalizeBlockedArtistSet,
  normalizeTextKey,
  pickSeedTracks,
  pickSimilarArtists,
  selectDiverseAlbums,
  selectDiverseTracks,
  shuffleBySeed,
  trackIdentityKey,
  uniqueArtistNames,
} from "./homeRecommendations";

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function track(partial: Partial<Track> & { id: string; title: string; artist: string }): Track {
  return {
    source: "youtube",
    artworkUrl: `https://i.ytimg.com/vi/${partial.id}/hqdefault.jpg`,
    ...partial,
  };
}

function album(partial: Partial<Album> & { id: string; title: string; artist: string }): Album {
  return {
    artworkUrl: "https://example.com/album.jpg",
    ...partial,
  };
}

function makeLibrary(partial: Partial<LibrarySnapshot>): { library: LibrarySnapshot } {
  return {
    library: {
      account: { name: "Tester" },
      albums: [],
      artists: [],
      playlists: [],
      likedSongsPlaylist: { id: "LM", title: "Liked Music", owner: "Auto playlist", artworkUrl: "" },
      likedSongs: [],
      recentlyPlayed: [],
      ...partial,
    },
  };
}

// --- Artist / metadata hygiene -------------------------------------------------------------

check(cleanArtistName("Daft Punk - Topic") === "Daft Punk", "strips YouTube Topic suffix");
check(extractPrimaryArtist("Drake feat. Rihanna") === "Drake", "extracts primary artist");
check(isValidRecommendedArtistName("Daft Punk"), "real artist name accepted");
check(!isValidRecommendedArtistName("Unknown artist"), "placeholder artist rejected");
check(!isValidRecommendedArtistName("Daft Punk - Topic"), "Topic channel rejected");
check(!isValidRecommendedArtistName(""), "empty artist rejected");
check(artistMatchesTarget("The Weeknd", "The Weeknd"), "exact artist match");
check(artistMatchesTarget("The Weeknd, Playboi Carti", "The Weeknd"), "collab credit matches target");
check(
  artistMatchesTarget("Daft Punk - Topic", "Daft Punk"),
  "Topic suffix is normalised before matching",
);
check(!artistMatchesTarget("The Weeknd Tribute Band", "The Weeknd"), "partial name is NOT a match");
check(!artistMatchesTarget("Random Uploader", "The Weeknd"), "unrelated uploader is rejected");
check(
  artistMatchesTarget("Tyler, The Creator", "Tyler, The Creator"),
  "comma-containing stage name matches exactly",
);
check(
  trackIdentityKey({ title: "Blinding Lights", artist: "The Weeknd" })
    === trackIdentityKey({ title: "blinding lights", artist: "The Weeknd - Topic" }),
  "identity key ignores case and Topic suffix",
);
check(normalizeTextKey("  A-B  c ") === "a b c", "text key normalisation");

// --- Track / album eligibility -------------------------------------------------------------

check(isCleanMusicTrack(track({ id: "aaaaaaaaaaa", title: "One More Time", artist: "Daft Punk" })), "normal song accepted");
check(
  !isCleanMusicTrack(track({ id: "bbbbbbbbbbb", title: "Top Hits 2026", artist: "Daft Punk" })),
  "compilation-style title rejected",
);
check(
  !isCleanMusicTrack(track({ id: "ccccccccccc", title: "Long Mix", artist: "Daft Punk", durationSec: 601 })),
  "overlong mix rejected",
);
check(
  isEligibleForYouTrack(track({ id: "ddddddddddd", title: "Aerodynamic", artist: "Daft Punk" })),
  "clean track with real artist + artwork accepted",
);
check(
  !isEligibleForYouTrack(track({ id: "eeeeeeeeeee", title: "Mystery", artist: "Unknown artist" })),
  "unknown artist is never eligible",
);
check(
  !isEligibleForYouTrack(track({ id: "noart", title: "No Art", artist: "Daft Punk", artworkUrl: "" })),
  "track without usable artwork is never eligible",
);
check(
  isEligibleForYouTrack(track({ id: "12345678901", title: "Fallback Art", artist: "Daft Punk", artworkUrl: "" })),
  "11-char YouTube id gets a fallback thumbnail",
);
check(
  !isEligibleForYouTrack(track({ id: "spt1", title: "Spotify No Art", artist: "Daft Punk", source: "spotify", artworkUrl: "" })),
  "non-YouTube id without art is not eligible",
);
check(
  isEligibleForYouAlbum(album({ id: "al1", title: "Discovery", artist: "Daft Punk" })),
  "album with real artist + artwork accepted",
);
check(
  !isEligibleForYouAlbum(album({ id: "al2", title: "Discovery", artist: "Daft Punk", artworkUrl: "" })),
  "album without artwork rejected",
);
const blocked = normalizeBlockedArtistSet(["Kanye West"]);
check(isBlockedArtist("Kanye West", blocked), "blocked artist detected");
check(!isBlockedArtist("Daft Punk", blocked), "other artists unaffected");
check(
  !isEligibleForYouTrack(track({ id: "ggggggggggg", title: "Stronger", artist: "Kanye West" }), blocked),
  "blocked artist filtered out",
);

// --- Listening profile reacts to newest play -----------------------------------------------

const oldTrack = track({ id: "11111111111", title: "Old Song", artist: "Old Artist", album: "Old Album" });
const otherOldTrack = track({ id: "22222222222", title: "Old Song 2", artist: "Old Artist", album: "Old Album" });
const oldHistory = Array.from({ length: 10 }, (_, i) => ({
  track: track({ id: `old-${i}`, title: `Old ${i}`, artist: "Old Artist", album: "Old Album" }),
}));
const profileBefore = computeListeningProfile(
  [{ track: oldTrack, playedAt: 2 }, { track: otherOldTrack, playedAt: 1 }, ...oldHistory],
  makeLibrary({}),
);
const newTrack = track({ id: "33333333333", title: "New Song", artist: "New Artist", album: "New Album" });
const profileAfter = computeListeningProfile(
  [{ track: newTrack, playedAt: 3 }, { track: oldTrack, playedAt: 2 }, ...oldHistory],
  makeLibrary({}),
);
check(profileAfter.recentArtists[0] === "New Artist", "newest artist is first in recentArtists");
check(profileAfter.topArtists.includes("New Artist"), "newest play enters weighted top artists");
check(
  profileAfter.tasteSeedKey !== profileBefore.tasteSeedKey,
  "taste seed key changes immediately when a different song is played",
);
check(
  profileAfter.knownTrackIds.has(newTrack.id) && profileAfter.knownTrackIds.has(oldTrack.id),
  "history tracks are known and excluded from For you",
);
check(
  profileAfter.albumListenCounts.get("old album") === 11,
  "album listen count tracks unique heard songs",
);
check(profileAfter.recentNonLocalTracks[0]?.id === newTrack.id, "recent seeds are newest-first");

const localTrack = track({ id: "local-1", title: "Local File", artist: "Local Artist", source: "local" });
const profileLocal = computeListeningProfile([{ track: localTrack, playedAt: 4 }], makeLibrary({}));
check(profileLocal.recentNonLocalTracks.length === 0, "local files are not used as recommendation seeds");
check(profileLocal.recentArtists[0] === "Local Artist", "local artist metadata still informs artist searches");

const coldProfile = computeListeningProfile(
  [],
  makeLibrary({
    artists: [{ id: "ar1", name: "Followed Artist", artworkUrl: "" }],
  }),
);
check(coldProfile.recentArtists[0] === "Followed Artist", "followed artists seed the cold start");
check(coldProfile.topArtists.includes("Followed Artist"), "followed artist appears in top artists");

// --- Seed selection ------------------------------------------------------------------------

const seeds = pickSeedTracks([
  track({ id: "local-x", title: "Local", artist: "A", source: "local" }),
  track({ id: "short", title: "Not YT", artist: "A", source: "youtube" }),
  track({ id: "aaaaaaaaaaa", title: "YT One", artist: "A" }),
  track({ id: "bbbbbbbbbbb", title: "YT Two", artist: "B" }),
  track({ id: "ccccccccccc", title: "YT Three", artist: "C" }),
], 2);
check(seeds.length === 2, "seed limit respected");
check(seeds[0].id === "aaaaaaaaaaa" && seeds[1].id === "bbbbbbbbbbb", "YouTube seeds preferred newest-first");
const otherSeed = pickSeedTracks([
  track({ id: "soundcloud:1", title: "SC", artist: "A", source: "soundcloud" }),
], 2);
check(otherSeed.length === 1 && otherSeed[0].source === "soundcloud", "SoundCloud seed accepted as fallback");

// --- Similar artists + shuffle -------------------------------------------------------------

const similar = pickSimilarArtists(
  [[
    track({ id: "aaaaaaaaaaa", title: "A", artist: "Daft Punk" }),
    track({ id: "bbbbbbbbbbb", title: "B", artist: "Justice" }),
    track({ id: "ccccccccccc", title: "C", artist: "Justice" }),
    track({ id: "ddddddddddd", title: "D", artist: "Unknown artist" }),
    track({ id: "eeeeeeeeeee", title: "E", artist: "Kavinsky" }),
  ]],
  ["Daft Punk"],
  3,
);
check(similar.join(",") === "Justice,Kavinsky", "similar artists exclude listened and dedupe");

const shuffledA = shuffleBySeed([1, 2, 3, 4, 5], "seed-1");
const shuffledB = shuffleBySeed([1, 2, 3, 4, 5], "seed-1");
check(shuffledA.join(",") === shuffledB.join(","), "shuffle is deterministic for a seed");
check(shuffledA.length === 5 && new Set(shuffledA).size === 5, "shuffle preserves items");

// --- For you selection ---------------------------------------------------------------------

const known = track({ id: "known111111", title: "Already Heard", artist: "Artist A" });
const knownSameSongOtherId = track({ id: "known222222", title: "Already Heard", artist: "Artist A - Topic" });
const queueBucket = [
  known,
  track({ id: "q1aaaaaaaaa", title: "Queue One", artist: "Artist A" }),
  track({ id: "q2aaaaaaaaa", title: "Queue Two", artist: "Artist B" }),
  track({ id: "q3aaaaaaaaa", title: "Queue Three", artist: "Artist A" }),
  track({ id: "q4aaaaaaaaa", title: "Queue Four", artist: "Unknown artist" }),
];
const artistBucket = [
  track({ id: "a1aaaaaaaaa", title: "Artist One", artist: "Artist C" }),
  track({ id: "a2aaaaaaaaa", title: "Artist Two", artist: "Artist C" }),
  track({ id: "a3aaaaaaaaa", title: "Artist Three", artist: "Artist C" }),
  track({ id: "a4aaaaaaaaa", title: "Artist Four", artist: "Artist C" }),
  track({ id: "dupTitle111", title: "Queue One", artist: "Artist A" }),
];
const selected = selectDiverseTracks([queueBucket, artistBucket], {
  limit: 24,
  perArtistLimit: 2,
  excludeIds: new Set([known.id]),
  excludeKeys: new Set([trackIdentityKey(knownSameSongOtherId)]),
  blockedArtists: new Set<string>(),
});
const selectedIds = selected.map((t) => t.id);
check(!selectedIds.includes("known111111"), "known track id excluded");
check(!selectedIds.includes("known222222"), "known track identity excluded");
check(!selectedIds.includes("q4aaaaaaaaa"), "unknown artist excluded");
check(!selected.some((t) => t.artist === "Unknown artist"), "no unknown artists in output");
check(new Set(selectedIds).size === selectedIds.length, "no duplicate ids");
check(
  selected.filter((t) => t.artist === "Artist A").length <= 2,
  "per-artist cap enforced first pass",
);
check(
  selected.filter((t) => t.title === "Queue One").length === 1,
  "duplicate song across buckets collapses",
);
check(
  selected.some((t) => t.artist === "Artist A") && selected.some((t) => t.artist === "Artist C"),
  "buckets interleave across artists",
);
check(
  selected[0].artist !== "Artist A" || selected[1].artist !== "Artist A",
  "first pass avoids back-to-back exact repeats when alternatives exist",
);

// --- Albums selection ----------------------------------------------------------------------

const albums = selectDiverseAlbums(
  [[
    album({ id: "alb1", title: "Daft Album 1", artist: "Daft Punk" }),
    album({ id: "alb2", title: "Daft Album 2", artist: "Daft Punk" }),
    album({ id: "alb3", title: "Daft Album 3", artist: "Daft Punk" }),
    album({ id: "alb4", title: "Heard Too Much", artist: "Daft Punk" }),
    album({ id: "alb5", title: "No Cover", artist: "Daft Punk", artworkUrl: "" }),
    album({ id: "alb6", title: "Unknown Album", artist: "Unknown artist" }),
  ], [
    album({ id: "alb7", title: "Justice Album", artist: "Justice" }),
    album({ id: "alb8", title: "Daft Album 1", artist: "Daft Punk" }),
  ]],
  {
    limit: 18,
    perArtistLimit: 2,
    maxListenedSongs: 3,
    albumListenCounts: new Map([["heard too much", 4], ["daft album 1", 3]]),
  },
);
const albumTitles = albums.map((a) => a.title);
check(!albumTitles.includes("Heard Too Much"), "albums with >3 listened songs excluded");
check(albumTitles.includes("Daft Album 1"), "albums with <=3 listened songs allowed");
check(!albumTitles.includes("No Cover"), "albums without artwork excluded");
check(!albumTitles.includes("Unknown Album"), "albums with placeholder artist excluded");
check(albums.filter((a) => a.artist === "Daft Punk").length === 2, "album per-artist cap");
check(albums.filter((a) => a.title === "Daft Album 1").length === 1, "album dedupe across buckets");
check(albums.some((a) => a.artist === "Justice"), "outside artist albums included");

const unique = uniqueArtistNames(["A", "a", "B", "Unknown artist", "C"], 2);
check(unique.join(",") === "A,B", "uniqueArtistNames dedupes case-insensitively and limits");

console.log("homeRecommendations checks passed");
