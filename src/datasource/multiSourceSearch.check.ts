/**
 * Self-check for multiSourceSearch (YouTube Music + SoundCloud + Spotify catalog merging).
 */
export {};

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

const { mergeMultiSourceSearch } =
  (await import("./multiSourceSearch")) as typeof import("./multiSourceSearch");

const merged = mergeMultiSourceSearch({
  query: "yeat smdp",
  ytResults: {
    artists: [{ id: "UCyeat", name: "Yeat" }],
    tracks: [
      {
        id: "ePRETu8CAKo",
        source: "youtube",
        title: "Yeat - SMDP",
        artist: "Exsin",
        durationSec: 186,
        duration: "3:06",
      },
    ],
    albums: [],
    playlists: [],
  },
  scHits: [
    {
      track: {
        id: "sc:999111",
        source: "soundcloud",
        title: "Yeat - SMDP (reupload) [2093]",
        artist: "LYFESTYLEMAN",
        durationSec: 245,
        duration: "4:05",
      },
      uploader: "LYFESTYLEMAN",
      plays: 12000,
    },
    {
      // Duplicate of YT track -> should boost/collapse rather than duplicate
      track: {
        id: "sc:999222",
        source: "soundcloud",
        title: "Yeat - SMDP",
        artist: "Exsin",
        durationSec: 186,
        duration: "3:06",
      },
      uploader: "Exsin",
      plays: 500,
    },
  ],
  spotifyCatalog: {
    tracks: [
      {
        id: "spotify:track:sp123",
        spotifyId: "sp123",
        title: "Yeat - SMDP",
        artist: "Exsin",
        durationSec: 186,
        duration: "3:06",
        isExplicit: true,
      },
    ],
    artists: [{ id: "spYeat", name: "Yeat", uri: "spotify:artist:spYeat", artworkUrl: "https://i.scdn.co/image/yeat" }],
    albums: [],
    playlists: [],
  },
});

const ytTrack = merged.tracks.find((t) => t.id === "ePRETu8CAKo");
const scUnique = merged.tracks.find((t) => t.id === "sc:999111");
const scDup = merged.tracks.find((t) => t.id === "sc:999222");

check(ytTrack !== undefined, "retains YouTube track");
equal(ytTrack?.spotifyId, "sp123", "tags matching track with spotifyId");
equal(ytTrack?.isExplicit, true, "inherits Spotify explicit flag");
check(scUnique !== undefined, "retains distinct SoundCloud upload");
check(scDup === undefined, "deduplicates identical SoundCloud upload against YT");
equal(merged.artists[0]?.artworkUrl, "https://i.scdn.co/image/yeat", "enriches missing YT artist avatar from Spotify");

const releasePriorityMerged = mergeMultiSourceSearch({
  query: "yeat track",
  ytResults: {
    artists: [],
    tracks: [
      {
        id: "vid1",
        source: "youtube",
        title: "Yeat Track (Official Video)",
        artist: "Yeat",
        isVideo: true,
      },
      {
        id: "rel1",
        source: "youtube",
        title: "Yeat Track",
        artist: "Yeat",
        album: "2093",
        isVideo: false,
      },
    ],
    albums: [],
    playlists: [],
  },
});

equal(releasePriorityMerged.tracks[0]?.id, "rel1", "places official release ahead of video upload");
equal(releasePriorityMerged.tracks[1]?.id, "vid1", "retains video upload after release");

console.log("multiSourceSearch: ok");
