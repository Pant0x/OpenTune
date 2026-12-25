import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { LayoutGroup, MotionConfig } from "motion/react";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import type { Album, Artist, Playlist, SearchResults, Track } from "../datasource/types";
import {
  buildOpenTuneAlbumDeepLink,
  buildOpenTuneArtistDeepLink,
  buildOpenTuneProfileDeepLink,
  buildOpenTuneTrackDeepLink,
  looksLikeOpenTuneLink,
  looksLikeYouTubeLink,
  parseOpenTuneProfileLink,
} from "../datasource/youtube/links";
import { WebAppBanner } from "./components/WebAppBanner";
import { useDisableContextMenu } from "./hooks/useDisableContextMenu";
import { useZoom } from "./hooks/useZoom";
import { ZoomHudOverlay } from "./components/ZoomMeter";
import { HomePage } from "./pages/HomePage";
import { Oneko } from "./components/Oneko";

/*
 * Every page used to be statically imported, so the whole app — settings, lyrics, all four
 * browse views — was parsed before the first frame could paint. Only Home is reachable at
 * startup, so the rest load on first navigation.
 *
 * The chunks come off local disk in a Tauri app, not the network, so the win here is startup
 * parse/compile time rather than transfer size. Each page is a named export, hence the
 * default-shim; `lazy` requires a module whose default is the component.
 */
const AlbumView = lazy(() => import("./pages/AlbumView").then((m) => ({ default: m.AlbumView })));
const ArtistView = lazy(() => import("./pages/ArtistView").then((m) => ({ default: m.ArtistView })));
const DiscographyPage = lazy(() =>
  import("./pages/DiscographyPage").then((m) => ({ default: m.DiscographyPage })));
const PlaylistView = lazy(() =>
  import("./pages/PlaylistView").then((m) => ({ default: m.PlaylistView })));
const RelatedPage = lazy(() =>
  import("./pages/RelatedPage").then((m) => ({ default: m.RelatedPage })));
const SearchResultsPage = lazy(() =>
  import("./pages/SearchResultsPage").then((m) => ({ default: m.SearchResultsPage })));
const LibraryPage = lazy(() =>
  import("./pages/LibraryPage").then((m) => ({ default: m.LibraryPage })),
);
const HistoryPage = lazy(() =>
  import("./pages/HistoryPage").then((m) => ({ default: m.HistoryPage })),
);
const LocalFilesPage = lazy(() =>
  import("./pages/LocalFilesPage").then((m) => ({ default: m.LocalFilesPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const ProfilePage = lazy(() =>
  import("./pages/ProfilePage").then((m) => ({ default: m.ProfilePage })));
const LyricsView = lazy(() => import("./pages/LyricsView").then((m) => ({ default: m.LyricsView })));
const NowPlayingFullscreenView = lazy(() => import("./pages/NowPlayingFullscreenView").then((m) => ({ default: m.NowPlayingFullscreenView })));
const ReleasesPage = lazy(() => import("./pages/ReleasesPage").then((m) => ({ default: m.ReleasesPage })));
const SongPage = lazy(() => import("./pages/SongPage").then((m) => ({ default: m.SongPage })));
import { TrackContextMenuProvider } from "./components/TrackContextMenu";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PlaylistContextMenuProvider } from "./components/PlaylistContextMenu";
import { VolumeSyncBridge } from "./components/player/VolumeSyncBridge";
import { AndroidMediaSessionBridge } from "../lib/androidMediaBridge";
import { MobileNowPlayingSheet } from "./components/player/MobileNowPlayingSheet";
import { AuthModal, OPEN_AUTH_MODAL_EVENT } from "./components/AuthModal";
import { ProfilePopupModal, type ViewedUserProfile } from "./components/ProfilePopupModal";
import { AlbumNavigationProvider, ArtistNavigationProvider, SongNavigationProvider } from "./components/ArtistLinks";
import { TitleBar } from "./components/TitleBar";
import { PlayerBar } from "./components/player/PlayerBar";
import { QueuePanel } from "./components/player/QueuePanel";
import { ListeningActivityPanel } from "./components/ListeningActivityPanel";
import { MiniWindowSync } from "./components/player/MiniWindowSync";
import {
  readQueuePanelWidth,
  useQueuePanelCollapsed,
  writeQueuePanelWidth,
} from "./settings/queuePanel";
import {
  readSidebarWidth,
  writeSidebarWidth,
} from "./settings/sidebarMode";
import { useNativeWindowControls } from "./settings/windowControls";
import { readAutoplaySimilar } from "./settings/playbackPreferences";

/** Wide enough for a 44px cover plus breathing room, matching the sidebar rail's feel. */
const COLLAPSED_QUEUE_WIDTH = 62;
import { Layout } from "./components/Layout";
import type { AppViewState } from "./types/tab";
import {
  libraryController,
  playerController,
  searchController,
  useLibraryState,
  usePlayerSelector,
  shallowEqual,
} from "../player/playerStore";
import { clearAppSession, hydrateAppSessionAsync, hydrateLastPlayedTrackAsync, saveAppSession } from "../player/appSession";
import { readSessionRestoreEnabled } from "./settings/sessionRestore";
import { useMediaSession } from "../player/useMediaSession";
import { playerUIStore, usePlayerUIState } from "./stores/playerUIStore";
import {
  clearAppSettings,
  getAppSetting,
  removeAppSetting,
  setAppSetting,
} from "../internal/appSettings";
import { clearCache } from "../internal/cache";
import {
  Onboarding,
  OnboardingCompleteToast,
  OnboardingWelcome,
  nextOnboardingStep,
  previousOnboardingStep,
  type OnboardingStep,
} from "./components/Onboarding";
import { useReduceMotion } from "./settings/renderEffects";

import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { parsePlaylistShareLink, registerSharedPlaylist } from "../player/playlistShare";
import { importSpotifyPlaylist } from "../player/playlistTransfer";
import { isTauriEnvironment } from "../lib/oauthService";
import { useAuthProfile } from "../lib/authProfile";
import { initCloudLibrarySync } from "../player/cloudLibrarySync";
import { enterGuestMode, exitGuestMode, useGuestMode } from "../lib/guestMode";
import { logInternalWarn } from "../internal/logging";
import { setAutostartEnabled } from "./settings/autostart";
import {
  eventMatchesShortcut,
  useKeyboardShortcuts,
} from "./settings/keyboardShortcuts";
import { persistMainWindowGeometry } from "./settings/mainWindowGeometry";
import { hydratePlaybackSettings } from "../player/playbackSettings";
import { UpdateToast } from "./components/UpdateToast";
import { checkForUpdates, isUpdateSnoozed, type UpdateInfo } from "../internal/updateChecker";
const ONBOARDING_COMPLETE_KEY = "amber:onboarding-complete";
const ONBOARDING_COMPLETE_SETTING_KEY = "onboardingComplete";
const MOUSE_BACK_BUTTON = 3;
const MOUSE_FORWARD_BUTTON = 4;
/** How often the session is written purely to keep the restored playback position fresh. */
const SESSION_HEARTBEAT_MS = 5000;
const SLEEP_RECOVERY_TIMER_INTERVAL_MS = 15000;
const SLEEP_RECOVERY_TIMER_DRIFT_MS = 60000;

/**
 * How many pages back navigation history remembers.
 */
const MAX_NAVIGATION_HISTORY = 50;

function pushNavigationState(
  entries: readonly AppViewState[],
  state: AppViewState,
): AppViewState[] {
  return [...entries, state].slice(-MAX_NAVIGATION_HISTORY);
}

function getNavigationKey(state: AppViewState): string {
  switch (state.view) {
    case "album":
      return `album:${state.album?.id ?? ""}`;
    case "song":
      return `song:${state.song?.id ?? ""}`;
    case "artist":
      return `artist:${state.artist?.id ?? state.artist?.name ?? ""}`;
    case "discography":
      return `discography:${state.artist?.id ?? state.artist?.name ?? ""}`;
    case "releases":
      return "releases";
    case "playlist":
      return `playlist:${state.playlist?.id ?? ""}`;
    case "related":
      return `related:${state.relatedTrack?.id ?? ""}`;
    case "search":
      return `search:${state.searchQuery ?? ""}`;
    case "home":
      return "home";
    case "history":
      return "history";
    case "browse":
      return `browse:${state.browseTab ?? "explore"}`;
    case "library":
      return "library";
    case "local-files":
      return "local-files";
    case "settings":
      return "settings";
    case "profile":
      return "profile";
  }
}



function readLocalOnboardingComplete(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_COMPLETE_KEY) === "true";
  } catch {
    return false;
  }
}

function saveLocalOnboardingComplete(): void {
  try {
    localStorage.setItem(ONBOARDING_COMPLETE_KEY, "true");
  } catch {
    // Durable app settings are the source of truth.
  }
}

function clearLocalOnboardingComplete(): void {
  try {
    localStorage.removeItem(ONBOARDING_COMPLETE_KEY);
  } catch {
    // Durable app settings are the source of truth.
  }
}


export default function App() {
  useDisableContextMenu();
  useZoom();
  const libraryState = useLibraryState();
  /*
   * Only the three fields the root actually reads. Selecting the whole state here made the
   * application's largest component a subscriber to every field of it, including volume —
   * which commits on every pointer move of the slider. Narrowing it is also self-enforcing:
   * reading a field that is not selected is a type error rather than stale data.
   */
  const playerState = usePlayerSelector(
    (state) => ({
      currentTrack: state.currentTrack,
      status: state.status,
      error: state.error,
    }),
    shallowEqual,
  );
  const playerUIState = usePlayerUIState();
  const keyboardShortcuts = useKeyboardShortcuts();
  // The stylesheet kills CSS animation via !important; this is the JS half. Motion writes
  // inline styles, so no stylesheet can reach it — and its own `useReducedMotion` reads the
  // OS media query alone, which is why this is the app's hook and not that one.
  const reduceMotion = useReduceMotion();

  const [isWindowMaximizedOrFullscreen, setIsWindowMaximizedOrFullscreen] = useState(true);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [isToastDismissed, setIsToastDismissed] = useState(false);
  const [webAppDeepLink, setWebAppDeepLink] = useState("opentune://home");

  // Background check for updates 4 seconds after app starts
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const update = await checkForUpdates();
        if (active && update && !isUpdateSnoozed(update.version)) {
          setAvailableUpdate(update);
        }
      } catch (err) {
        logInternalWarn("App startup update check failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, 4000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  // The window is transparent so the app root can round its own corners. When the window
  // is maximised or fullscreen those corners would expose the desktop, so drop the radius.
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const appWindow = getCurrentWindow();
    let disposed = false;

    const syncWindowRadius = async () => {
      try {
        const [maximized, fullscreen] = await Promise.all([
          appWindow.isMaximized(),
          invoke<boolean>("app_is_fullscreen").catch(() => appWindow.isFullscreen()),
        ]);
        if (disposed) return;
        const isMaxOrFs = Boolean(maximized || fullscreen);
        setIsWindowMaximizedOrFullscreen(isMaxOrFs);
        document.documentElement.toggleAttribute(
          "data-window-maximized",
          isMaxOrFs,
        );
        document.body.style.backgroundColor = isMaxOrFs ? "#000" : "transparent";
      } catch (error) {
        logInternalWarn("App.syncWindowRadius failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    void syncWindowRadius();
    window.addEventListener("resize", syncWindowRadius);
    const unlistenResized = appWindow.onResized(() => void syncWindowRadius());

    return () => {
      disposed = true;
      window.removeEventListener("resize", syncWindowRadius);
      void unlistenResized.then((unlisten) => unlisten());
    };
  }, []);

  const [isHtml5Fullscreen, setIsHtml5Fullscreen] = useState(false);

  useEffect(() => {
    const handleFsChange = () => {
      const isFs = Boolean(
        document.fullscreenElement ||
        (document as any).webkitFullscreenElement ||
        (document as any).mozFullScreenElement ||
        (document as any).msFullscreenElement
      );
      setIsHtml5Fullscreen(isFs);
      document.documentElement.toggleAttribute("data-window-maximized", isFs);
    };

    document.addEventListener("fullscreenchange", handleFsChange);
    document.addEventListener("webkitfullscreenchange", handleFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFsChange);
      document.removeEventListener("webkitfullscreenchange", handleFsChange);
    };
  }, []);

  const wasMaximizedBeforeFullscreenRef = useRef(false);
  const isFullscreenActive =
    playerUIState.isLyricsFullscreen ||
    playerUIState.isNowPlayingFullscreen ||
    isHtml5Fullscreen;

  // Real OS fullscreen for Lyrics fullscreen, Now Playing fullscreen, and HTML5 video fullscreen:
  // Uses custom native Win32 atomic fullscreen to eliminate the minimize/shrink artifact
  // while ensuring the Windows taskbar is 100% covered and blue accent border is removed.
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const win = getCurrentWindow();
    const syncFullscreen = async () => {
      try {
        const isCurrentFs = await invoke<boolean>("app_is_fullscreen")
          .catch(() => win.isFullscreen().catch(() => false));

        if (isFullscreenActive) {
          if (!isCurrentFs) {
            await invoke("app_set_fullscreen", { fullscreen: true })
              .catch(async () => {
                const isMax = await win.isMaximized().catch(() => false);
                wasMaximizedBeforeFullscreenRef.current = isMax;
                await win.setFullscreen(true).catch(() => {});
              });
            await win.setFocus().catch(() => {});
            if (typeof window !== "undefined") {
              window.focus();
              document.body?.focus();
            }
          }
        } else {
          if (isCurrentFs) {
            await invoke("app_set_fullscreen", { fullscreen: false })
              .catch(async () => {
                await win.setFullscreen(false).catch(() => {});
                if (wasMaximizedBeforeFullscreenRef.current) {
                  await win.maximize().catch(() => {});
                  wasMaximizedBeforeFullscreenRef.current = false;
                }
              });
            await win.setFocus().catch(() => {});
            if (typeof window !== "undefined") {
              window.focus();
            }
          }
        }
      } catch (error) {
        logInternalWarn("App.syncFullscreen failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    void syncFullscreen();
  }, [isFullscreenActive]);

  const [currentView, setCurrentView] = useState<AppViewState>({ view: "home" });
  const [navigationHistory, setNavigationHistory] = useState<AppViewState[]>([]);
  const [forwardHistory, setForwardHistory] = useState<AppViewState[]>([]);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const { profile: cloudProfile, updateUsername } = useAuthProfile();
  const isGuestMode = useGuestMode();
  const needsFullScreenAuth =
    (!cloudProfile && !isGuestMode) ||
    Boolean(cloudProfile?.needsUsernameOnboarding);

  useEffect(() => {
    const openAuthModal = () => setIsAuthModalOpen(true);
    window.addEventListener(OPEN_AUTH_MODAL_EVENT, openAuthModal);
    return () => window.removeEventListener(OPEN_AUTH_MODAL_EVENT, openAuthModal);
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [queuePanelWidth, setQueuePanelWidth] = useState(readQueuePanelWidth);

  useEffect(() => {
    const handleSidebarWidthChange = () => setSidebarWidth(readSidebarWidth());
    const handleQueuePanelWidthChange = () => setQueuePanelWidth(readQueuePanelWidth());
    window.addEventListener("sidebar-width-change", handleSidebarWidthChange);
    window.addEventListener("queue-panel-width-change", handleQueuePanelWidthChange);
    return () => {
      window.removeEventListener("sidebar-width-change", handleSidebarWidthChange);
      window.removeEventListener("queue-panel-width-change", handleQueuePanelWidthChange);
    };
  }, []);

  const handleSidebarWidthChange = useCallback((newWidth: number) => {
    setSidebarWidth(newWidth);
    writeSidebarWidth(newWidth);
  }, []);

  const handleQueuePanelWidthChange = useCallback((newWidth: number) => {
    setQueuePanelWidth(newWidth);
    writeQueuePanelWidth(newWidth);
  }, []);

  const isQueuePanelCollapsed = useQueuePanelCollapsed();
  const nativeWindowControls = useNativeWindowControls();
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(() =>
    readLocalOnboardingComplete() ? true : null
  );
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep | null>(null);
  const [, setOnboardingSearchQuery] = useState("");
  const [showOnboardingComplete, setShowOnboardingComplete] = useState(false);
  const [showOnboardingWelcome, setShowOnboardingWelcome] = useState(false);


  useEffect(() => {
    let cancelled = false;
    void hydratePlaybackSettings().then((settings) => {
      if (cancelled) return;
      playerController.applyPlaybackSettings(settings);
    });

    // If initial sync did not restore a track (e.g. localStorage was cold or uncommitted), hydrate from disk setting
    if (readSessionRestoreEnabled() && !playerController.getState().currentTrack) {
      void hydrateAppSessionAsync().then((diskSession) => {
        if (cancelled) return;
        if (diskSession?.player?.currentTrack && !playerController.getState().currentTrack) {
          playerController.restoreSession({
            ...diskSession.player,
            status: "paused",
          });
          return;
        }
        void hydrateLastPlayedTrackAsync().then((lastTrack) => {
          if (cancelled || !lastTrack || playerController.getState().currentTrack) return;
          playerController.restoreSession({
            currentTrack: lastTrack,
            history: [],
            queue: [lastTrack],
            queueIndex: 0,
            status: "paused",
            positionSec: 0,
            volume: 1,
            muted: false,
            autoplayEnabled: readAutoplaySimilar(),
            playbackOrderMode: "in-order",
            shuffleEnabled: false,
            isPlaylistMode: false,
          });
        });
      });
    }

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cleanup: (() => void) | null = null;
    let cancelled = false;

    void persistMainWindowGeometry().then((unlisten) => {
      if (cancelled) {
        unlisten();
        return;
      }
      cleanup = unlisten;
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);
  const lastErrorAlertRef = useRef<string | null>(null);
  const sessionStateRef = useRef({ currentView, navigationHistory, forwardHistory });
  const sessionPersistenceDisabledRef = useRef(false);
  const sleepRecoveryLastTickRef = useRef(Date.now());
  const sleepRecoveryReloadingRef = useRef(false);
  sessionStateRef.current = { currentView, navigationHistory, forwardHistory };
  const persistAppSession = useCallback(() => {
    if (sessionPersistenceDisabledRef.current) return;
    const current = sessionStateRef.current;
    saveAppSession({
      version: 2,
      view: {
        ...current.currentView,
        searchLoading: false,
      },
      history: current.navigationHistory.slice(-10),
      forwardHistory: current.forwardHistory.slice(-10),
      player: playerController.exportSession(),
    });
  }, []);

  const canNavigateBack = navigationHistory.length > 0;
  const canNavigateForward = forwardHistory.length > 0;

  const navigateToView = useCallback((nextState: AppViewState) => {
    playerUIStore.setLyricsOpen(false);
    setCurrentView((current) => {
      if (getNavigationKey(current) === getNavigationKey(nextState)) {
        return nextState;
      }
      setNavigationHistory((prev) => pushNavigationState(prev, current));
      setForwardHistory([]);
      return nextState;
    });
  }, []);

  const handleNavigateBack = useCallback(() => {
    playerUIStore.setLyricsOpen(false);
    setNavigationHistory((prevBack) => {
      if (prevBack.length === 0) return prevBack;
      const previous = prevBack[prevBack.length - 1];
      const newBack = prevBack.slice(0, -1);
      setCurrentView((current) => {
        setForwardHistory((prevForward) => [current, ...prevForward]);
        return previous;
      });
      return newBack;
    });
  }, []);

  const handleNavigateForward = useCallback(() => {
    playerUIStore.setLyricsOpen(false);
    setForwardHistory((prevForward) => {
      if (prevForward.length === 0) return prevForward;
      const next = prevForward[0];
      const newForward = prevForward.slice(1);
      setCurrentView((current) => {
        setNavigationHistory((prevBack) => pushNavigationState(prevBack, current));
        return next;
      });
      return newForward;
    });
  }, []);

  const markOnboardingComplete = useCallback((showCompleteToast: boolean) => {
    saveLocalOnboardingComplete();
    setOnboardingComplete(true);
    setOnboardingStep(null);
    setShowOnboardingWelcome(false);
    if (showCompleteToast) setShowOnboardingComplete(true);
    void setAppSetting(ONBOARDING_COMPLETE_SETTING_KEY, true);
  }, []);

  useEffect(() => {
    let active = true;

    const loadOnboardingCompletion = async () => {
      if (readLocalOnboardingComplete()) {
        markOnboardingComplete(false);
        return;
      }

      const storedComplete = await getAppSetting<boolean>(ONBOARDING_COMPLETE_SETTING_KEY);
      if (!active) return;

      if (storedComplete === true) {
        markOnboardingComplete(false);
        return;
      }

      if (!active) return;
      setOnboardingComplete(false);
      setOnboardingStep("open-search");
      setShowOnboardingWelcome(true);
    };

    void loadOnboardingCompletion();
    return () => {
      active = false;
    };
  }, [markOnboardingComplete]);

  useMediaSession(playerState, playerController);

  const activeViewKey = [
    currentView.view,
    currentView.album?.id,
    currentView.artist?.id,
    currentView.playlist?.id,
    currentView.searchQuery,
  ].filter(Boolean).join(":");

  const handleNavigateHome = () => {
    navigateToView({ view: "home" });
  };

  useEffect(() => {
    void libraryController.initialize();
  }, []);

  useEffect(() => {
    initCloudLibrarySync();
  }, []);

  useEffect(() => {
    if (libraryState.status !== "error" || !libraryState.error) return;
    const message = `Library sync failed:\n\n${libraryState.error}`;
    if (lastErrorAlertRef.current === message) return;
    lastErrorAlertRef.current = message;
    logInternalWarn("App library error", { error: libraryState.error });
  }, [libraryState.error, libraryState.status]);

  useEffect(() => {
    if (playerState.status !== "error" || !playerState.error) return;
    const message = `Playback failed:\n\n${playerState.error}`;
    if (lastErrorAlertRef.current === message) return;
    lastErrorAlertRef.current = message;
    logInternalWarn("App playback error", { error: playerState.error });
  }, [playerState.error, playerState.status]);

  /*
   * A heartbeat, not the primary persistence path.
   *
   * Every change to the tabs or the player session is already written by the effect below, and
   * `beforeunload` catches a clean exit. All this adds is `positionSec` freshness for a restore
   * after a crash or a kill — so it ran every second, rebuilding every tab's full queue and
   * history into a multi-megabyte object graph, stringifying it and writing it synchronously,
   * for a field that only has to be roughly right.
   *
   * At five seconds a hard kill costs at most five seconds of playback position.
   */
  useEffect(() => {
    /*
     * Only while playing. The one field this heartbeat exists to keep fresh is `positionSec`,
     * and a paused or idle player's position does not move — so on a machine sitting on the
     * home page it was rebuilding and stringifying every tab's queue and history, on a timer,
     * to write back a number that was already correct. The effect below still persists on
     * every real change, and the teardown here still writes on the way out.
     */
    const intervalId = playerState.status === "playing"
      ? window.setInterval(persistAppSession, SESSION_HEARTBEAT_MS)
      : 0;
    window.addEventListener("beforeunload", persistAppSession);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("beforeunload", persistAppSession);
      persistAppSession();
    };
  }, [persistAppSession, playerState.status]);

  useEffect(() => {
    return playerController.subscribe(persistAppSession);
  }, [persistAppSession]);

  useEffect(() => {
    persistAppSession();
  }, [currentView, persistAppSession]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unlistenPromise = listen("main-window-recovery-reload", persistAppSession);
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [persistAppSession]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | null = null;
    void getCurrentWindow().onCloseRequested(() => {
      persistAppSession();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [persistAppSession]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unlistenPromise = listen("os-close-requested", persistAppSession);
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [persistAppSession]);

  useEffect(() => {
    sleepRecoveryLastTickRef.current = Date.now();

    const resetSleepTimerOnVisible = () => {
      if (document.visibilityState === "visible") {
        sleepRecoveryLastTickRef.current = Date.now();
      }
    };
    document.addEventListener("visibilitychange", resetSleepTimerOnVisible);

    const intervalId = window.setInterval(() => {
      const now = Date.now();
      const elapsed = now - sleepRecoveryLastTickRef.current;
      sleepRecoveryLastTickRef.current = now;

      if (
        elapsed < SLEEP_RECOVERY_TIMER_INTERVAL_MS + SLEEP_RECOVERY_TIMER_DRIFT_MS
        || document.visibilityState === "hidden"
        || sleepRecoveryReloadingRef.current
      ) {
        return;
      }

      sleepRecoveryReloadingRef.current = true;
      persistAppSession();
      window.location.reload();
    }, SLEEP_RECOVERY_TIMER_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", resetSleepTimerOnVisible);
    };
  }, [persistAppSession]);

  const handleDeleteAllAppData = useCallback(async () => {
    sessionPersistenceDisabledRef.current = true;
    playerUIStore.setLyricsOpen(false);
    setIsSearchOpen(false);
    setOnboardingComplete(null);
    setOnboardingStep(null);
    setShowOnboardingComplete(false);
    setShowOnboardingWelcome(false);

    setCurrentView({ view: "home" });
    setNavigationHistory([]);
    setForwardHistory([]);
    clearAppSession();

    const results = await Promise.allSettled([
      setAutostartEnabled(false),
      libraryController.signOut(),
      clearCache(),
      clearAppSettings(),
    ]);

    try {
      localStorage.clear();
    } catch {
      clearLocalOnboardingComplete();
      clearAppSession();
    }

    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      throw failed.reason;
    }
  }, []);

  useEffect(() => {
    if (!playerState.currentTrack && playerUIState.isLyricsOpen) {
      playerUIStore.setLyricsOpen(false);
    }
    if (!playerState.currentTrack && playerUIState.isNowPlayingFullscreen) {
      playerUIStore.setNowPlayingFullscreen(false);
    }
  }, [playerState.currentTrack, playerUIState.isLyricsOpen, playerUIState.isNowPlayingFullscreen]);

  useEffect(() => {
    const normalizePlaylistId = (id: string) => id.replace(/^VL/, "");
    const handlePlaylistDeleted = (event: Event) => {
      const deletedId = (event as CustomEvent<{ playlistId?: string }>).detail?.playlistId;
      if (!deletedId) return;
      const targetNorm = normalizePlaylistId(deletedId);
      const matchesDeleted = (state: AppViewState) =>
        state.view === "playlist" && Boolean(state.playlist?.id) && normalizePlaylistId(state.playlist!.id) === targetNorm;

      setNavigationHistory((prev) => prev.filter((item) => !matchesDeleted(item)));
      setForwardHistory((prev) => prev.filter((item) => !matchesDeleted(item)));
      setCurrentView((current) =>
        matchesDeleted(current) ? { title: "Library", view: "library" } : current,
      );
    };
    window.addEventListener("opentune:playlist-deleted", handlePlaylistDeleted);
    return () => window.removeEventListener("opentune:playlist-deleted", handlePlaylistDeleted);
  }, []);

  const handleNavigateAlbum = (album: Album) => {
    playerUIStore.setLyricsOpen(false);
    playerUIStore.setNowPlayingFullscreen(false);
    navigateToView({
      title: album.title,
      view: "album",
      album,
    });
  };

  const handleNavigateAlbumForTrack = async (track: Track) => {
    if (track.albumId) {
      handleNavigateAlbum({
        id: track.albumId,
        title: track.album ?? "Album",
        artist: track.artist ?? "",
        artists: track.artists,
        artworkUrl: track.artworkUrl,
        year: track.year,
        releaseDate: track.releaseDate,
        releaseType: track.releaseType || "album",
      });
      return;
    }

    if (!track.album) {
      handleNavigateAlbum({
        id: track.id,
        title: track.title,
        artist: track.artist ?? "",
        artists: track.artists,
        artworkUrl: track.artworkUrl,
        releaseType: "single",
        year: track.year,
        releaseDate: track.releaseDate,
      });
      return;
    }

    const query = [track.album, track.artist].filter(Boolean).join(" ").trim();
    if (!query) {
      handleNavigateAlbum({
        id: track.id,
        title: track.album || track.title,
        artist: track.artist ?? "",
        artists: track.artists,
        artworkUrl: track.artworkUrl,
        releaseType: "single",
        year: track.year,
        releaseDate: track.releaseDate,
      });
      return;
    }

    try {
      const results = await searchController.search(query);
      const album = results?.albums?.[0];
      if (album) {
        handleNavigateAlbum(album);
        return;
      }
    } catch (error) {
      logInternalWarn("App.handleNavigateAlbumForTrack failed", {
        trackId: track.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    handleNavigateAlbum({
      id: track.id,
      title: track.album || track.title,
      artist: track.artist ?? "",
      artists: track.artists,
      artworkUrl: track.artworkUrl,
      releaseType: "single",
      year: track.year,
      releaseDate: track.releaseDate,
    });
  };

  const handleNavigateSong = (song: Track) => {
    void handleNavigateAlbumForTrack(song);
  };

  const handleNavigateArtist = (artist: Artist) => {
    playerUIStore.setLyricsOpen(false);
    playerUIStore.setNowPlayingFullscreen(false);
    if (!artist.id) {
      const fallbackToSearch = () => handleSearch(artist.name);
      void searchController.search(artist.name)
        .then((results) => {
          const normalizedName = artist.name.trim().toLocaleLowerCase();
          const resolved = results.artists.find(
            (candidate) => candidate.name.trim().toLocaleLowerCase() === normalizedName,
          ) ?? results.artists.find((candidate) => {
            const candidateName = candidate.name.trim().toLocaleLowerCase();
            return candidateName.includes(normalizedName)
              || normalizedName.includes(candidateName);
          }) ?? results.artists[0];

          if (resolved) {
            handleNavigateArtist(resolved);
            return;
          }

          fallbackToSearch();
        })
        .catch(fallbackToSearch);
      return;
    }

    navigateToView({
      view: "artist",
      artist,
      title: artist.name,
    });
  };

  const handleNavigateDiscography = (artist: Artist, releases?: Album[]) => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({
      title: `${artist.name} - Discography`,
      view: "discography",
      artist,
      releases,
    });
  };

  const handleConnectionRestored = useCallback(async () => {
    await libraryController.recoverConnection();
  }, []);

  const handleNavigatePlaylist = (playlist: Playlist) => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({
      title: playlist.title,
      view: "playlist",
      playlist,
    });
  };

  const handleNavigateRelated = (track: Track) => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({
      title: `Related to ${track.title}`,
      view: "related",
      relatedTrack: track,
    });
  };

  const handleSignIn = async () => {
    try {
      await libraryController.signIn();
    } catch {
      // handled in controller
    }
  };

  const handleOpenLink = async (url: string): Promise<boolean> => {
    const sharedProfile = parseOpenTuneProfileLink(url);
    if (sharedProfile) {
      setWebAppDeepLink(buildOpenTuneProfileDeepLink(sharedProfile));
      setViewedProfile(sharedProfile);
      setIsProfileModalOpen(true);
      return true;
    }

    try {
      const parsedShare = parsePlaylistShareLink(url);
      if (parsedShare) {
        if (parsedShare.type === "data") {
          const rawData = (() => {
            try {
              return new URL(url).searchParams.get("data");
            } catch {
              return null;
            }
          })();
          if (rawData) setWebAppDeepLink(`opentune://playlist?data=${rawData}`);
          const playlist = registerSharedPlaylist(parsedShare.data);
          handleNavigatePlaylist(playlist);
          return true;
        }
        if (parsedShare.type === "youtube") {
          const cleanId = parsedShare.playlistId.replace(/^VL/, "");
          setWebAppDeepLink(
            `opentune://playlist?yt=${encodeURIComponent(cleanId)}${parsedShare.name ? `&name=${encodeURIComponent(parsedShare.name)}` : ""}`,
          );
          const saved = libraryController.getState().library?.playlists.find(
            (item) => item.id.replace(/^VL/, "") === cleanId,
          );
          handleNavigatePlaylist(saved ?? {
            id: `VL${cleanId}`,
            title: parsedShare.name || "YouTube Playlist",
            owner: "",
          });
          return true;
        }
        if (parsedShare.type === "spotify") {
          try {
            const spotifyUrl = url.startsWith("http")
              ? url
              : `https://open.spotify.com/playlist/${parsedShare.playlistId}`;
            const imported = await importSpotifyPlaylist(spotifyUrl);
            if (imported) {
              const playlist = registerSharedPlaylist({
                v: 1,
                name: imported.title,
                artworkUrl: imported.artworkUrl,
                tracks: imported.tracks.map((t) => ({
                  id: t.id,
                  title: t.title,
                  artist: t.artist || "Unknown artist",
                  album: t.album,
                  durationSec: t.durationSec,
                  artworkUrl: t.artworkUrl,
                  source: "spotify",
                })),
              });
              handleNavigatePlaylist(playlist);
              return true;
            }
          } catch (e) {
            logInternalWarn("Failed to import spotify shared playlist", { url, error: e });
          }
        }
      }
    } catch (e) {
      logInternalWarn("Error handling share link", { url, error: e });
    }

    // Handle direct opentune://watch?v=<id>&t=<sec> handoff from OpenTune Web (including SoundCloud & timestamp seek)
    if (/^opentune:\/\/(?:watch|track)/i.test(url.trim())) {
      try {
        const parsed = new URL(url.trim().replace(/^opentune:\/\//i, "https://opentune.local/"));
        const targetId = parsed.searchParams.get("v") || parsed.searchParams.get("id");
        const startSec = Number(parsed.searchParams.get("t") || 0);
        if (targetId) {
          playerUIStore.setLyricsOpen(false);
          setWebAppDeepLink(buildOpenTuneTrackDeepLink(targetId, startSec > 0 ? startSec : undefined));
          await playerController.playTrackById(targetId);
          if (Number.isFinite(startSec) && startSec > 0) {
            window.setTimeout(() => {
              void playerController.seekTo(startSec);
            }, 600);
          }
          return true;
        }
      } catch {
        // Fall through to generic resolver below.
      }
    }

    let resolved: Awaited<ReturnType<typeof libraryController.resolveLink>> = null;
    try {
      resolved = await libraryController.resolveLink(url);
    } catch {
      return false;
    }
    if (!resolved) return false;

    playerUIStore.setLyricsOpen(false);
    if (resolved.kind === "track") {
      setWebAppDeepLink(buildOpenTuneTrackDeepLink(resolved.id));
      await playerController.playTrackById(resolved.id);
      return true;
    }

    if (resolved.kind === "artist") {
      setWebAppDeepLink(buildOpenTuneArtistDeepLink(resolved.id));
      const page = await libraryController.getArtist(resolved.id);
      handleNavigateArtist(page.artist);
      return true;
    }

    if (resolved.kind === "album") {
      setWebAppDeepLink(buildOpenTuneAlbumDeepLink(resolved.id));
      const stub: Album = { id: resolved.id, title: "Album", artist: "" };
      const tracks = await libraryController.getAlbumTracks(stub).catch(() => [] as Track[]);
      handleNavigateAlbum({
        ...stub,
        title: tracks[0]?.album ?? stub.title,
        artist: tracks[0]?.artist ?? "",
        artworkUrl: tracks[0]?.artworkUrl,
      });
      return true;
    }

    const cleanListId = resolved.id.replace(/^VL/, "");
    setWebAppDeepLink(`opentune://playlist?yt=${encodeURIComponent(cleanListId)}`);
    const saved = libraryController.getState().library?.playlists.find(
      (item) => item.id.replace(/^VL/, "") === cleanListId,
    );
    handleNavigatePlaylist(saved ?? {
      id: resolved.id,
      title: "Playlist",
      owner: "",
    });
    return true;
  };

  useEffect(() => {
    if (!isTauriEnvironment()) {
      const checkWebUrl = () => {
        const params = new URLSearchParams(window.location.search);
        const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
        const shouldOpen =
          params.has("v") ||
          params.has("id") ||
          params.has("album") ||
          params.has("artist") ||
          params.has("list") ||
          params.has("yt") ||
          params.has("spotify") ||
          params.has("data") ||
          params.has("handle") ||
          params.has("profile") ||
          path === "/watch" ||
          path === "/track" ||
          path === "/album" ||
          path === "/artist" ||
          path === "/playlist" ||
          path === "/profile" ||
          path.startsWith("/browse/") ||
          path.startsWith("/channel/");
        if (shouldOpen) {
          void handleOpenLink(window.location.href);
        }
      };
      checkWebUrl();
      window.addEventListener("popstate", checkWebUrl);
      return () => window.removeEventListener("popstate", checkWebUrl);
    }

    // 1. Cold launch initial deep link (e.g. app opened by clicking opentune:// link)
    void invoke<string | null>("get_initial_deep_link")
      .then((initialLink) => {
        if (initialLink) {
          void handleOpenLink(initialLink);
        }
      })
      .catch((err) => {
        logInternalWarn("Failed to get initial deep link", { error: err });
      });

    // 2. Warm launch deep link received via single-instance event
    const unlistenPromise = listen<string>("deep-link-received", (event) => {
      if (event.payload) {
        void handleOpenLink(event.payload);
      }
    });

    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  const handleSearch = (query: string) => {
    playerUIStore.setLyricsOpen(false);

    const trimmed = query.trim();
    if (/^https?:\/\/(?:www\.)?soundcloud\.com\/([^/?#]+)\/([^/?#]+)/i.test(trimmed)) {
      const m = /^https?:\/\/(?:www\.)?soundcloud\.com\/([^/?#]+)\/([^/?#]+)/i.exec(trimmed);
      if (m && m[1] !== "search") {
        const readableQuery = decodeURIComponent(`${m[2]} ${m[1]}`).replace(/[-_]+/g, " ").trim();
        if (readableQuery) {
          runSearch(readableQuery);
          return;
        }
      }
    }
    if (
      looksLikeOpenTuneLink(trimmed)
      || looksLikeYouTubeLink(trimmed)
      || trimmed.includes("spotify.com/playlist/")
      || trimmed.startsWith("spotify:playlist:")
    ) {
      void handleOpenLink(trimmed).then((opened) => {
        if (!opened) runSearch(trimmed);
      });
      return;
    }

    runSearch(query);
  };

  const runSearch = (query: string) => {
    navigateToView({
      view: "search",
      title: query,
      searchQuery: query,
      searchResults: [],
      mixedSearchResults: { artists: [], tracks: [], albums: [], playlists: [] },
      searchLoading: true,
    });

    if (onboardingStep === "type-first") setOnboardingStep("play-first");
    const applySearchResults = (results: SearchResults) => {
      setCurrentView((current) => {
        if (current.view === "search" && current.searchQuery === query) {
          return {
            ...current,
            searchResults: results.tracks,
            mixedSearchResults: results,
            searchLoading: false,
          };
        }
        return current;
      });
    };

    void searchController.search(query, applySearchResults)
      .then(applySearchResults)
      .catch(() => {
        setCurrentView((current) => {
          if (current.view === "search" && current.searchQuery === query) {
            return {
              ...current,
              searchLoading: false,
            };
          }
          return current;
        });
      });
  };

  const handleOpenSettings = (autoCheckUpdates: unknown = false) => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({ view: "settings", autoCheckUpdates: autoCheckUpdates === true });
  };

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unlistenPromise = listen("tray-check-for-updates", async () => {
      handleOpenSettings(true);
      try {
        const update = await checkForUpdates();
        if (update) {
          setAvailableUpdate(update);
        }
      } catch (err) {
        logInternalWarn("Tray update check failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isMobileNowPlayingOpen, setIsMobileNowPlayingOpen] = useState(false);
  const [viewedProfile, setViewedProfile] = useState<ViewedUserProfile | null>(null);

  const handleOpenProfile = () => {
    playerUIStore.setLyricsOpen(false);
    if (!cloudProfile) {
      setIsAuthModalOpen(true);
      return;
    }
    setViewedProfile(null);
    setIsProfileModalOpen(true);
  };

  const handleOpenHistory = () => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({ view: "history", title: "History" });
  };

  const handleOpenLibrary = () => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({ view: "library", title: "Library" });
  };

  const [localFilesSection, setLocalFilesSection] = useState<"all" | "local" | "downloaded">("all");

  const handleOpenBrowse = (requestedTab: string = "explore") => {
    playerUIStore.setLyricsOpen(false);
    if (requestedTab === "downloads") {
      setLocalFilesSection("downloaded");
      navigateToView({ view: "local-files", title: "On this device" });
      return;
    }
    navigateToView({ view: "home", title: "Home" });
  };

  const handleOpenLocalFiles = () => {
    playerUIStore.setLyricsOpen(false);
    setLocalFilesSection("all");
    navigateToView({ view: "local-files", title: "On this device" });
  };

  const handleOpenReleases = () => {
    playerUIStore.setLyricsOpen(false);
    navigateToView({ view: "home", title: "Home" });
  };

  const finishOnboarding = () => {
    markOnboardingComplete(false);
  };

  const skipOnboardingStep = () => {
    if (!onboardingStep) return;
    const next = nextOnboardingStep(onboardingStep);
    if (next) setOnboardingStep(next);
    else markOnboardingComplete(true);
  };

  const backOnboardingStep = () => {
    if (!onboardingStep) return;
    const previous = previousOnboardingStep(onboardingStep);
    if (previous) setOnboardingStep(previous);
  };

  const handlePlaySearchResult = async (track: Track) => {
    const started = await playerController.playTrackById(track.id, [track], true);
    if (!started) return;

    if (onboardingStep === "play-first") {
      markOnboardingComplete(true);
    }
  };

  const dismissSearch = () => {
    setIsSearchOpen(false);
    if (onboardingStep === "type-first" || onboardingStep === "play-first") {
      setOnboardingSearchQuery("");
      setOnboardingStep("open-search");
    }
  };

  const restartOnboarding = () => {
    clearLocalOnboardingComplete();
    setOnboardingComplete(false);
    setOnboardingSearchQuery("");
    setOnboardingStep("open-search");
    setShowOnboardingWelcome(false);
    void removeAppSetting(ONBOARDING_COMPLETE_SETTING_KEY);
    handleNavigateHome();
  };

  useEffect(() => {
    if (onboardingStep === "open-search" && isSearchOpen) {
      setOnboardingSearchQuery("");
      setOnboardingStep("type-first");
    }
  }, [isSearchOpen, onboardingStep]);

  useEffect(() => {
    if (!showOnboardingComplete) return;
    const timer = window.setTimeout(() => setShowOnboardingComplete(false), 3400);
    return () => window.clearTimeout(timer);
  }, [showOnboardingComplete]);

  useEffect(() => {
    if (!showOnboardingWelcome) return;
    const timer = window.setTimeout(() => setShowOnboardingWelcome(false), 2600);
    return () => window.clearTimeout(timer);
  }, [showOnboardingWelcome]);

  const handleToggleLyrics = () => {
    playerUIStore.setLyricsOpen(!playerUIState.isLyricsOpen);
  };

  const handleToggleQueue = () => {
    playerUIStore.setQueueOpen(!playerUIState.isQueueOpen);
  };



  useEffect(() => {
    const preventTabFocusTraversal = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;

      event.preventDefault();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    };

    window.addEventListener("keydown", preventTabFocusTraversal);
    return () => window.removeEventListener("keydown", preventTabFocusTraversal);
  }, []);

  useEffect(() => {
    const isTextEntry = (target: EventTarget | null) => {
      return target instanceof Element
        && target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        ) !== null;
    };

    let lastNavTime = 0;
    const handleMouseNavigation = (event: MouseEvent) => {
      if (
        event.button !== MOUSE_BACK_BUTTON
        && event.button !== MOUSE_FORWARD_BUTTON
      ) {
        return;
      }
      if (isTextEntry(event.target)) return;

      const now = Date.now();
      if (now - lastNavTime < 350) return;
      lastNavTime = now;

      if (event.button === MOUSE_BACK_BUTTON) {
        if (playerUIState.isNowPlayingFullscreen) {
          event.preventDefault();
          playerUIStore.setNowPlayingFullscreen(false);
          return;
        }
        if (playerUIState.isLyricsOpen) {
          event.preventDefault();
          playerUIStore.setLyricsOpen(false);
          return;
        }
        if (isSearchOpen && currentView.view !== "settings") {
          event.preventDefault();
          setIsSearchOpen(false);
          return;
        }
        if (canNavigateBack) {
          event.preventDefault();
          handleNavigateBack();
        }
        return;
      }

      if (canNavigateForward) {
        event.preventDefault();
        handleNavigateForward();
      }
    };

    const preventAuxNavigation = (event: MouseEvent) => {
      if (
        event.button === MOUSE_BACK_BUTTON
        || event.button === MOUSE_FORWARD_BUTTON
      ) {
        event.preventDefault();
      }
    };

    window.addEventListener("mouseup", handleMouseNavigation);
    window.addEventListener("auxclick", preventAuxNavigation);
    return () => {
      window.removeEventListener("mouseup", handleMouseNavigation);
      window.removeEventListener("auxclick", preventAuxNavigation);
    };
  }, [
    canNavigateBack,
    canNavigateForward,
    currentView.view,
    handleNavigateBack,
    handleNavigateForward,
    isSearchOpen,
    playerUIState.isLyricsOpen,
    playerUIState.isNowPlayingFullscreen,
  ]);

  useEffect(() => {
    const isTextEntry = (target: EventTarget | null) => {
      return target instanceof Element
        && target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        ) !== null;
    };

    const handleShortcut = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.defaultPrevented) return;

      // Fullscreen exit via Escape or F11 must ALWAYS work regardless of what element currently has focus
      if (event.key === "Escape" || event.code === "Escape") {
        if (document.fullscreenElement || (document as any).webkitFullscreenElement) {
          event.preventDefault();
          event.stopPropagation();
          if (document.exitFullscreen) {
            void document.exitFullscreen().catch(() => {});
          } else if ((document as any).webkitExitFullscreen) {
            void (document as any).webkitExitFullscreen();
          }
          return;
        }
        const currentUI = playerUIStore.getState();
        if (currentUI.isNowPlayingFullscreen) {
          event.preventDefault();
          event.stopPropagation();
          playerUIStore.setNowPlayingFullscreen(false);
          return;
        }
        if (currentUI.isLyricsFullscreen) {
          event.preventDefault();
          event.stopPropagation();
          playerUIStore.setLyricsFullscreen(false);
          return;
        }
        if (currentUI.isLyricsOpen) {
          event.preventDefault();
          event.stopPropagation();
          playerUIStore.setLyricsOpen(false);
          return;
        }
      }

      if (event.key === "F11") {
        event.preventDefault();
        event.stopPropagation();
        const currentUI = playerUIStore.getState();
        if (currentUI.isLyricsFullscreen || currentUI.isNowPlayingFullscreen) {
          playerUIStore.setLyricsFullscreen(false);
          playerUIStore.setNowPlayingFullscreen(false);
        } else {
          playerUIStore.setLyricsFullscreen(true);
        }
        return;
      }

      const textEntry = isTextEntry(event.target);
      if (textEntry) return;

      if (
        (event.key === "f" || event.key === "F")
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        const currentUI = playerUIStore.getState();
        if (currentUI.isLyricsFullscreen) {
          playerUIStore.setLyricsFullscreen(false);
        } else {
          playerUIStore.setLyricsOpen(true);
          playerUIStore.setLyricsFullscreen(true);
        }
        return;
      }

      if (
        eventMatchesShortcut(event, keyboardShortcuts.search)
        && currentView.view !== "settings"
      ) {
        event.preventDefault();
        if (isSearchOpen) dismissSearch();
        else setIsSearchOpen(true);
        return;
      }

      if (eventMatchesShortcut(event, keyboardShortcuts.navigateBack)) {
        if (isSearchOpen && currentView.view !== "settings") {
          event.preventDefault();
          setIsSearchOpen(false);
          return;
        }
        if (canNavigateBack) {
          event.preventDefault();
          handleNavigateBack();
        }
        return;
      }

      if (eventMatchesShortcut(event, keyboardShortcuts.navigateForward)) {
        if (canNavigateForward) {
          event.preventDefault();
          handleNavigateForward();
        }
        return;
      }

      const isHardwarePlayPause =
        event.code === "MediaPlayPause" || event.key === "MediaPlayPause";
      const isHardwareNext =
        event.code === "MediaTrackNext" || event.key === "MediaTrackNext";
      const isHardwarePrevious =
        event.code === "MediaTrackPrevious" || event.key === "MediaTrackPrevious";
      const isHardwareStop =
        event.code === "MediaStop" || event.key === "MediaStop";

      if (
        (isHardwarePlayPause || eventMatchesShortcut(event, keyboardShortcuts.playPause))
        && playerState.currentTrack
        && playerState.status !== "loading"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.target instanceof HTMLElement) {
          event.target.blur();
        }
        void playerController.togglePlayPause();
        return;
      }

      if (
        isHardwareStop
        && playerState.currentTrack
        && playerState.status !== "loading"
      ) {
        event.preventDefault();
        event.stopPropagation();
        void playerController.pause();
        return;
      }

      if (
        eventMatchesShortcut(event, keyboardShortcuts.mute)
        && playerState.currentTrack
        && playerState.status !== "loading"
      ) {
        event.preventDefault();
        void playerController.toggleMute();
        return;
      }

      if (
        (isHardwarePrevious || eventMatchesShortcut(event, keyboardShortcuts.previousTrack))
        && playerState.currentTrack
        && playerState.status !== "loading"
      ) {
        event.preventDefault();
        void playerController.skipToPrevious();
        return;
      }

      if (
        (isHardwareNext || eventMatchesShortcut(event, keyboardShortcuts.nextTrack))
        && playerState.currentTrack
        && playerState.status !== "loading"
      ) {
        event.preventDefault();
        void playerController.skipToNext();
      }
    };

    window.addEventListener("keydown", handleShortcut, true);
    return () => window.removeEventListener("keydown", handleShortcut, true);
  }, [
    canNavigateBack,
    canNavigateForward,
    currentView.view,
    handleNavigateBack,
    handleNavigateForward,
    isSearchOpen,
    keyboardShortcuts,
    playerState.currentTrack,
    playerState.status,
  ]);

  const handlePlayerBarClick = () => {
    playerUIStore.setLyricsOpen(!playerUIState.isLyricsOpen);
  };

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
    <LayoutGroup id="opentune-player-shell">
    <AlbumNavigationProvider onNavigate={handleNavigateAlbum}>
    <SongNavigationProvider onNavigate={(song) => handleNavigateSong(song)}>
    <ArtistNavigationProvider onNavigate={handleNavigateArtist}>
    <TrackContextMenuProvider
      libraryController={libraryController}
      onOpenRelated={handleNavigateRelated}
      onOpenAlbum={(track) => void handleNavigateAlbumForTrack(track)}
    >
    <PlaylistContextMenuProvider libraryController={libraryController}>
    <VolumeSyncBridge />
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden bg-shell ${
        nativeWindowControls || isWindowMaximizedOrFullscreen || playerUIState.isLyricsFullscreen || playerUIState.isNowPlayingFullscreen || isHtml5Fullscreen
          ? "rounded-none border-0 ring-0 p-0 m-0"
          : "rounded-[var(--window-radius)] border-none ring-0"
      }`}
    >
      {!playerUIState.isLyricsFullscreen && !isHtml5Fullscreen && (
        <WebAppBanner
          deepLink={
            currentView.view === "album" && currentView.album?.id
              ? buildOpenTuneAlbumDeepLink(currentView.album.id)
              : currentView.view === "artist" && currentView.artist?.id
                ? buildOpenTuneArtistDeepLink(currentView.artist.id)
                : currentView.view === "playlist" &&
                    currentView.playlist?.id &&
                    (currentView.playlist.id.startsWith("VL") || currentView.playlist.id.startsWith("PL"))
                  ? `opentune://playlist?yt=${encodeURIComponent(currentView.playlist.id.replace(/^VL/, ""))}`
                  : webAppDeepLink
          }
        />
      )}
      {!playerUIState.isLyricsFullscreen && !isHtml5Fullscreen && (
        <TitleBar
          sidebarWidth={sidebarWidth}
          isHomeActive={currentView.view === "home"}
          onNavigateHome={handleNavigateHome}
          onOpenSettings={handleOpenSettings}
          onOpenProfile={handleOpenProfile}
          onOpenDownloads={() => handleOpenBrowse("downloads")}
          onSearch={(q) => handleSearch(q)}
          onOpenSearch={() => setIsSearchOpen(true)}
          canGoBack={canNavigateBack}
          canGoForward={canNavigateForward}
          onNavigateBack={handleNavigateBack}
          onNavigateForward={handleNavigateForward}
          onNavigatePlaylist={handleNavigatePlaylist}
          hasUpdateAvailable={Boolean(availableUpdate)}
          onTriggerUpdate={() => setIsToastDismissed(false)}
        />
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <Layout
          sidebarWidth={sidebarWidth}
          onSidebarWidthChange={handleSidebarWidthChange}
          activeView={currentView.view}
          isLikedActive={currentView.view === "playlist" && currentView.playlist?.id === "LM"}
          onNavigateHome={handleNavigateHome}
          onNavigateAlbum={handleNavigateAlbum}
          onNavigatePlaylist={handleNavigatePlaylist}
          onNavigateArtist={handleNavigateArtist}
          onNavigateHistory={handleOpenHistory}
          onNavigateLibrary={handleOpenLibrary}
          onNavigateSettings={handleOpenSettings}
          onNavigateBrowse={() => handleOpenBrowse()}
          onNavigateDownloads={() => handleOpenBrowse("downloads")}
          onNavigateReleases={handleOpenReleases}
          onNavigateLocalFiles={handleOpenLocalFiles}
          onOpenProfile={handleOpenProfile}
          onSearch={(q) => handleSearch(q)}
          showSearchBar={currentView.view !== "settings" && currentView.view !== "profile" && !playerUIState.isLyricsOpen}
          onOpenSearch={() => setIsSearchOpen(true)}
          canGoBack={canNavigateBack}
          canGoForward={canNavigateForward}
          onNavigateBack={handleNavigateBack}
          onNavigateForward={handleNavigateForward}
          fullBleedContent={playerUIState.isNowPlayingFullscreen || playerUIState.isLyricsFullscreen}
          isLyricsOpen={playerUIState.isLyricsOpen}
          hideSidebar={playerUIState.isLyricsFullscreen || playerUIState.isNowPlayingFullscreen}
          showTransientScrollbar={
            !playerUIState.isLyricsOpen
            && !playerUIState.isNowPlayingFullscreen
            && !playerUIState.isLyricsFullscreen
            && (currentView.view === "playlist" || currentView.view === "album")
          }
          rightPanel={
            !playerUIState.isNowPlayingFullscreen ? (
              playerUIState.isListeningActivityOpen ? (
                <ListeningActivityPanel
                  onClose={() => playerUIStore.setListeningActivityOpen(false)}
                  onOpenSettings={handleOpenSettings}
                  onOpenFriendProfile={(friend) => {
                    setViewedProfile({
                      id: friend.id,
                      username: friend.username,
                      handle:
                        friend.handle ||
                        friend.username.toLowerCase().replace(/[^a-z0-9_.-]/g, "") ||
                        "friend",
                      avatarUrl: friend.avatarUrl,
                      discordHandle: friend.discordHandle,
                    });
                    setIsProfileModalOpen(true);
                  }}
                  onPlayTrack={(track) => {
                    if (track.id) {
                      void playerController.playTrackById(track.id);
                    }
                  }}
                />
              ) : playerUIState.isQueueOpen ? (
                <ErrorBoundary label="Queue">
                  <QueuePanel
                    queueOnly={playerUIState.isLyricsFullscreen}
                    onClose={() => playerUIStore.setQueueOpen(false)}
                    onOpenHistory={handleOpenHistory}
                  />
                </ErrorBoundary>
              ) : undefined
            ) : undefined
          }
          rightPanelWidth={
            isQueuePanelCollapsed
              ? COLLAPSED_QUEUE_WIDTH
              : queuePanelWidth
          }
          onRightPanelWidthChange={
            isQueuePanelCollapsed ? undefined : handleQueuePanelWidthChange
          }
          isQueuePanelCollapsed={isQueuePanelCollapsed}
          scrollKey={activeViewKey}
        >
          <ErrorBoundary
            key={`boundary:${activeViewKey}`}
            label="This page"
            onDismiss={canNavigateBack ? handleNavigateBack : undefined}
          >
          <Suspense fallback={<div className="min-h-0 flex-1" />}>
          {playerUIState.isNowPlayingFullscreen ? (
            <NowPlayingFullscreenView
              onClose={() => {
                playerUIStore.setNowPlayingFullscreen(false);
              }}
              onOpenHistory={() => {
                playerUIStore.setNowPlayingFullscreen(false);
                handleOpenHistory();
              }}
            />
          ) : playerUIState.isLyricsOpen ? (
            <LyricsView
              onClose={() => {
                playerUIStore.setLyricsFullscreen(false);
                playerUIStore.setLyricsOpen(false);
              }}
            />
          ) : (
          <div key={activeViewKey} className="min-h-0 flex-1">
            {currentView.view === "home" && (
              <HomePage
                tabId="1"
                playerController={playerController}
                libraryController={libraryController}
                libraryState={libraryState}
                searchController={searchController}
                onSignIn={handleSignIn}
                destinations={{
                  onOpenLibrary: handleOpenLibrary,
                  onOpenBrowse: () => handleOpenBrowse("charts"),
                  onOpenHistory: handleOpenHistory,
                  onOpenDownloads: () => handleOpenBrowse("downloads"),
                }}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={handleNavigateArtist}
                onOpenPlaylist={handleNavigatePlaylist}
                onOpenReleases={handleOpenReleases}
              />
            )}
            {currentView.view === "album" && (
              <AlbumView
                album={currentView.album}
                playerController={playerController}
                libraryController={libraryController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenDiscography={handleNavigateDiscography}
              />
            )}
            {currentView.view === "song" && (
              <SongPage
                song={currentView.song}
                playerController={playerController}
                libraryController={libraryController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenSong={handleNavigateSong}
              />
            )}
            {currentView.view === "artist" && (
              <ArtistView
                artist={currentView.artist}
                playerController={playerController}
                libraryController={libraryController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenPlaylist={handleNavigatePlaylist}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenSong={handleNavigateSong}
                onOpenDiscography={handleNavigateDiscography}
                onOpenSettings={handleOpenSettings}
              />
            )}
            {currentView.view === "discography" && (
              <DiscographyPage
                artist={currentView.artist}
                releases={currentView.releases}
                onOpenAlbum={handleNavigateAlbum}
              />
            )}
            {currentView.view === "releases" && (
              <ReleasesPage
                artist={currentView.artist}
                releases={currentView.releases}
                libraryController={libraryController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
              />
            )}
            {currentView.view === "playlist" && (
              <PlaylistView
                playlist={currentView.playlist}
                playerController={playerController}
                libraryController={libraryController}
                onOpenPlaylist={handleNavigatePlaylist}
                onOpenProfile={handleOpenProfile}
              />
            )}
            {currentView.view === "related" && currentView.relatedTrack && (
              <RelatedPage
                track={currentView.relatedTrack}
                playerController={playerController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenPlaylist={handleNavigatePlaylist}
              />
            )}
            {currentView.view === "search" && (
              <SearchResultsPage
                query={currentView.searchQuery ?? ""}
                results={currentView.mixedSearchResults ?? {
                  artists: [],
                  tracks: currentView.searchResults ?? [],
                  albums: [],
                  playlists: [],
                }}
                isLoading={currentView.searchLoading ?? false}
                playerController={playerController}
                onSearch={(q) => handleSearch(q)}
                onPlayTrack={handlePlaySearchResult}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenAlbum={handleNavigateAlbum}
                onOpenPlaylist={handleNavigatePlaylist}
              />
            )}
            {currentView.view === "library" && (
              <LibraryPage
                libraryState={libraryState}
                playerController={playerController}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={(artist) => handleNavigateArtist(artist)}
                onOpenPlaylist={handleNavigatePlaylist}
                onOpenHistory={handleOpenHistory}
                onOpenLocalFiles={handleOpenLocalFiles}
              />
            )}
            {currentView.view === "browse" && (
              <HomePage
                tabId="1"
                playerController={playerController}
                libraryController={libraryController}
                libraryState={libraryState}
                searchController={searchController}
                onSignIn={handleSignIn}
                destinations={{
                  onOpenLibrary: handleOpenLibrary,
                  onOpenBrowse: () => handleOpenBrowse("home"),
                  onOpenHistory: handleOpenHistory,
                  onOpenDownloads: () => handleOpenBrowse("downloads"),
                }}
                onOpenAlbum={handleNavigateAlbum}
                onOpenArtist={handleNavigateArtist}
                onOpenPlaylist={handleNavigatePlaylist}
                onOpenReleases={handleOpenReleases}
              />
            )}
            {currentView.view === "history" && (
              <HistoryPage playerController={playerController} libraryState={libraryState} />
            )}
            {currentView.view === "local-files" && (
              <LocalFilesPage
                playerController={playerController}
                onNavigatePlaylist={handleNavigatePlaylist}
                initialSection={localFilesSection}
              />
            )}
            {currentView.view === "settings" && (
              <SettingsPage
                libraryController={libraryController}
                libraryState={libraryState}
                onRestartOnboarding={restartOnboarding}
                onSignIn={handleSignIn}
                onDeleteAllAppData={handleDeleteAllAppData}
                onNavigateBack={canNavigateBack ? handleNavigateBack : handleNavigateHome}
                onNavigateProfile={handleOpenProfile}
                autoCheckUpdates={currentView.autoCheckUpdates}
              />
            )}
            {currentView.view === "profile" && (
              <ProfilePage
                onBack={handleOpenSettings}
                onOpenSettings={handleOpenSettings}
              />
            )}
          </div>
          )}
          </Suspense>
          </ErrorBoundary>
        </Layout>
      </div>
      
      <VolumeSyncBridge />
      <AndroidMediaSessionBridge />

      {/*
        Fullscreen lyrics: the bar becomes a bottom overlay instead of a row that permanently
        eats height, hidden until the pointer reaches the bottom edge — same reveal-on-hover
        contract as a fullscreen video player's controls. `group/immersive-playerbar` is a
        different name than PlayerBar's own `group/playerbar` (used internally for its icon
        fade-in), so nesting them here doesn't make PlayerBar's hover styling fire early.
      */}
      {!(playerUIState.isNowPlayingFullscreen || playerUIState.isLyricsFullscreen) ? (
        <div
          className={cn(
            "group/immersive-playerbar",
            "px-2 pb-2 pt-2",
          )}
        >
          {/* Its own boundary: the player bar is the one region whose loss ends the session —
              audio keeps playing but nothing can pause or skip it. */}
          <ErrorBoundary label="Playback controls">
            <PlayerBar
              onToggleLyrics={handleToggleLyrics}
              onOpenMobileNowPlaying={() => setIsMobileNowPlayingOpen(true)}
              onToggleQueue={handleToggleQueue}
              isQueueOpen={playerUIState.isQueueOpen}
              onConnectionRestored={handleConnectionRestored}
              handlePlayerBarClick={handlePlayerBarClick}
            />
          </ErrorBoundary>
        </div>
      ) : playerUIState.isLyricsFullscreen ? (
        <div className="group/immersive-playerbar fixed inset-x-0 bottom-0 z-50 px-3 pb-2.5 pt-8 opacity-0 translate-y-2 transition-all duration-200 hover:opacity-100 hover:translate-y-0">
          <ErrorBoundary label="Playback controls">
            <PlayerBar
              onToggleLyrics={handleToggleLyrics}
              onOpenMobileNowPlaying={() => setIsMobileNowPlayingOpen(true)}
              onToggleQueue={handleToggleQueue}
              isQueueOpen={playerUIState.isQueueOpen}
              onConnectionRestored={handleConnectionRestored}
              handlePlayerBarClick={handlePlayerBarClick}
            />
          </ErrorBoundary>
        </div>
      ) : null}
{/* <SearchOverlay
        isOpen={isSearchOpen}
        activeTabId={activeTabId}
        searchController={searchController}
        albums={libraryState.library?.albums ?? []}
        playlists={libraryState.library?.playlists ?? []}
        onClose={() => setIsSearchOpen(false)}
        onDismiss={dismissSearch}
        onSubmit={handleSearch}
        onOpenAlbum={handleNavigateAlbum}
        onOpenArtist={(artist) => handleNavigateArtist(artist)}
        onOpenPlaylist={handleNavigatePlaylist}
        onQueryChange={setOnboardingSearchQuery}
      /> */}
      {(
        <>
          {showOnboardingWelcome && (
            <OnboardingWelcome />
          )}
          {onboardingComplete === false && !showOnboardingWelcome && onboardingStep && (
            <Onboarding
              step={onboardingStep}
              onSkip={finishOnboarding}
              onSkipStep={skipOnboardingStep}
              onBack={backOnboardingStep}
            />
          )}
          {showOnboardingComplete && <OnboardingCompleteToast />}
        </>
      )}




      <ZoomHudOverlay />
      <Oneko />
      <MiniWindowSync isOpen={playerUIState.isWaveMiniPlayerOpen} />
      <AuthModal
        isOpen={needsFullScreenAuth || isAuthModalOpen}
        fullScreen={needsFullScreenAuth}
        forceOAuthUsername={Boolean(cloudProfile?.needsUsernameOnboarding)}
        oauthHandle={cloudProfile?.handle}
        onSaveOAuthUsername={updateUsername}
        onContinueAsGuest={() => {
          enterGuestMode();
          setIsAuthModalOpen(false);
        }}
        onClose={() => setIsAuthModalOpen(false)}
        onAuthSuccess={() => {
          exitGuestMode();
          setIsAuthModalOpen(false);
        }}
      />

      {availableUpdate && !isToastDismissed && (
        <UpdateToast
          update={availableUpdate}
          onDismiss={() => setIsToastDismissed(true)}
        />
      )}

{/* <ReleaseNoteDialog
        version={releaseNoteVersion}
        onDismiss={() => {
          if (releaseNoteVersion) markReleaseNoteSeen(releaseNoteVersion);
          setReleaseNoteVersion(null);
        }}
      /> */}
      {/*
        Mounted only while a sign-in is running: `signInProgress` is null at every other moment,
        so the overlay and its animation cost nothing for the whole rest of the session.
      */}
      {/* <AnimatePresence>
        {libraryState.authProgress && (
          <AuthOverlay
            progress={libraryState.authProgress}
            onCancel={() => void libraryController.cancelSignIn()}
          />
        )}
      </AnimatePresence> */}
      <MobileNowPlayingSheet
        isOpen={isMobileNowPlayingOpen}
        onClose={() => setIsMobileNowPlayingOpen(false)}
        onOpenLyrics={() => playerUIStore.setLyricsOpen(true)}
        onNavigateArtist={(artist) => handleNavigateArtist(artist)}
        onNavigateAlbum={(album) => handleNavigateAlbum(album)}
      />
      <ProfilePopupModal
        isOpen={isProfileModalOpen}
        viewedProfile={viewedProfile}
        onClose={() => {
          setIsProfileModalOpen(false);
          setViewedProfile(null);
        }}
        onNavigateLibrary={handleOpenLibrary}
        onNavigateReleases={handleOpenReleases}
        onNavigatePlaylist={handleNavigatePlaylist}
        onNavigateAlbum={handleNavigateAlbum}
        onNavigateArtist={(artist) => handleNavigateArtist(artist)}
      />
    </div>
    </PlaylistContextMenuProvider>
    </TrackContextMenuProvider>
    </ArtistNavigationProvider>
    </SongNavigationProvider>
    </AlbumNavigationProvider>
    </LayoutGroup>
    </MotionConfig>
  );
}

