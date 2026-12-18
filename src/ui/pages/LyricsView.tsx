import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useReduceMotion } from "../settings/renderEffects";
import { motion } from "motion/react";
import { cn, formatMinutesSeconds } from "@/lib/utils";
import {
  ArrowLeftIcon,
  CloseIcon,
  HeartActiveIcon,
  HeartBrokenIcon,
  HeartIcon,
  LyricsIcon,
  NowPlayingViewIcon,
  PauseActiveIcon,
  PlayActiveIcon,
  PlusIcon,
  RefreshIcon,
  RepeatActiveIcon,
  RepeatIcon,
  RepeatOneActiveIcon,
  ShuffleActiveIcon,
  ShuffleIcon,
  SkipNextIcon,
  SkipPreviousIcon,
  VolumeLoudIcon,
  VolumeMutedIcon,
  VolumeSmallIcon,
} from "@/ui/icons";
import type { Lyrics, LyricsAlternative, Track } from "../../datasource/types";
import { logInternalWarn } from "../../internal/logging";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";
import { playerController, shallowEqual, usePlayerSelector, useLibraryState } from "../../player/playerStore";
import { playerUIStore, usePlayerUIState } from "../stores/playerUIStore";
import { useTrackContextMenu } from "../components/trackContextMenuContext";
import { DownloadButton } from "../components/player/DownloadButton";
import { VolumeControl } from "../components/player/VolumeControl";
import { ArtistAvatarStack, ArtistLinks } from "../components/ArtistLinks";
import { TrackArtwork } from "../components/TrackArtwork";
import { CoverAmbienceCanvas } from "../components/CoverAmbienceCanvas";
import { setAmbientArtwork } from "../stores/ambientArtworkStore";
import { SpotifyService } from "../../services/SpotifyService";
import { getVideoArtworkFallback } from "../../datasource/youtube/artwork";
import { setLyricsOffsetExact, useLyricsOffset } from "../settings/lyricsOffset";
import { useLyricsFontScale } from "../settings/lyricsFontScale";
import { TRANSLATION_OFF, useLyricsTranslationLang } from "../settings/lyricsTranslation";
import { useLyricsDuetMode, useLyricsAdlibsMode } from "../settings/lyricsEnhancements";
import { translateLines } from "../../datasource/translate";
import { LinerLyricsCanvas } from "../components/lyrics/LinerLyricsCanvas";
import { LyricsToolbar } from "../components/lyrics/LyricsToolbar";
import {
  findActiveLineIndex,
  isSyncedLyrics,
  processDuetLyrics,
  type DuetAlignment,
} from "./lyricsTiming";

/** Sampling rate for screen-reader active-line announcements. */
const SR_SAMPLE_MS = 350;

interface LyricsViewProps {
  onClose: () => void;
}

export function LyricsView({ onClose }: LyricsViewProps) {
  const playerState = usePlayerSelector(
    (player) => ({
      currentTrack: player.currentTrack,
      status: player.status,
      shuffleEnabled: player.shuffleEnabled,
      playbackOrderMode: player.playbackOrderMode,
    }),
    shallowEqual,
  );
  const track = playerState.currentTrack;
  const isPlaying = playerState.status === "playing";
  const libraryState = useLibraryState();
  const { toggleTrackLike, openPlaylistPicker } = useTrackContextMenu();
  const canLikeCurrentTrack = Boolean(track && track.source !== "local");
  const isLikePending = Boolean(track && canLikeCurrentTrack && libraryState.pendingLikeTrackIds.has(track.id));
  const isLiked = Boolean(track && canLikeCurrentTrack && (libraryState.library?.likedSongs.some(
    (t: Track) => t.id === track.id,
  ) ?? false));
  const isShuffled = playerState.shuffleEnabled;
  const isRepeatActive = playerState.playbackOrderMode !== "in-order";
  const repeatMode = playerState.playbackOrderMode;
  const reduce = useReduceMotion();
  const playerUIState = usePlayerUIState();
  const isFullscreen = playerUIState.isLyricsFullscreen;
  const isDuetMode = useLyricsDuetMode();
  const isAdlibsMode = useLyricsAdlibsMode();
  const offset = useLyricsOffset(track?.id);
  const fontScale = useLyricsFontScale();
  const translationLang = useLyricsTranslationLang();
  const [translations, setTranslations] = useState<string[] | null>(null);

  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [showInitialToolbar, setShowInitialToolbar] = useState(false);
  const [showPlaybackCard, setShowPlaybackCard] = useState(() => {
    try {
      return localStorage.getItem("lyrics_fullscreen_split") !== "false";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    void getAppSetting<boolean>("lyrics_fullscreen_split").then((stored) => {
      if (typeof stored === "boolean") {
        setShowPlaybackCard(stored);
      }
    });
  }, []);

  const toggleSplitMode = () => {
    setShowPlaybackCard((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("lyrics_fullscreen_split", String(next));
      } catch {}
      void setAppSetting("lyrics_fullscreen_split", next);
      return next;
    });
  };
  void toggleSplitMode;

  const handleClose = () => {
    playerUIStore.setLyricsFullscreen(false);
    playerUIStore.setLyricsOpen(false);
    onClose();
  };

  useEffect(() => {
    if (!isFullscreen) {
      setShowInitialToolbar(false);
      return;
    }
    setShowInitialToolbar(true);
    const timer = window.setTimeout(() => {
      setShowInitialToolbar(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [isFullscreen]);

  useEffect(() => {
    if (isFullscreen && typeof window !== "undefined") {
      window.focus();
      document.body?.focus();
    }
  }, [isFullscreen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.code === "Escape") {
        if (e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        if (playerUIStore.getState().isLyricsFullscreen) {
          playerUIStore.setLyricsFullscreen(false);
        } else {
          handleClose();
        }
      } else if (e.key === "[" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (track) {
          e.preventDefault();
          setLyricsOffsetExact(track.id, offset - 0.1);
        }
      } else if (e.key === "]" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (track) {
          e.preventDefault();
          setLyricsOffsetExact(track.id, offset + 0.1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isFullscreen, track?.id, offset]);

  const [spotifyCover, setSpotifyCover] = useState<string | null>(null);

  useEffect(() => {
    setSpotifyCover(null);
    if (!track || track.source === "local" || !track.title) return;
    let active = true;
    void SpotifyService.getTrackCoverUrl(track.title, track.artist, track.album)
      .then((url: string | null) => {
        if (active && url) setSpotifyCover(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [track?.id, track?.title, track?.artist, track?.album]);

  const effectiveArtworkUrl = spotifyCover
    ?? (track?.artworkUrl
      || (track?.id ? getVideoArtworkFallback(track.id) : undefined));

  const activeBackgroundUrl = effectiveArtworkUrl;

  const pendingSeekRef = useRef<{ target: number; at: number; index?: number } | null>(null);

  const lines = lyrics?.lines ?? [];
  const isSynced = isSyncedLyrics(lyrics);
  const hasLines = lines.length > 0;

  const duetProcessedLines = useMemo(() => {
    if (!isDuetMode) {
      return lines.map((l) => ({ displayText: l.text, alignment: "left" as DuetAlignment }));
    }
    return processDuetLyrics(lines, track?.artists);
  }, [lines, isDuetMode, track?.artists]);

  const duetAlignments = useMemo(
    () => duetProcessedLines.map((d) => d.alignment),
    [duetProcessedLines],
  );

  const getPlaybackTimeSec = useCallback(() => playerController.getCurrentTime(), []);

  const linesRef = useRef(lines);
  linesRef.current = lines;
  const lyricsRef = useRef(lyrics);
  lyricsRef.current = lyrics;

  useEffect(() => {
    setAmbientArtwork(track?.artworkUrl ?? null);
    return () => setAmbientArtwork(null);
  }, [track?.artworkUrl]);

  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLyrics(null);
    setFailed(false);
    setActiveIndex(-1);
    if (!track) return;

    setIsLoading(true);
    void playerController.getLyrics(track)
      .then((result) => {
        if (!cancelled) setLyrics(result);
      })
      .catch((error) => {
        logInternalWarn("LyricsView load failed", {
          trackId: track.id,
          error: error instanceof Error ? error.message : String(error),
        });
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [track?.id, reloadToken]);

  const wasOnlineRef = useRef(isOnline);
  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (!isOnline || wasOnline) return;
    if (isLoading || hasLines || !track) return;
    setReloadToken((token) => token + 1);
  }, [isOnline]);

  useEffect(() => {
    if (!isSynced) {
      setActiveIndex(-1);
      return;
    }
    const timer = window.setInterval(() => {
      const autoIntro = lyricsRef.current?.autoIntroOffsetSec ?? 0;
      const t = playerController.getCurrentTime() + autoIntro + offset;
      setActiveIndex(findActiveLineIndex(linesRef.current, t, 0.25));
    }, SR_SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, [isSynced, offset, lyrics]);

  useEffect(() => {
    setTranslations(null);
    if (translationLang === TRANSLATION_OFF || !hasLines || !track) return;

    let cancelled = false;
    void translateLines(lines.map((line) => line.text), translationLang, track.id)
      .then((result) => {
        if (!cancelled) setTranslations(result);
      })
      .catch((error) => {
        logInternalWarn("LyricsView translation failed", {
          trackId: track.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [lyrics, translationLang, track?.id]);

  const handleSelectProvider = useCallback((alt: LyricsAlternative) => {
    setLyrics((prev) =>
      prev
        ? {
            ...prev,
            sourceId: alt.sourceId,
            sourceLabel: alt.sourceLabel,
            lines: alt.lines,
            timing: alt.timing,
            isWordSynced: alt.isWordSynced,
            autoIntroOffsetSec: alt.autoIntroOffsetSec,
          }
        : prev,
    );
  }, []);

  const handleLineClick = useCallback((index: number) => {
    const start = linesRef.current[index]?.startTimeSec;
    if (start === undefined) return;
    const autoIntro = lyricsRef.current?.autoIntroOffsetSec ?? 0;
    const target = Math.max(0, start - autoIntro - offset);
    pendingSeekRef.current = { target, at: performance.now(), index };
    setActiveIndex(index);
    void playerController.seekTo(target);
  }, [offset]);

  const handleSyncLine = useCallback((index: number) => {
    const start = linesRef.current[index]?.startTimeSec;
    if (start === undefined || !track?.id) return;
    const current = playerController.getCurrentTime();
    setLyricsOffsetExact(track.id, start - current);
  }, [track?.id]);

  const emptyMessage = !isOnline
    ? "You're offline. Lyrics need a connection."
    : failed
      ? "Lyrics could not be loaded."
      : "No lyrics found";

  const renderPlaybackControls = () => {
    if (!track) return null;
    return (
      <div className="w-full max-w-[380px] mt-5 flex flex-col gap-2.5">
        {/* Track Title, Explicit badge, Artist avatar + name, Love / Download / Add to Playlist */}
        <div className="flex items-center justify-between gap-3 mb-1">
          <div className="flex min-w-0 flex-col text-left gap-1">
            <span
              className="truncate text-lg font-bold text-white tracking-tight leading-tight"
            >
              {track.title}
            </span>
            <div className="flex items-center gap-1.5 min-w-0 text-sm text-white/75">
              {track.isExplicit && (
                <span
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] bg-white/85 text-[10px] font-bold leading-none text-black"
                  title="Explicit"
                  aria-label="Explicit"
                >
                  E
                </span>
              )}
              <ArtistAvatarStack
                artists={track.artists}
                fallback={track.artist}
                trackTitle={track.title}
              />
              <span className="truncate">
                <ArtistLinks artists={track.artists} fallback={track.artist} />
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canLikeCurrentTrack && (
              <button
                type="button"
                className={cn(
                  "group/like flex size-8 shrink-0 items-center justify-center rounded-full transition-all cursor-pointer",
                  "hover:scale-110 active:scale-95 disabled:pointer-events-none disabled:opacity-50",
                  isLiked ? "text-primary" : "text-white/60 hover:text-white hover:bg-white/10",
                )}
                onClick={() => void toggleTrackLike(track)}
                disabled={isLikePending}
                title={isLiked ? "Remove from Liked Songs" : "Save to Liked Songs"}
                aria-label={isLiked ? "Remove from Liked Songs" : "Save to Liked Songs"}
              >
                {isLiked ? (
                  <span className="relative grid size-[18px] place-items-center">
                    <HeartActiveIcon size={18} className="absolute group-hover/like:opacity-0" />
                    <HeartBrokenIcon size={18} className="absolute opacity-0 group-hover/like:opacity-100" />
                  </span>
                ) : (
                  <HeartIcon size={18} />
                )}
              </button>
            )}
            <DownloadButton className="text-white/60 hover:text-white hover:bg-white/10 hover:scale-110 active:scale-95" />
            <button
              type="button"
              onClick={() => openPlaylistPicker(track)}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/12 hover:bg-white/22 text-white/85 hover:text-white transition-all hover:scale-105 active:scale-95 cursor-pointer"
              title="Add to playlist"
              aria-label="Add to playlist"
            >
              <PlusIcon size={16} />
            </button>
          </div>
        </div>

        <FullscreenScrubber
          durationSec={track.durationSec || 0}
          pendingSeekRef={pendingSeekRef}
        />

        {/* Dock Controls: Shuffle, Previous, Play/Pause, Next, Repeat */}
        <div className="flex items-center justify-between px-4 mt-1 text-white">
          <button
            type="button"
            onClick={() => playerController.toggleShuffle()}
            className={cn(
              "flex size-9 items-center justify-center rounded-full transition-colors cursor-pointer",
              isShuffled ? "text-primary hover:text-primary" : "text-white/60 hover:text-white hover:bg-white/10",
            )}
            aria-label={isShuffled ? "Turn off shuffle" : "Shuffle"}
            title={isShuffled ? "Shuffle is on" : "Shuffle"}
          >
            {isShuffled ? <ShuffleActiveIcon size={18} /> : <ShuffleIcon size={18} />}
          </button>

          <button
            type="button"
            onClick={() => void playerController.skipToPrevious()}
            className="flex size-9 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            aria-label="Previous track"
          >
            <SkipPreviousIcon size={21} />
          </button>

          <button
            type="button"
            onClick={() => void playerController.togglePlayPause()}
            className="flex size-10 items-center justify-center rounded-full bg-white text-black shadow-lg hover:scale-105 active:scale-95 transition-transform cursor-pointer"
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? <PauseActiveIcon size={19} fill="currentColor" /> : <PlayActiveIcon size={19} fill="currentColor" className="ml-0.5" />}
          </button>

          <button
            type="button"
            onClick={() => void playerController.skipToNext()}
            className="flex size-9 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            aria-label="Next track"
          >
            <SkipNextIcon size={21} />
          </button>

          <button
            type="button"
            onClick={() => playerController.cyclePlaybackOrderMode()}
            className={cn(
              "flex size-9 items-center justify-center rounded-full transition-colors cursor-pointer",
              isRepeatActive ? "text-primary hover:text-primary" : "text-white/60 hover:text-white hover:bg-white/10",
            )}
            aria-label={
              repeatMode === "repeat-one" ? "Loop current song" : repeatMode === "repeat-all" ? "Loop the queue" : "Repeat"
            }
            title={
              repeatMode === "repeat-one" ? "Loop current song" : repeatMode === "repeat-all" ? "Loop the queue" : "Repeat"
            }
          >
            {repeatMode === "repeat-one" ? (
              <RepeatOneActiveIcon size={18} />
            ) : repeatMode === "repeat-all" ? (
              <RepeatActiveIcon size={18} />
            ) : (
              <RepeatIcon size={18} />
            )}
          </button>
        </div>

        {/* Slim centered volume slider under transport buttons */}
        <FullscreenVolumeSlider />
      </div>
    );
  };

  return (
    <motion.section
      initial={isFullscreen && !reduce ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className={cn(
        "@container/lyrics relative flex h-full min-h-0 w-full flex-col overflow-hidden",
        isFullscreen ? "bg-black text-white" : "rounded-2xl",
      )}
      aria-label="Lyrics"
    >
      {/* Dynamic moving ambient background ("Cover Ambience") */}
      <CoverAmbienceCanvas artworkUrl={activeBackgroundUrl} className="!inset-0 !h-full !w-full" />

      {/* Top Centered Floating Pill in Fullscreen Mode: visible first 5s, then hover-only */}
      {isFullscreen && track && (
        <div className="group/toolbar-zone fixed top-0 left-1/2 -translate-x-1/2 z-50 px-12 pt-3 pb-6">
          <div
            className={cn(
              "transition-all duration-200 ease-out",
              showInitialToolbar
                ? "pointer-events-auto opacity-100 translate-y-0"
                : "pointer-events-none opacity-0 -translate-y-2 group-hover/toolbar-zone:pointer-events-auto group-hover/toolbar-zone:opacity-100 group-hover/toolbar-zone:translate-y-0",
            )}
          >
            <LyricsToolbar
              track={track}
              lyrics={lyrics}
              hasLyrics={hasLines}
              isSynced={isSynced}
              offsetSec={offset}
              onSetOffsetSec={(nextSec) => setLyricsOffsetExact(track.id, nextSec)}
              onSelectProvider={handleSelectProvider}
              onRefreshLyrics={() => setReloadToken((token) => token + 1)}
            />
          </div>
        </div>
      )}

      {/* Floating Controls in Fullscreen Mode */}
      {isFullscreen && (
        <div className="absolute top-6 right-6 z-50 flex items-center gap-2.5">
          {/* Volume popup fallback only when the left control card is hidden */}
          {hasLines && !showPlaybackCard && (
            <VolumeControl
              side="bottom"
              glyphSize={18}
              buttonClassName="flex items-center justify-center size-9 rounded-full bg-black/50 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white/80 hover:text-white shadow-xl transition-all cursor-pointer hover:scale-105 active:scale-95 select-none"
            />
          )}

          {/* Queue Sidebar Toggle Button */}
          <button
            type="button"
            onClick={() => playerUIStore.setQueueOpen(!playerUIState.isQueueOpen)}
            className={cn(
              "flex items-center justify-center size-9 rounded-full backdrop-blur-md border shadow-xl transition-all cursor-pointer hover:scale-105 active:scale-95 select-none",
              playerUIState.isQueueOpen
                ? "bg-white/20 border-primary/50 text-primary shadow-primary/20"
                : "bg-black/50 hover:bg-black/80 border-white/15 text-white/80 hover:text-white",
            )}
            aria-label={playerUIState.isQueueOpen ? "Close queue" : "Open queue"}
            title={playerUIState.isQueueOpen ? "Close queue" : "Queue"}
          >
            <NowPlayingViewIcon size={18} />
          </button>

          {/* Exit Fullscreen Button */}
          <button
            type="button"
            onClick={() => playerUIStore.setLyricsFullscreen(false)}
            className="flex items-center justify-center size-9 rounded-full bg-black/50 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white/80 hover:text-white shadow-xl transition-all cursor-pointer hover:scale-105 active:scale-95 group select-none"
            aria-label="Exit fullscreen"
            title="Exit fullscreen (Esc)"
          >
            <CloseIcon size={18} className="transition-transform group-hover:scale-110" />
          </button>
        </div>
      )}

      {/*
        The buttons below are navigable but never announced as they light up, so a listener
        using a screen reader would get a static sheet and no sense of where the song is.
      */}
      <p className="sr-only" role="status" aria-live="polite">
        {isSynced && activeIndex >= 0 ? lines[activeIndex]?.text ?? "" : ""}
      </p>

      {/* Top Header: Transparent Black Bar hosting Song / Video Switcher - Hidden in Fullscreen Mode */}
      {!isFullscreen && (
        <header className="shrink-0 z-30 flex items-center justify-between px-6 py-2.5 bg-black/60 backdrop-blur-md border-b border-white/10 shadow-sm pointer-events-auto w-full rounded-t-2xl">
          <div className="flex-1 flex items-center justify-start">
            <button
              type="button"
              onClick={handleClose}
              className="flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white px-3.5 py-1.5 text-xs font-semibold border border-white/15 transition-all shadow-sm cursor-pointer hover:scale-105 active:scale-95 group select-none"
              aria-label="Back"
              title="Close (Esc)"
            >
              <ArrowLeftIcon size={16} className="transition-transform group-hover:-translate-x-0.5" />
              <span>Back</span>
            </button>
          </div>
          <div className="flex-1 flex items-center justify-end gap-2">
            {track && (
              <LyricsToolbar
                track={track}
                lyrics={lyrics}
                hasLyrics={hasLines}
                isSynced={isSynced}
                offsetSec={offset}
                onSetOffsetSec={(nextSec) => setLyricsOffsetExact(track.id, nextSec)}
                onSelectProvider={handleSelectProvider}
                onRefreshLyrics={() => setReloadToken((token) => token + 1)}
              />
            )}
          </div>
        </header>
      )}

      {isFullscreen ? (
        !isLoading && !hasLines ? (
          /* Centered Player in Fullscreen when there are no lyrics */
          <div className="relative min-h-0 flex-1 flex flex-col items-center justify-center p-6 sm:p-10 select-none">
            <div className="flex flex-col items-center justify-center max-w-sm sm:max-w-md w-full">
              <div
                className="relative size-64 sm:size-72 md:size-80 lg:size-[380px] rounded-2xl overflow-hidden shadow-2xl bg-card shrink-0"
              >
                <TrackArtwork
                  artworkUrl={effectiveArtworkUrl}
                  size={420}
                  className="size-full object-cover"
                  iconSize={64}
                  loading="eager"
                />
              </div>

              {renderPlaybackControls()}
              <p className="mt-4 text-sm font-medium text-white/45 tracking-wide">
                {emptyMessage}
              </p>
            </div>
          </div>
        ) : (
          /* Split Screen Fullscreen View (Symmetric 2-column Liner layout) */
          <div className="relative min-h-0 flex-1 flex flex-col justify-center">
            <div className={cn(
              "grid gap-8 lg:gap-12 xl:gap-16 items-center max-w-[1620px] w-full mx-auto px-6 md:px-12 lg:px-16 py-6 overflow-hidden",
              showPlaybackCard ? "grid-cols-1 lg:grid-cols-12" : "grid-cols-1 max-w-5xl",
            )}>
              {/* Left Column: Symmetric Artwork Card + Transport + Volume */}
              {showPlaybackCard && (
                <div className="lg:col-span-5 flex flex-col items-center justify-center">
                  <div
                    className="relative size-64 sm:size-72 md:size-80 lg:size-[360px] xl:size-[380px] rounded-2xl overflow-hidden shadow-2xl bg-card"
                  >
                    <TrackArtwork
                      artworkUrl={effectiveArtworkUrl}
                      size={420}
                      className="size-full object-cover"
                      iconSize={64}
                      loading="eager"
                    />
                  </div>

                  {renderPlaybackControls()}
                </div>
              )}

              {/* Right Column: Liner 1:1 Canvas Lyrics */}
              <div className={cn(
                "h-[74vh] lg:h-[82vh] relative flex flex-col",
                showPlaybackCard ? "lg:col-span-7" : "lg:col-span-12 flex justify-center w-full max-w-4xl mx-auto",
              )}>
                {isLoading && (
                  <div className="px-6">
                    <LyricsSkeleton />
                  </div>
                )}

                {!isLoading && !track && <LyricsMessage text="Play something to see its lyrics." />}

                {!isLoading && hasLines && lyrics && (
                  <LinerLyricsCanvas
                    lyrics={lyrics}
                    isPlaying={isPlaying}
                    getPlaybackTimeSec={getPlaybackTimeSec}
                    effectiveIntroOffsetSec={lyrics.autoIntroOffsetSec ?? 0}
                    offsetSec={offset}
                    fontScale={fontScale}
                    duetAlignments={duetAlignments}
                    translations={translations}
                    enableAdlibs={isAdlibsMode}
                    reduceMotion={reduce}
                    onSeekLine={handleLineClick}
                    onSyncLine={handleSyncLine}
                  />
                )}
              </div>
            </div>
          </div>
        )
      ) : (
        /* Normal Mode: Liner 1:1 Canvas Lyrics ONLY */
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {isLoading && (
            <div className="mx-auto max-w-3xl px-8 pt-10">
              <LyricsSkeleton />
            </div>
          )}

          {!isLoading && !track && <LyricsMessage text="Play something to see its lyrics." />}

          {!isLoading && track && !hasLines && (
            <div className="flex h-full items-center justify-center px-6">
              <p className="text-sm font-medium text-white/55">
                {!isOnline || failed ? emptyMessage : "Cannot find lyrics"}
              </p>
            </div>
          )}

          {!isLoading && hasLines && lyrics && (
            <div className="mx-auto h-full w-full max-w-3xl px-2 sm:px-6">
              <LinerLyricsCanvas
                lyrics={lyrics}
                isPlaying={isPlaying}
                getPlaybackTimeSec={getPlaybackTimeSec}
                effectiveIntroOffsetSec={lyrics.autoIntroOffsetSec ?? 0}
                offsetSec={offset}
                fontScale={fontScale}
                duetAlignments={duetAlignments}
                translations={translations}
                enableAdlibs={isAdlibsMode}
                reduceMotion={reduce}
                onSeekLine={handleLineClick}
                onSyncLine={handleSyncLine}
              />
            </div>
          )}
        </div>
      )}
    </motion.section>
  );
}

function FullscreenVolumeSlider() {
  const playerState = usePlayerSelector(
    (state) => ({ volume: state.volume, muted: state.muted }),
    shallowEqual,
  );
  const displayed = playerState.muted ? 0 : playerState.volume;
  const percent = Math.round(displayed * 100);
  const VolumeGlyph = playerState.muted || percent === 0
    ? VolumeMutedIcon
    : displayed < 0.5
      ? VolumeSmallIcon
      : VolumeLoudIcon;

  return (
    <div className="mx-auto mt-2 flex w-60 max-w-full items-center justify-center gap-2 text-white/65">
      <button
        type="button"
        onClick={() => void playerController.toggleMute()}
        className="flex size-5 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white transition-colors cursor-pointer"
        aria-label={playerState.muted ? "Unmute" : "Mute"}
        title={playerState.muted ? `Unmute (${percent}%)` : `Mute (${percent}%)`}
      >
        <VolumeGlyph size={14} />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        onChange={(e) => {
          const next = Math.min(1, Math.max(0, Number(e.target.value) / 100));
          void playerController.setVolume(next);
        }}
        className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 focus-visible:outline-none [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,#ffffff_var(--vol-progress),rgba(255,255,255,0.22)_var(--vol-progress))] [&::-webkit-slider-thumb]:size-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:-mt-[3px]"
        style={{ "--vol-progress": `${percent}%` } as React.CSSProperties}
        aria-label={`Volume (${percent}%)`}
      />
      <span className="size-5 shrink-0" aria-hidden="true" />
    </div>
  );
}


/* Staggered bars rather than a spinner: it previews the shape of what is arriving, so the
   swap to real lines reads as content landing instead of a screen change. */
function LyricsSkeleton() {
  const widths = [72, 58, 84, 46, 66, 78, 52];
  return (
    <div className="flex flex-col gap-7 pt-10" role="status" aria-label="Loading lyrics">
      {widths.map((width, index) => (
        <div
          key={width}
          className="h-8 animate-pulse rounded-lg bg-foreground/10"
          style={{ width: `${width}%`, animationDelay: `${index * 90}ms` }}
        />
      ))}
    </div>
  );
}

function LyricsMessage({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 px-2 py-24 text-center" role="status">
      <LyricsIcon size={28} className="text-muted-foreground/50" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">{text}</p>
      {onRetry && (
        <button
          type="button"
          className="flex items-center gap-2 rounded-full bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onRetry}
        >
          <RefreshIcon size={15} aria-hidden="true" />
          Try again
        </button>
      )}
    </div>
  );
}

function FullscreenScrubber({
  durationSec,
  pendingSeekRef,
}: {
  durationSec: number;
  pendingSeekRef: React.MutableRefObject<{ target: number; at: number; index?: number } | null>;
}) {
  const [currentPlaybackTime, setCurrentPlaybackTime] = useState(() => playerController.getCurrentTime());
  const [engineDuration, setEngineDuration] = useState(() => playerController.getDuration());

  useEffect(() => {
    const updateTime = () => {
      const engineTime = playerController.getCurrentTime();
      const liveDur = playerController.getDuration();
      if (Number.isFinite(liveDur) && liveDur > 0) {
        setEngineDuration(liveDur);
      }
      const pending = pendingSeekRef.current;
      if (pending) {
        if (performance.now() - pending.at < 1200 && Math.abs(engineTime - pending.target) > 0.4) {
          setCurrentPlaybackTime(pending.target);
          return;
        }
        pendingSeekRef.current = null;
      }
      setCurrentPlaybackTime(engineTime);
    };
    updateTime();
    const interval = window.setInterval(updateTime, 150);
    return () => window.clearInterval(interval);
  }, [pendingSeekRef]);

  const totalDurationSec = Math.max(durationSec, engineDuration, 0);

  return (
    <>
      <input
        type="range"
        min={0}
        max={totalDurationSec || 100}
        step="any"
        value={currentPlaybackTime}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width > 0) {
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const t = ratio * (totalDurationSec || 100);
            pendingSeekRef.current = { target: t, at: performance.now() };
            setCurrentPlaybackTime(t);
            void playerController.seekTo(t);
          }
        }}
        onChange={(e) => {
          const t = parseFloat(e.target.value);
          pendingSeekRef.current = { target: t, at: performance.now() };
          setCurrentPlaybackTime(t);
          void playerController.seekTo(t);
        }}
        className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/20 focus-visible:outline-none transition-all [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,#ffffff_var(--slider-progress),rgba(255,255,255,0.22)_var(--slider-progress))] [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:shadow-[0_0_10px_rgba(255,255,255,0.85)]"
        style={{
          "--slider-progress": `${totalDurationSec > 0 ? Math.min(100, (currentPlaybackTime / totalDurationSec) * 100) : 0}%`,
        } as React.CSSProperties}
        aria-label="Seek track"
      />
      <div className="flex items-center justify-between text-[11px] text-white/55 tabular-nums font-medium -mt-1">
        <span>{formatMinutesSeconds(currentPlaybackTime)}</span>
        <span>{totalDurationSec > 0 ? formatMinutesSeconds(totalDurationSec) : "--:--"}</span>
      </div>
    </>
  );
}
