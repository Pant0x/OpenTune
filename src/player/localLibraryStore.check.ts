/**
 * Self-check for localLibraryStore (local likes, albums, playlists, and artists survive sign-outs/account switches).
 */
export {};

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

const {
  buildLocalLibrarySnapshot,
  getLocalLibraryData,
  setLocalAlbumSaved,
  setLocalArtistSubscribed,
  setLocalPlaylistSaved,
  setLocalTrackLiked,
} = (await import("./localLibraryStore")) as typeof import("./localLibraryStore");

setLocalTrackLiked(
  { id: "trk-1", source: "youtube", title: "Track One", artist: "Artist A" },
  true,
);
setLocalAlbumSaved({ id: "alb-1", title: "Album A", artist: "Artist A" }, true);
setLocalPlaylistSaved({ id: "pl-1", title: "Saved Mix", owner: "Curator" }, true);
setLocalArtistSubscribed({ id: "art-1", name: "Artist A" }, true);

equal(getLocalLibraryData().likedSongs.length, 1, "liked track persisted in memory");
equal(getLocalLibraryData().albums.length, 1, "saved album persisted in memory");
equal(getLocalLibraryData().playlists.length, 1, "saved playlist persisted in memory");
equal(getLocalLibraryData().artists.length, 1, "followed artist persisted in memory");

// Account switch / sign-out should preserve every local collection
const signedOutSnap = buildLocalLibrarySnapshot(undefined);
equal(signedOutSnap.likedSongs.length, 1, "liked track survives sign-out");
equal(signedOutSnap.albums.length, 1, "saved album survives sign-out");
equal(signedOutSnap.playlists.length, 1, "saved playlist survives sign-out");

const switchedAccountSnap = buildLocalLibrarySnapshot({ name: "Second Account" });
equal(switchedAccountSnap.likedSongs.length, 1, "liked track survives account switch");
equal(switchedAccountSnap.account?.name, "Second Account", "snapshot attaches active account label");

setLocalTrackLiked({ id: "trk-1", source: "youtube", title: "Track One", artist: "Artist A" }, false);
equal(getLocalLibraryData().likedSongs.length, 0, "unliking removes track locally");

console.log("localLibraryStore: ok");
