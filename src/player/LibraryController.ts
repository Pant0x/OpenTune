import { AuthExpiredError, type DataSource } from "../datasource/DataSource";
import type {
  AccountOption,
  GoogleAccountOption,
  Album,
  ArtistNotificationLevel,
  BrowsePage,
  BrowseShelf,
  BrowseTarget,
  Artist,
  ArtistPage,
  AuthPrompt,
  AuthFlow,
  AuthProgress,
  AuthStage,
  FeedNotification,
  LibrarySnapshot,
  Playlist,
  ResolvedLink,
  SearchCategory,
  SearchResults,
  TrackPage,
  Track,
  TrackRating,
} from "../datasource/types";
import { logInternalError, logInternalInfo } from "../internal/logging";
import { SoundCloudService } from "../services/SoundCloudService";
import { getAppSetting, setAppSetting } from "../internal/appSettings";
import { forgetTrackInPlaylist, rememberTrackInPlaylist } from "./playlistMembership";
import {
  addLocalPlaylistPath,
  addLocalTrackToPlaylist,
  createLocalPlaylist,
  deleteLocalPlaylist,
  getLocalPlaylist,
  localPlaylistToPlaylist,
  renameLocalPlaylist,
  reorderLocalPlaylistTracks,
  getLocalPlaylistTrackPage,
  getLocalTracksForPlaylist,
  isLocalPlaylist,
  removeLocalPlaylistTrack,
  removeLocalTrackFromPlaylist,
} from "./localPlaylists";
import { getSharedPlaylist } from "./playlistShare";
import {
  buildLocalLibrarySnapshot,
  getLocalLibraryData,
  hydrateLocalLibraryStore,
  setLocalAlbumSaved,
  setLocalArtistSubscribed,
  setLocalPlaylistSaved,
  setLocalTrackLiked,
} from "./localLibraryStore";

export type LibraryStatus = "restoring" | "signed-out" | "authorizing" | "loading" | "ready" | "error";

export interface LibraryState {
  status: LibraryStatus;
  authPrompt: AuthPrompt | null;
  /**
   * What signing in or switching channel is doing right now, null when neither is running.
   *
   * Separate from `status`, which only says "authorizing" — the same value for the minutes
   * spent waiting on a browser window and the seconds spent fetching a library. The overlay
   * needs to tell those apart to say anything true.
   */
  authProgress: AuthProgress | null;
  library: LibrarySnapshot | null;
  pendingLikeTrackIds: ReadonlySet<string>;
  error: string | null;
  /**
   * When YouTube last answered as the signed-in user, or null if it has not this run.
   *
   * The only trustworthy basis for showing an account as connected. `library` cannot serve that
   * purpose: it is restored from a cache with no expiry, so it stays populated long after the
   * session behind it has died — which is exactly how the app came to claim a working
   * connection while every action against it silently failed.
   */
  sessionConfirmedAt: number | null;
}

type Listener = () => void;
/**
 * A first sync walks every page of every library section, so a large account legitimately takes
 * well past twenty seconds. This only bounds the *initial* fetch — a cached library returns at
 * once and refreshes in the background, where nothing is waiting on it.
 */
const LIBRARY_REFRESH_TIMEOUT_MS = 15_000;
const SIGN_IN_REFRESH_RETRY_DELAYS_MS = [0, 1_500, 5_000];
/**
 * Silent recovery opens a hidden webview, so it is rate-limited rather than reflexive. Long
 * enough that a genuinely dead session settles into the sign-in prompt instead of retrying at
 * it, short enough that a transient rejection heals itself within one sitting.
 */
const SESSION_RECOVERY_COOLDOWN_MS = 5 * 60_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeoutId: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Whether a sign-in error is the user having backed out.
 *
 * Matched on the message because the backend reports cancellation as an ordinary command error
 * — there is no code to switch on. Kept next to the string it matches so the two move together.
 */
function isSignInCancellation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /sign-in was cancelled/i.test(message);
}

/** Local mirror of dislikes: YouTube stores the rating but exposes no list to read it back. */
const DISLIKED_TRACKS_STORAGE_KEY = "amber:disliked-tracks-v1";

function readDislikedTrackIds(): Set<string> {
  try {
    const raw = localStorage.getItem(DISLIKED_TRACKS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export class LibraryController {
  private readonly listeners = new Set<Listener>();
  private initializationPromise: Promise<void> | null = null;
  private state: LibraryState = {
    status: "restoring",
    authPrompt: null,
    authProgress: null,
    library: null,
    pendingLikeTrackIds: new Set(),
    error: null,
    sessionConfirmedAt: null,
  };

  /** Which flow `setAuthStage` is reporting for; the two share every stage but the first. */
  private activeAuthFlow: AuthFlow = "sign-in";
  private dislikedTrackIds: Set<string> = readDislikedTrackIds();
  private lastRemoteLibrary: LibrarySnapshot | null = null;
  private sessionRecoveryPromise: Promise<void> | null = null;
  private lastSessionRecoveryAt = 0;

  constructor(private readonly dataSource: DataSource) {}

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): LibraryState {
    return this.state;
  }

  async initialize(): Promise<void> {
    if (this.initializationPromise) {
      return this.initializationPromise;
    }

    this.dataSource.onAuthExpired?.(() => this.markSessionExpired());
    this.dataSource.onAuthConfirmed?.((at) => this.setState({ sessionConfirmedAt: at }));
    this.setState({ library: buildLocalLibrarySnapshot() });
    this.initializationPromise = Promise.all([
      this.hydrateDislikedTrackIds(),
      hydrateLocalLibraryStore(),
    ]).then(() => {
      this.setState({ library: buildLocalLibrarySnapshot(this.state.library?.account) });
      return this.restoreSession();
    });
    return this.initializationPromise;
  }

  /** Recovers dislikes from durable storage before the library is applied against them. */
  private async hydrateDislikedTrackIds(): Promise<void> {
    const stored = await getAppSetting<unknown>(DISLIKED_TRACKS_STORAGE_KEY);
    const ids = Array.isArray(stored)
      ? stored.filter((id): id is string => typeof id === "string")
      : null;

    if (ids && ids.length > 0) {
      this.dislikedTrackIds = new Set(ids);
      this.persistDislikedTrackIds();
      return;
    }
    if (this.dislikedTrackIds.size > 0) this.persistDislikedTrackIds();
  }

  /**
   * The session was rejected. Try to fix it without the user before admitting to it.
   *
   * Recovery is attempted at most once per cooldown and never twice at a time, so a burst of
   * rejected requests — which is the normal shape of this failure — cannot turn into a burst of
   * hidden webviews.
   */
  private markSessionExpired(): void {
    if (this.state.status === "signed-out" || this.state.status === "authorizing") return;
    if (this.sessionRecoveryPromise) return;

    const canRecover = this.dataSource.refreshSession
      && Date.now() - this.lastSessionRecoveryAt >= SESSION_RECOVERY_COOLDOWN_MS;
    if (!canRecover) {
      this.setSessionExpired();
      return;
    }

    this.lastSessionRecoveryAt = Date.now();
    this.sessionRecoveryPromise = this.recoverSessionSilently().finally(() => {
      this.sessionRecoveryPromise = null;
    });
  }

  private async recoverSessionSilently(): Promise<void> {
    logInternalInfo("LibraryController silent session recovery start");
    try {
      if (await this.dataSource.refreshSession?.()) {
        logInternalInfo("LibraryController silent session recovery succeeded");
        // A catch-up, not a resync: the cache survived, so this returns almost at once and
        // then quietly brings the library up to date behind it.
        await this.refresh({ suppressFailure: true });
        return;
      }
    } catch (error) {
      logInternalError("LibraryController silent session recovery failed", error);
      /*
       * A renewed cookie YouTube still refuses is an expired session; anything else is an
       * ordinary failure and says nothing about the sign-in. Both have to resolve the status,
       * because markSessionExpired suppresses itself while a recovery is in flight — which is
       * this one — and would otherwise leave the library stuck loading forever.
       */
      if (!(error instanceof AuthExpiredError)) {
        this.setFailure("Unable to load your YouTube Music library.", error);
        return;
      }
    }

    this.setSessionExpired();
  }

  /**
   * Say plainly that the session is gone, and stop pretending otherwise.
   *
   * The cached library is deliberately kept. It is still the user's library and still worth
   * looking at — what was wrong before was the *header* claiming a working connection while
   * every action against it failed.
   */
  private setSessionExpired(): void {
    logInternalInfo("LibraryController session expired");
    this.setState({
      status: "signed-out",
      authPrompt: null,
      error: "Your YouTube Music session expired. Sign in again to sync and to like songs.",
      sessionConfirmedAt: null,
    });
  }

  async recoverConnection(): Promise<void> {
    if (this.state.status === "authorizing") return;

    try {
      const restored = await this.dataSource.restoreSession?.();
      if (restored) {
        await this.refresh();
        return;
      }

      if (this.state.library) {
        await this.refresh();
      } else {
        this.setState({ status: "signed-out", authPrompt: null, error: null });
      }
    } catch (error) {
      this.setFailure("Unable to restore your YouTube Music session.", error);
    }
  }

  private buildMergedLibrarySnapshot(remoteLibrary?: LibrarySnapshot | null): LibrarySnapshot {
    const remote = remoteLibrary !== undefined ? remoteLibrary : this.lastRemoteLibrary;
    const account = remote?.account && remote.account.name !== "Local" ? remote.account : undefined;
    const localSnapshot = buildLocalLibrarySnapshot(account);

    if (!remote || !account) {
      return localSnapshot;
    }

    const dedupe = <T>(items: T[], getKey: (item: T) => string): T[] => {
      const seen = new Set<string>();
      const out: T[] = [];
      for (const item of items) {
        const key = getKey(item);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
      return out;
    };

    return {
      account,
      playlists: dedupe([...localSnapshot.playlists, ...remote.playlists], (p) => p.id.replace(/^VL/, "")),
      albums: dedupe([...localSnapshot.albums, ...remote.albums], (a) => a.id),
      artists: dedupe([...(localSnapshot.artists ?? []), ...(remote.artists ?? [])], (a) => (a.id || a.name).toLowerCase()),
      likedSongsPlaylist: remote.likedSongsPlaylist ?? localSnapshot.likedSongsPlaylist,
      likedSongs: dedupe([...localSnapshot.likedSongs, ...remote.likedSongs], (t) => t.id),
      librarySongs: remote.librarySongs ?? [],
      recentlyPlayed: remote.recentlyPlayed ?? [],
    };
  }

  private async restoreSession(): Promise<void> {
    try {
      const cachedLibrary = await this.dataSource.getCachedLibrary?.();
      this.lastRemoteLibrary = cachedLibrary?.account && cachedLibrary.account.name !== "Local"
        ? cachedLibrary
        : null;
      this.setState({
        library: this.buildMergedLibrarySnapshot(this.lastRemoteLibrary),
        status: "restoring",
        sessionConfirmedAt: null,
        error: null,
      });

      /*
       * A missing stored credential is not the same thing as a missing sign-in. The keyring
       * entry can fail to read, be half-written, or have been dropped by a migration, while the
       * sign-in webview's own Google session is still perfectly alive — so the durable record is
       * asked before the user is. Costs a hidden window on a path that was otherwise a prompt.
       */
      const restored = await this.dataSource.restoreSession?.()
        || await this.dataSource.refreshSession?.();
      if (!restored) {
        this.lastRemoteLibrary = null;
        this.setState({
          status: "signed-out",
          library: buildLocalLibrarySnapshot(),
          authPrompt: null,
          error: null,
          sessionConfirmedAt: null,
        });
        return;
      }

      this.setState({
        status: "ready",
        library: this.buildMergedLibrarySnapshot(this.lastRemoteLibrary),
        sessionConfirmedAt: Date.now(),
        error: null,
      });

      try {
        await this.refresh({ background: Boolean(this.state.library?.account), suppressFailure: true });
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          this.setSessionExpired();
        } else {
          logInternalInfo("LibraryController initial background refresh failed, cached library remains", {
            error: String(err),
          });
        }
      }
    } catch (error) {
      this.setFailure("Unable to restore your YouTube Music session.", error);
    }
  }

  async signIn(): Promise<void> {
    if (!this.dataSource.signIn) return;
    logInternalInfo("LibraryController.signIn start");
    this.activeAuthFlow = "sign-in";
    this.setState({
      status: "authorizing",
      authPrompt: null,
      authProgress: { flow: "sign-in", stage: "browser", attempt: 1, attemptCount: 1 },
      error: null,
    });
    try {
      await this.dataSource.signIn(
        (authPrompt) => {
          logInternalInfo("LibraryController.signIn prompt received", {
            verificationUrl: authPrompt.verificationUrl,
            expiresInSec: authPrompt.expiresInSec,
          });
          this.setState({ status: "authorizing", authPrompt, error: null });
        },
        (stage) => this.setAuthStage(stage),
      );
      logInternalInfo("LibraryController.signIn authentication complete");
      await this.refreshAfterSignIn();
      logInternalInfo("LibraryController.signIn refresh complete");
    } catch (error) {
      /*
       * Cancelling is not a failure. The backend reports it the same way as any other error,
       * so without this the user who pressed Cancel is told the sign-in "failed" and left on an
       * error screen they have to clear themselves.
       */
      if (isSignInCancellation(error)) {
        logInternalInfo("LibraryController.signIn cancelled by user");
        this.setState({ status: "signed-out", authPrompt: null, error: null });
      } else {
        this.setFailure("YouTube Music sign-in failed.", error);
      }
    } finally {
      // Cleared on every exit, success or failure: a stale stage would leave the overlay
      // describing work that is no longer running.
      this.setState({ authProgress: null });
    }
  }

  /**
   * Backs out of a sign-in that is still waiting on the browser window.
   *
   * Closing that window is the whole mechanism: the backend polls for it and reports a
   * cancellation within a second of it disappearing, which unwinds `signIn` through the normal
   * path. Nothing here has to reach into that flow and unpick its state.
   */
  async cancelSignIn(): Promise<void> {
    logInternalInfo("LibraryController.cancelSignIn");
    await this.dataSource.cancelSignIn?.();
  }

  private setAuthStage(stage: AuthStage, attempt = 1, attemptCount = 1): void {
    this.setState({
      authProgress: { flow: this.activeAuthFlow, stage, attempt, attemptCount },
    });
  }

  /**
   * Signs out of the active account. With more than one Google account stored, this falls back
   * to another one automatically (the datasource reports whether it did) rather than dropping
   * to fully signed out — the same fallback `removeGoogleAccount` uses for a specific account.
   */
  async signOut(): Promise<void> {
    try {
      this.lastRemoteLibrary = null;
      const fellBackToAnotherAccount = await this.dataSource.signOut?.() ?? false;
      if (fellBackToAnotherAccount) {
        this.setState({
          status: "loading",
          library: buildLocalLibrarySnapshot(),
          authPrompt: null,
          error: null,
          sessionConfirmedAt: null,
        });
        await this.refresh();
        return;
      }
      this.setState({
        status: "signed-out",
        authPrompt: null,
        library: buildLocalLibrarySnapshot(),
        pendingLikeTrackIds: new Set(),
        error: null,
        sessionConfirmedAt: null,
      });
    } catch (error) {
      this.setFailure("Unable to sign out.", error);
    }
  }

  async getBrowsePage(target: BrowseTarget): Promise<BrowsePage> {
    if (!this.initializationPromise) {
      void this.initialize();
    }
    if (this.initializationPromise) {
      await this.initializationPromise.catch(() => {});
    }
    if (!this.dataSource.getBrowsePage) {
      return { title: "", shelves: [] };
    }
    return this.dataSource.getBrowsePage(target);
  }

  onBrowsePageUpdated(listener: (surface: BrowseTarget, page: BrowsePage) => void): () => void {
    return this.dataSource.onBrowsePageUpdated?.(listener) ?? (() => {});
  }

  listAccounts(): Promise<AccountOption[]> {
    return this.dataSource.listAccounts?.() ?? Promise.resolve([]);
  }

  /**
   * Switches channel and reloads the library.
   *
   * The old library is dropped before the refresh rather than after, so the UI never shows the
   * previous channel's playlists under the new channel's name while the fetch is in flight.
   */
  async selectAccount(id: string): Promise<void> {
    if (!this.dataSource.selectAccount) return;
    this.activeAuthFlow = "account-switch";
    this.setAuthStage("session");
    try {
      await this.dataSource.selectAccount(id);
      this.setState({ status: "loading", library: buildLocalLibrarySnapshot(), authPrompt: null, error: null });
      // One attempt, unlike sign-in: the session is already established, so a partial library
      // here is a real failure rather than YouTube still catching up with a new login.
      this.setAuthStage("library");
      await this.refresh();
    } catch (error) {
      this.setFailure("Unable to switch account.", error);
    } finally {
      this.setState({ authProgress: null });
    }
  }

  /** Every Google account with a stored session, for the account switcher. */
  listGoogleAccounts(): Promise<GoogleAccountOption[]> {
    return this.dataSource.listGoogleAccounts?.() ?? Promise.resolve([]);
  }

  /**
   * Switches to a stored Google account and reloads the library. Unlike `signIn`, never opens a
   * browser window — that is the entire point of storing more than one account.
   */
  async switchGoogleAccount(id: string): Promise<void> {
    if (!this.dataSource.switchGoogleAccount) return;
    this.activeAuthFlow = "google-account-switch";
    this.setAuthStage("session");
    try {
      await this.dataSource.switchGoogleAccount(id);
      this.setState({ status: "loading", library: buildLocalLibrarySnapshot(), authPrompt: null, error: null, sessionConfirmedAt: null });
      this.setAuthStage("library");
      await this.refresh();
    } catch (error) {
      this.setFailure("Unable to switch account.", error);
    } finally {
      this.setState({ authProgress: null });
    }
  }

  /**
   * Forgets one stored Google account. Removing a non-active account changes nothing on screen;
   * removing the active one behaves like `signOut` — falls back to another stored account when
   * one remains, or leaves the app signed out when it was the last one.
   */
  async removeGoogleAccount(id: string): Promise<void> {
    if (!this.dataSource.removeGoogleAccount) return;
    try {
      const outcome = await this.dataSource.removeGoogleAccount(id);
      if (outcome === "unchanged") return;
      if (outcome === "signed-out") {
        this.lastRemoteLibrary = null;
        this.setState({
          status: "signed-out",
          authPrompt: null,
          library: buildLocalLibrarySnapshot(),
          pendingLikeTrackIds: new Set(),
          error: null,
          sessionConfirmedAt: null,
        });
        return;
      }
      this.setState({ status: "loading", library: buildLocalLibrarySnapshot(), authPrompt: null, error: null, sessionConfirmedAt: null });
      await this.refresh();
    } catch (error) {
      this.setFailure("Unable to remove that account.", error);
    }
  }

  async refresh(options: { background?: boolean; suppressFailure?: boolean } = {}): Promise<void> {
    if (!this.dataSource.getLibrary) return;
    const isBackground = Boolean(options.background && this.state.library?.account && this.state.library.account.name !== "Local");
    if (!isBackground) {
      this.setState({ status: "loading", authPrompt: null, error: null });
    }
    try {
      const library = await withTimeout(
        this.dataSource.getLibrary(
          (updatedLibrary) => {
            this.lastRemoteLibrary = updatedLibrary;
            this.setState({
              status: "ready",
              library: this.buildMergedLibrarySnapshot(updatedLibrary),
              authPrompt: null,
              error: null,
              sessionConfirmedAt: this.state.sessionConfirmedAt || Date.now(),
            });
          },
          (error) => {
            // A background refresh, so there is no caller to throw to — this is the only way an
            // expired session behind a cache hit ever becomes visible.
            if (error instanceof AuthExpiredError) this.markSessionExpired();
          },
        ),
        LIBRARY_REFRESH_TIMEOUT_MS,
        "YouTube Music library sync timed out.",
      );
      this.applyLibrary(library);
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        this.markSessionExpired();
        if (options.suppressFailure) throw error;
        return;
      }
      if (options.suppressFailure) throw error;
      this.setFailure("Unable to load your YouTube Music library.", error);
    }
  }

  private applyLibrary(library: LibrarySnapshot): void {
    this.lastRemoteLibrary = library;
    const mergedSnapshot = this.buildMergedLibrarySnapshot(library);
    this.setState({
      status: "ready",
      library: mergedSnapshot,
      authPrompt: null,
      error: null,
      sessionConfirmedAt: Date.now(),
    });
    logInternalInfo("LibraryController.refresh success", {
      albumCount: mergedSnapshot.albums.length,
      playlistCount: mergedSnapshot.playlists.length,
      likedSongCount: mergedSnapshot.likedSongs.length,
      recentTrackCount: mergedSnapshot.recentlyPlayed.length,
    });
  }

  private hasCompleteEnoughLibrary(library: LibrarySnapshot | null): boolean {
    if (!library) return false;
    return library.playlists.length > 0
      || library.albums.length > 0
      || library.likedSongs.length > 0
      || library.recentlyPlayed.length > 0
      || Boolean(library.account?.name);
  }

  private async refreshAfterSignIn(): Promise<void> {
    let lastError: unknown = null;

    for (let index = 0; index < SIGN_IN_REFRESH_RETRY_DELAYS_MS.length; index += 1) {
      const delayMs = SIGN_IN_REFRESH_RETRY_DELAYS_MS[index];
      // Announced before the wait, so the overlay explains the pause rather than sitting idle.
      this.setAuthStage("library", index + 1, SIGN_IN_REFRESH_RETRY_DELAYS_MS.length);
      if (delayMs > 0) await delay(delayMs);

      try {
        await this.refresh({ suppressFailure: true });
        if (this.hasCompleteEnoughLibrary(this.state.library)) return;

        logInternalInfo("LibraryController.signIn retrying incomplete library", {
          attempt: index + 1,
          playlistCount: this.state.library?.playlists.length ?? 0,
          albumCount: this.state.library?.albums.length ?? 0,
          likedSongCount: this.state.library?.likedSongs.length ?? 0,
          recentTrackCount: this.state.library?.recentlyPlayed.length ?? 0,
        });
      } catch (error) {
        lastError = error;
        logInternalInfo("LibraryController.signIn library retry failed", {
          attempt: index + 1,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (this.state.library) return;
    throw lastError ?? new Error("YouTube Music library did not finish syncing after sign-in.");
  }

  async getAlbumTracks(album: Album, onUpdate?: (tracks: Track[]) => void): Promise<Track[]> {
    if (!this.dataSource.getAlbumTracks) return [];
    return this.dataSource.getAlbumTracks(album, onUpdate);
  }

  async getReleases(onUpdate?: (releases: Album[]) => void): Promise<Album[]> {
    if (!this.dataSource.getReleases) return this.state.library?.albums ?? [];
    const exploreReleases = await this.dataSource.getReleases(onUpdate).catch(() => []);
    const libraryAlbums = this.state.library?.albums ?? [];
    const seen = new Set<string>();
    const combined: Album[] = [];
    for (const item of [...libraryAlbums, ...exploreReleases]) {
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        combined.push(item);
      }
    }
    return combined;
  }


  async getArtist(
    artistId: string,
    onUpdate?: (artist: ArtistPage) => void,
  ): Promise<ArtistPage> {
    if (/^sc_user_(\d+)$/i.test(artistId.trim())) {
      return SoundCloudService.getArtistPage(artistId);
    }
    if (!this.dataSource.getArtist) {
      throw new Error("Artist pages are unavailable.");
    }
    return this.dataSource.getArtist(artistId, onUpdate);
  }

  async setArtistSubscribed(artist: Artist, subscribed: boolean): Promise<void> {
    setLocalArtistSubscribed(artist, subscribed);
    this.setState({
      library: this.buildMergedLibrarySnapshot(),
    });
  }

  /**
   * How often YouTube may notify about this artist.
   *
   * Requires an active subscription — YouTube stores the preference against it, so setting a
   * level on an unsubscribed channel silently does nothing.
   */
  async setArtistNotificationLevel(
    artist: Artist,
    level: ArtistNotificationLevel,
  ): Promise<void> {
    if (!this.dataSource.setArtistNotificationLevel) {
      throw new Error("Artist notifications are unavailable.");
    }
    if (this.state.status === "signed-out" || !this.state.library) {
      throw new Error("Sign in to YouTube Music to change notifications.");
    }
    if (!artist.id.startsWith("UC")) {
      throw new Error("This artist does not have a subscribable channel.");
    }
    return this.dataSource.setArtistNotificationLevel(artist.id, level);
  }

  async getNotifications(): Promise<FeedNotification[]> {
    if (!this.dataSource.getNotifications) return [];
    if (this.state.status === "signed-out") return [];
    return this.dataSource.getNotifications();
  }

  async getUnseenNotificationCount(): Promise<number> {
    if (!this.dataSource.getUnseenNotificationCount) return 0;
    if (this.state.status === "signed-out") return 0;
    return this.dataSource.getUnseenNotificationCount();
  }

  async clearNotifications(): Promise<void> {
    if (!this.dataSource.clearNotifications) return;
    if (this.state.status === "signed-out") return;
    return this.dataSource.clearNotifications();
  }

  /** Discovery shelves for a track. Empty rather than throwing — this is never the main event. */
  async getRelated(track: Track): Promise<BrowseShelf[]> {
    if (!this.dataSource.getRelated) return [];
    return this.dataSource.getRelated(track);
  }

  /** Resolves a pasted YouTube link. Null when it is not one, or points somewhere unopenable. */
  async resolveLink(url: string): Promise<ResolvedLink | null> {
    if (!this.dataSource.resolveLink) return null;
    return this.dataSource.resolveLink(url);
  }

  async searchCategory(query: string, category: SearchCategory): Promise<SearchResults> {
    if (!this.dataSource.searchCategory) {
      return { artists: [], tracks: [], albums: [], playlists: [] };
    }
    return this.dataSource.searchCategory(query, category);
  }

  async searchPodcasts(query: string): Promise<{ shows: Playlist[]; episodes: Track[] }> {
    const trimmed = query.trim();
    if (!trimmed || !this.dataSource.searchPodcasts) {
      return { shows: [], episodes: [] };
    }
    return this.dataSource.searchPodcasts(trimmed);
  }

  async searchVideos(query: string): Promise<Track[]> {
    const trimmed = query.trim();
    if (!trimmed || !this.dataSource.searchVideos) {
      return [];
    }
    return this.dataSource.searchVideos(trimmed);
  }

  async searchTracks(query: string): Promise<Track[]> {
    if (this.dataSource.searchTracks) {
      return this.dataSource.searchTracks(query);
    }
    const results = await this.searchCategory(query, "song");
    return results.tracks;
  }

  isAlbumSaved(albumId: string): boolean {
    return this.state.library?.albums.some((album) =>
      album.id === albumId || album.playlistId === albumId
    ) ?? false;
  }

  async setAlbumSaved(album: Album, saved: boolean): Promise<void> {
    setLocalAlbumSaved(album, saved);
    this.setState({
      library: this.buildMergedLibrarySnapshot(),
    });
  }

  async getPlaylistTracks(playlist: Playlist, onUpdate?: (tracks: Track[]) => void): Promise<Track[]> {
    if (playlist.id === "LM" || playlist.kind === "liked-songs") {
      const localLiked = getLocalLibraryData().likedSongs;
      const remoteLiked = this.lastRemoteLibrary?.likedSongs ?? [];
      const seen = new Set<string>();
      const combined: Track[] = [];
      for (const item of [...localLiked, ...remoteLiked]) {
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        combined.push(item);
      }
      onUpdate?.(combined);
      return combined;
    }
    if (playlist.id.startsWith("shared-playlist:")) {
      const found = getSharedPlaylist(playlist.id);
      if (found) {
        onUpdate?.(found.tracks);
        return found.tracks;
      }
      return [];
    }

    if (isLocalPlaylist(playlist)) {
      const page = await getLocalPlaylistTrackPage(playlist);
      if (page.tracks.length > 0) onUpdate?.(page.tracks);
      return page.tracks;
    }

    const localTracks = getLocalTracksForPlaylist(playlist);
    const mergeLocalTracks = (tracks: Track[]): Track[] => [...tracks, ...localTracks];
    if (!this.dataSource.getPlaylistTracks) return localTracks;
    const tracks = await this.dataSource.getPlaylistTracks(
      playlist,
      (updatedTracks) => onUpdate?.(mergeLocalTracks(updatedTracks)),
    );
    return mergeLocalTracks(tracks);
  }

  async getPlaylistTrackPage(
    playlist: Playlist,
    pageKey?: string,
    onUpdate?: (page: TrackPage) => void,
  ): Promise<TrackPage> {
    if (playlist.id === "LM" || playlist.kind === "liked-songs") {
      const tracks = pageKey ? [] : [...getLocalLibraryData().likedSongs];
      const page = { tracks, hasMore: false };
      if (tracks.length > 0) onUpdate?.(page);
      return page;
    }
    if (playlist.id.startsWith("shared-playlist:")) {
      const found = getSharedPlaylist(playlist.id);
      const tracks = pageKey ? [] : (found?.tracks ?? []);
      const page = { tracks, hasMore: false };
      if (tracks.length > 0) onUpdate?.(page);
      return page;
    }

    if (isLocalPlaylist(playlist)) {
      const page = pageKey ? { tracks: [], hasMore: false } : await getLocalPlaylistTrackPage(playlist);
      if (page.tracks.length > 0) onUpdate?.(page);
      return page;
    }

    const localTracks = pageKey ? [] : getLocalTracksForPlaylist(playlist);
    const mergeLocalTracks = (page: TrackPage): TrackPage => ({
      ...page,
      tracks: [...page.tracks, ...localTracks],
    });

    if (!this.dataSource.getPlaylistTrackPage) {
      const tracks = pageKey
        ? []
        : await this.dataSource.getPlaylistTracks?.(playlist) ?? [];
      const page = mergeLocalTracks({ tracks, hasMore: false });
      if (page.tracks.length > 0) onUpdate?.(page);
      return page;
    }
    const page = await this.dataSource.getPlaylistTrackPage(playlist, pageKey, (updatedPage) => {
      onUpdate?.(pageKey ? updatedPage : mergeLocalTracks(updatedPage));
    });
    return pageKey ? page : mergeLocalTracks(page);
  }

  async getRecommendations(seed: Track): Promise<Track[]> {
    return this.dataSource.getRecommendations?.(seed) ?? [];
  }

  /** Empty when the source cannot answer — the picker falls back to what it remembers. */
  async getPlaylistIdsContainingTrack(track: Track): Promise<string[]> {
    if (!this.dataSource.getPlaylistIdsContainingTrack) return [];
    if (this.state.status === "signed-out") return [];
    return this.dataSource.getPlaylistIdsContainingTrack(track);
  }

  async addTrackToPlaylist(
    track: Track,
    playlist: Playlist,
  ): Promise<"added" | "already-present"> {
    if (track.source === "local" && isLocalPlaylist(playlist)) {
      if (!track.localPath) {
        throw new Error("This song has no file on disk to add.");
      }
      const paths = getLocalPlaylist(playlist.id)?.paths ?? [];
      if (paths.includes(track.localPath)) return "already-present";
      addLocalPlaylistPath(playlist.id, track.localPath);
      return "added";
    }
    const result = addLocalTrackToPlaylist(track, playlist);
    if (result === "added") {
      rememberTrackInPlaylist(track, playlist);
    }
    return result;
  }

  async addTracksToPlaylist(
    tracks: Track[],
    playlist: Playlist,
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ added: number; alreadyPresent: number; failed: number }> {
    let added = 0;
    let alreadyPresent = 0;
    let failed = 0;

    for (const [index, track] of tracks.entries()) {
      try {
        const result = await this.addTrackToPlaylist(track, playlist);
        if (result === "added") added += 1;
        else alreadyPresent += 1;
      } catch (error) {
        failed += 1;
        logInternalError("LibraryController.addTracksToPlaylist item failed", error, {
          trackId: track.id,
          playlistId: playlist.id,
        });
      }
      onProgress?.(index + 1, tracks.length);
    }

    return { added, alreadyPresent, failed };
  }

  async removeTrackFromPlaylist(track: Track, playlist: Playlist): Promise<void> {
    forgetTrackInPlaylist(track, playlist);
    if (track.source === "local" && isLocalPlaylist(playlist)) {
      if (track.localPath) removeLocalPlaylistTrack(playlist.id, track.localPath);
      return;
    }
    removeLocalTrackFromPlaylist(track, playlist);
  }

  async removeTracksFromPlaylist(tracks: Track[], playlist: Playlist): Promise<void> {
    for (const track of tracks) {
      await this.removeTrackFromPlaylist(track, playlist);
    }
  }

  isPlaylistSaved(playlistId: string): boolean {
    const normalizedId = playlistId.replace(/^VL/, "");
    return this.state.library?.playlists.some(
      (playlist) => playlist.id.replace(/^VL/, "") === normalizedId,
    ) ?? false;
  }

  /**
   * Creates a playlist on YouTube Music, or on disk when `local` is set.
   *
   * The two used to be the same button doing only the local half, which is why "Add to
   * playlist" could never target anything you had not already made on the web.
   */
  async createPlaylist(
    title: string,
    _options: { local?: boolean; trackIds?: string[] } = {},
  ): Promise<Playlist> {
    const trimmed = title.trim();
    if (!trimmed) throw new Error("Give the playlist a name.");
    return localPlaylistToPlaylist(createLocalPlaylist(trimmed));
  }

  async renamePlaylist(playlist: Playlist, title: string): Promise<void> {
    const trimmed = title.trim();
    if (!trimmed || trimmed === playlist.title) return;

    if (isLocalPlaylist(playlist)) {
      renameLocalPlaylist(playlist.id, trimmed);
      return;
    }
    const localData = getLocalLibraryData();
    const match = localData.playlists.find((item) => item.id === playlist.id);
    if (match) {
      setLocalPlaylistSaved({ ...match, title: trimmed }, true);
      this.setState({ library: this.buildMergedLibrarySnapshot() });
    }
  }

  /**
   * Sets a playlist's description.
   *
   * Local playlists have nowhere to keep one — they are a list of file paths — so this is a
   * no-op for them rather than an error the caller has to special-case.
   */
  async getPlaylistDescription(playlist: Playlist): Promise<string | null> {
    if (isLocalPlaylist(playlist) || !this.dataSource.getPlaylistDescription) return null;
    return this.dataSource.getPlaylistDescription(playlist);
  }

  async setPlaylistDescription(playlist: Playlist, description: string): Promise<void> {
    if (isLocalPlaylist(playlist)) return;
    if (!this.dataSource.setPlaylistDescription) {
      throw new Error("Playlist descriptions are unavailable.");
    }

    const trimmed = description.trim();
    const previousLibrary = this.state.library;
    if (previousLibrary) {
      this.setState({
        library: {
          ...previousLibrary,
          playlists: previousLibrary.playlists.map((item) =>
            item.id === playlist.id ? { ...item, description: trimmed } : item,
          ),
        },
      });
    }

    try {
      await this.dataSource.setPlaylistDescription(playlist, trimmed);
    } catch (error) {
      if (previousLibrary) this.setState({ library: previousLibrary });
      throw error;
    }
  }

  async deletePlaylist(playlist: Playlist): Promise<void> {
    if (isLocalPlaylist(playlist)) {
      deleteLocalPlaylist(playlist.id);
    } else {
      setLocalPlaylistSaved(playlist, false);
      this.setState({ library: this.buildMergedLibrarySnapshot() });
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("opentune:playlist-deleted", {
          detail: { playlistId: playlist.id },
        }),
      );
    }
  }

  /**
   * Persists a drag-reorder.
   *
   * Local playlists keep their order on disk; YouTube ones are addressed by the row the track
   * sits in, so the caller passes the track that should end up before it — null meaning the
   * top of the list.
   */
  async reorderPlaylistTracks(
    playlist: Playlist,
    movedTrack: Track,
    predecessorTrack: Track | null,
    localIndices?: { from: number; to: number },
  ): Promise<void> {
    if (isLocalPlaylist(playlist)) {
      if (localIndices) {
        reorderLocalPlaylistTracks(playlist.id, localIndices.from, localIndices.to);
      }
      return;
    }
    if (!this.dataSource.reorderPlaylistTracks) return;
    await this.dataSource.reorderPlaylistTracks(playlist, movedTrack, predecessorTrack);
  }

  async setPlaylistSaved(playlist: Playlist, saved: boolean): Promise<void> {
    setLocalPlaylistSaved(playlist, saved);
    this.setState({
      library: this.buildMergedLibrarySnapshot(),
    });
  }

  isTrackLiked(trackId: string): boolean {
    return this.state.library?.likedSongs.some((track) => track.id === trackId) ?? false;
  }

  async setTrackLiked(track: Track, liked: boolean): Promise<void> {
    await this.setTrackRating(track, liked ? "like" : "none");
  }

  /**
   * The rating a track currently has (stored locally on this machine).
   */
  getTrackRating(trackId: string): TrackRating {
    if (this.isTrackLiked(trackId)) return "like";
    return this.dislikedTrackIds.has(trackId) ? "dislike" : "none";
  }

  async setTrackRating(track: Track, rating: TrackRating): Promise<void> {
    if (this.state.pendingLikeTrackIds.has(track.id)) return;

    setLocalTrackLiked(track, rating === "like");
    if (rating === "dislike") this.dislikedTrackIds.add(track.id);
    else this.dislikedTrackIds.delete(track.id);
    this.persistDislikedTrackIds();

    this.setState({
      library: this.buildMergedLibrarySnapshot(),
    });

    if (typeof window !== "undefined" && (rating === "none" || rating === "dislike")) {
      window.dispatchEvent(
        new CustomEvent("opentune:track-unliked", { detail: { trackId: track.id } }),
      );
    }
  }

  private persistDislikedTrackIds(): void {
    try {
      localStorage.setItem(
        DISLIKED_TRACKS_STORAGE_KEY,
        JSON.stringify([...this.dislikedTrackIds]),
      );
    } catch {
      // Quota or privacy mode: the rating still reached YouTube, only the local mirror is lost.
    }
    /*
     * And durably, outside webview storage. YouTube keeps the rating but exposes no way to read
     * dislikes back, so this list is the only record that exists anywhere — losing it is not
     * something a resync can undo.
     */
    void setAppSetting(DISLIKED_TRACKS_STORAGE_KEY, [...this.dislikedTrackIds]);
  }

  private setFailure(message: string, error: unknown) {
    logInternalError("LibraryController operation failed", error);
    const detail = error instanceof Error ? error.message : String(error);
    this.setState({
      status: "error",
      error: detail && detail !== "[object Object]" ? `${message}\n\n${detail}` : message,
      authPrompt: null,
    });
  }

  private setState(partial: Partial<LibraryState>) {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) listener();
  }
}
