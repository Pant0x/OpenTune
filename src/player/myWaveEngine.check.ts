export {};

import { buildLocalWaveTracks, mixTracksByArtistDiversity } from "./myWaveEngine";
import type { LibraryState } from "./LibraryController";
import type { Track } from "../datasource/types";

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

const mkTrack = (id: string, title: string, artist: string): Track =>
  ({ id, source: "youtube", title, artist }) as Track;

// 1. Diversity mixer avoids three consecutive tracks by the same artist when alternatives exist.
const mixed = mixTracksByArtistDiversity([
  { track: mkTrack("y1", "Song 1", "Yeat"), score: 10 },
  { track: mkTrack("y2", "Song 2", "Yeat"), score: 9.5 },
  { track: mkTrack("y3", "Song 3", "Yeat"), score: 9.0 },
  { track: mkTrack("y4", "Song 4", "Yeat"), score: 8.5 },
  { track: mkTrack("s1", "Other 1", "Summrs"), score: 7.0 },
  { track: mkTrack("k1", "Other 2", "Ken Carson"), score: 6.5 },
]);
check(mixed.length === 6, `expected 6 mixed tracks, got ${mixed.length}`);
check(mixed[0].artist === "Yeat" && mixed[1].artist === "Summrs", "should interleave artists after first");

// 2. Blocked artists and duplicate title+artist pairs are filtered cleanly.
const state: LibraryState = {
  status: "ready",
  authPrompt: null,
  authProgress: null,
  pendingLikeTrackIds: new Set<string>(),
  error: null,
  sessionConfirmedAt: Date.now(),
  library: {
    account: { name: "Test" },
    likedSongsPlaylist: { id: "LM", title: "Liked Music", owner: "You" },
    likedSongs: [
      mkTrack("a1", "Back Up", "Yeat"),
      mkTrack("a1-dup", "Back Up (Official Audio)", "Yeat"),
      mkTrack("b1", "Blocked Track", "Blocked Artist"),
    ],
    recentlyPlayed: [
      mkTrack("c1", "Countup", "Summrs"),
    ],
    playlists: [],
    albums: [],
    artists: [{ id: "uc-yeat", name: "Yeat" }],
  },
};

const wave = buildLocalWaveTracks(state, [mkTrack("d1", "Just Cant", "Summrs")], ["blocked artist"]);
check(!wave.some((t) => t.artist === "Blocked Artist"), "blocked artist must be excluded");
check(wave.filter((t) => /back up/i.test(t.title)).length === 1, "duplicate title+artist should deduplicate");
check(wave.some((t) => t.id === "c1") && wave.some((t) => t.id === "d1"), "should include history and extra candidates");
