import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { SpinnerSteps } from "@/components/motion/loader";
import { cn } from "@/lib/utils";
import { MaximizeSquareMinimalisticIcon, PauseActiveIcon, PlayActiveIcon, SidebarMinimalisticIcon, SkipNextIcon } from "@/ui/icons";
import { TrackArtwork } from "../TrackArtwork";
import { tauriFetch } from "../../../datasource/youtube/tauriFetch";
import { isTauriEnvironment } from "../../../lib/oauthService";
import { playerController, usePlayerSelector } from "../../../player/playerStore";
import { getVideoArtworkFallback } from "../../../datasource/youtube/artwork";
import { SpotifyService } from "../../../services/SpotifyService";
import { useArtworkDominantColor } from "../../hooks/useArtworkDominantColor";
import { TrackInfo } from "./TrackInfo";
import { PlaybackControls } from "./PlaybackControls";
import { PlaybackOptions } from "./PlaybackOptions";
import { SeekBar } from "./SeekBar";
import { VolumeControl } from "./VolumeControl";
import { LyricsButton } from "./LyricsButton";
import { playerUIStore, usePlayerUIState } from "../../stores/playerUIStore";
import {
  useExtraPlayerControlsAlwaysVisible,
} from "../../settings/playerControls";
import { useCoverAmbienceEnabled } from "../../settings/coverAmbience";
import { useResolvedTheme } from "../../settings/theme";

interface PlayerBarProps {
  onToggleLyrics: () => void;
  onToggleQueue: () => void;
  isQueueOpen: boolean;
  onConnectionRestored: () => Promise<void>;
  handlePlayerBarClick?: () => void;
}

/*
 * Two endpoints so one being blocked does not read as "offline", and both answer 204 with an
 * empty body. This used to lead with `https://music.youtube.com/`, which is 380 KB of HTML
 * fetched only to prove the network exists — and `allSettled` requests both, so every check
 * paid for it. gstatic keeps the "can we reach Google" signal at zero bytes.
 */
const CONNECTION_CHECK_URLS = [
  "https://www.gstatic.com/generate_204",
  "https://cp.cloudflare.com/generate_204",
];

export function PlayerBar({ onToggleLyrics, onToggleQueue: _onToggleQueue, isQueueOpen: _isQueueOpen, onConnectionRestored, handlePlayerBarClick: _handlePlayerBarClick }: PlayerBarProps) {
  const currentTrack = usePlayerSelector((player) => player.currentTrack);
  const isTrackPlaying = usePlayerSelector((player) => player.status === "playing");
  const playerUIState = usePlayerUIState();
  const isFullscreen = playerUIState.isLyricsFullscreen && playerUIState.isLyricsOpen;
  const isSidebarOpen = playerUIState.isQueueOpen;

  const handleToggleSidebar = () => {
    playerUIStore.setQueueOpen(!playerUIState.isQueueOpen);
  };

  const handleToggleFullscreen = () => {
    if (isFullscreen) {
      playerUIStore.setLyricsFullscreen(false);
    } else {
      playerUIStore.setLyricsFullscreen(true);
    }
  };

  const [spotifyCover, setSpotifyCover] = useState<string | null>(null);

  useEffect(() => {
    setSpotifyCover(null);
    if (!currentTrack || currentTrack.source === "local" || !currentTrack.title) return;
    let active = true;
    void SpotifyService.getTrackCoverUrl(currentTrack.title, currentTrack.artist, currentTrack.album)
      .then((url) => {
        if (active && url) setSpotifyCover(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.album]);

  const effectiveArtworkUrl = spotifyCover
    ?? (currentTrack?.artworkUrl
      || (currentTrack?.id ? getVideoArtworkFallback(currentTrack.id) : undefined));

  const dominantColor = useArtworkDominantColor(effectiveArtworkUrl);

  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [isCheckingConnection, setIsCheckingConnection] = useState(false);
 
  const connectionCheckRef = useRef<Promise<boolean> | null>(null);
  const wasOfflineRef = useRef(!navigator.onLine);
  const recoveryStartedRef = useRef(false);
  const failedChecksRef = useRef(0);

  const updateConnectionState = useCallback((connected: boolean) => {
    if (connected) failedChecksRef.current = 0;
    setIsOnline(connected);

    if (!connected) {
      wasOfflineRef.current = true;
      return;
    }

    if (wasOfflineRef.current && !recoveryStartedRef.current) {
      recoveryStartedRef.current = true;
      void onConnectionRestored();
    }
  }, [onConnectionRestored]);

  const checkConnection = useCallback(async () => {
    if (connectionCheckRef.current) return connectionCheckRef.current;

    const check = (async () => {
      if (!navigator.onLine) {
        failedChecksRef.current += 1;
        if (failedChecksRef.current >= 2) {
          updateConnectionState(false);
        } else {
          window.setTimeout(() => void checkConnection(), 1500);
        }
        return false;
      }

      const checks = isTauriEnvironment()
        ? await Promise.allSettled(
            CONNECTION_CHECK_URLS.map((url) =>
              tauriFetch(url, {
                cache: "no-store",
                method: "GET",
              }),
            ),
          )
        : await Promise.allSettled([
            fetch("/icon.png", {
              cache: "no-store",
              method: "HEAD",
            }),
          ]);
      const connected = checks.some((result) => result.status === "fulfilled");
      if (connected) {
        updateConnectionState(true);
      } else {
        failedChecksRef.current += 1;
        if (failedChecksRef.current >= 2) {
          updateConnectionState(false);
        } else {
          window.setTimeout(() => void checkConnection(), 1500);
        }
      }
      return connected;
    })();

    connectionCheckRef.current = check;
    try {
      return await check;
    } finally {
      connectionCheckRef.current = null;
    }
  }, [updateConnectionState]);

  useEffect(() => {
    const handleOnline = () => void checkConnection();
    const handleOffline = () => void checkConnection();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void checkConnection();
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void checkConnection();

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [checkConnection, updateConnectionState]);

  useEffect(() => {
    if (isOnline) return;

    const retryTimer = window.setInterval(() => {
      void checkConnection();
    }, 5000);

    return () => window.clearInterval(retryTimer);
  }, [checkConnection, isOnline]);

  const reconnect = async () => {
    setIsCheckingConnection(true);

    try {
      await checkConnection();
    } finally {
      setIsCheckingConnection(false);
    }
  };

  const resolvedTheme = useResolvedTheme();
  const isLight = resolvedTheme === "light";
  const extraControlsAlwaysVisible = useExtraPlayerControlsAlwaysVisible();
  const isCoverAmbience = useCoverAmbienceEnabled();
  const coverAmbienceStyle = isCoverAmbience && dominantColor?.rgb
    ? {
        backgroundImage: isLight
          ? `linear-gradient(to right, rgba(${dominantColor.rgb.r}, ${dominantColor.rgb.g}, ${dominantColor.rgb.b}, 0.18) 0%, rgba(255, 255, 255, 0.95) 340px, rgba(255, 255, 255, 0.98) 100%)`
          : `linear-gradient(to right, rgba(${dominantColor.rgb.r}, ${dominantColor.rgb.g}, ${dominantColor.rgb.b}, 0.22) 0%, rgba(12, 12, 14, 0.95) 340px, rgba(12, 12, 14, 0.98) 100%)`,
      }
    : undefined;

  return (
    <>
      <AnimatePresence>
        {!isOnline && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="flex shrink-0 items-center justify-center gap-3 overflow-hidden bg-muted px-2 py-1  text-sm text-foreground"
            role="status"
            aria-live="polite"
          >
            <span>You don't have an internet connection</span>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded px-2.5 py-1 text-xs transition-colors hover:bg-card disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => void reconnect()}
              disabled={isCheckingConnection}
              aria-label="Reconnect to the internet"
            >
              {isCheckingConnection ? (
                <SpinnerSteps size={24} />
              ) : (
                <PlayActiveIcon size={14} aria-hidden="true" />
              )}
              <span>{isCheckingConnection ? "Checking" : "Reconnect"}</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        style={coverAmbienceStyle}
        onClick={() => onToggleLyrics()}
        className="flex md:hidden shrink-0 items-center gap-3 rounded-xl bg-zinc-900/95 text-foreground border border-white/[0.08] shadow-xl px-2.5 py-2 mx-2 mb-[calc(62px+max(env(safe-area-inset-bottom),10px))] cursor-pointer"
      >
        <div className="size-11 shrink-0 overflow-hidden rounded-lg bg-zinc-800">
          <TrackArtwork
            artworkUrl={effectiveArtworkUrl}
            size={120}
            iconSize={20}
            className="size-full object-cover"
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-semibold text-white leading-tight">
            {currentTrack?.title || "Not playing"}
          </span>
          <span className="truncate text-[11px] text-zinc-400 leading-tight mt-0.5">
            {currentTrack?.artist || "OpenTune"}
          </span>
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void playerController.togglePlayPause()}
            aria-label={isTrackPlaying ? "Pause" : "Play"}
            className="flex size-9 items-center justify-center rounded-full bg-white text-black active:scale-95 transition cursor-pointer"
          >
            {isTrackPlaying ? <PauseActiveIcon size={16} /> : <PlayActiveIcon size={16} />}
          </button>
          <button
            type="button"
            onClick={() => void playerController.skipToNext()}
            aria-label="Next track"
            className="flex size-9 items-center justify-center rounded-full text-white/85 active:scale-95 transition cursor-pointer"
          >
            <SkipNextIcon size={18} />
          </button>
        </div>
      </div>

      <div
        style={coverAmbienceStyle}
        className="group/playerbar hidden md:flex shrink-0 items-center rounded-[14px] bg-background text-foreground border border-white/[0.06] shadow-[0_8px_28px_rgba(0,0,0,0.45)] px-4 py-2 min-h-[72px]"
      >
        <div className="grid w-full grid-cols-[minmax(250px,1.3fr)_minmax(320px,2fr)_minmax(180px,1fr)] items-center gap-4">
          {/* Left: Track Info & Like */}
          <div className="min-w-0 max-w-full flex items-center justify-start flex-1">
            <TrackInfo artworkUrl={effectiveArtworkUrl} dominantColor={dominantColor} />
          </div>

          {/* Center: Playback Transport + Spotify Centered Seekbar */}
          <div className="flex flex-col items-center gap-1 w-full max-w-xl justify-self-center player-controls overflow-visible">
            <PlaybackControls extraControlsAlwaysVisible={extraControlsAlwaysVisible} />
            <div className="w-full max-w-[540px] overflow-visible">
              <SeekBar />
            </div>
          </div>

          {/* Right: Secondary controls (Right to left: Volume, Fullscreen, Sidebar, Lyrics) */}
          <div className="flex min-w-0 items-center justify-end gap-1.5">
            <div
              className={cn(
                "flex items-center gap-1 transition-opacity",
                !extraControlsAlwaysVisible &&
                  "opacity-0 focus-within:opacity-100 group-hover/playerbar:opacity-100",
              )}
            >
              {/* Lyrics Button */}
              <LyricsButton onToggle={onToggleLyrics} />
            </div>

            <PlaybackOptions />

            {/* Queue / Now Playing panel toggle */}
            <button
              type="button"
              className={cn(
                "flex size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                isSidebarOpen
                  ? "bg-white/[0.1] text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
              )}
              onClick={handleToggleSidebar}
              aria-label={isSidebarOpen ? "Close sidebar panel" : "Open sidebar panel"}
              title={isSidebarOpen ? "Close sidebar panel" : "Open sidebar panel"}
            >
              <SidebarMinimalisticIcon size={17} />
            </button>

            <VolumeControl />

            {/* Fullscreen Button */}
            <button
              type="button"
              className={cn(
                "flex size-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                isFullscreen
                  ? "bg-white/[0.1] text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
              )}
              onClick={handleToggleFullscreen}
              aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
              title={isFullscreen ? "Exit full screen" : "Full screen"}
            >
              <MaximizeSquareMinimalisticIcon size={17} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
