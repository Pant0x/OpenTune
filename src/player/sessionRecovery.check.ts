/**
 * Self-check for local-first LibraryController startup (v2.0.3).
 *
 * The visible YouTube account/sync layer was removed. LibraryController must
 * initialize from local library state without attempting YouTube session
 * restore/recovery, while leaving playback/data-source auth behavior to the
 * data source itself.
 */
export {};

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
});

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

const { LibraryController } = await import("./LibraryController");

const EMPTY_LIBRARY = {
  account: { name: "Test", artworkUrl: undefined },
  albums: [],
  playlists: [],
  likedSongs: [],
  artists: [],
  recentlyPlayed: [],
};

function makeDataSource() {
  let restoreCalls = 0;
  let refreshCalls = 0;
  let getLibraryCalls = 0;
  return {
    dataSource: {
      getTrack: async () => ({}),
      getStreamUrl: async () => "",
      async restoreSession() {
        restoreCalls += 1;
        return true;
      },
      async refreshSession() {
        refreshCalls += 1;
        return true;
      },
      async getLibrary() {
        getLibraryCalls += 1;
        return EMPTY_LIBRARY;
      },
    },
    restoreCalls: () => restoreCalls,
    refreshCalls: () => refreshCalls,
    getLibraryCalls: () => getLibraryCalls,
  };
}

{
  const { controller, restoreCalls, refreshCalls, getLibraryCalls } = (() => {
    const m = makeDataSource();
    return { controller: new LibraryController(m.dataSource as never), ...m };
  })();

  await controller.initialize();

  equal(restoreCalls(), 0, "initialize does not restore YouTube session");
  equal(refreshCalls(), 0, "initialize does not refresh YouTube session");
  equal(getLibraryCalls(), 0, "initialize does not fetch remote YouTube library");
  equal(controller.getState().status, "ready", "local library becomes ready");
  equal(controller.getState().error, null, "no startup auth error");
  check(Array.isArray(controller.getState().library?.likedSongs), "liked songs are available");
}

console.log("sessionRecovery.check passed");
