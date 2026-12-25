import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn, formatMinutesSeconds } from "@/lib/utils";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  CloseIcon,
  HeartActiveIcon,
  HeartIcon,
  PauseActiveIcon,
  PlayActiveIcon,
  PlaylistIcon,
  RepeatIcon,
  RepeatOneActiveIcon,
  ShareIcon,
  ShuffleIcon,
  SkipNextIcon,
  SkipPreviousIcon,
} from "@/ui/icons";
import type { Album, Artist, Track } from "../../../datasource/types";
import { getVideoArtworkFallback } from "../../../datasource/youtube/artwork";
import {
  isArtistFollowedLocally,
  setArtistFollowedLocally,
} from "../../../player/followedArtists";
import { isShareableTrack } from "../../../player/localPlaylists";
import {
  libraryController,
  playerController,
  shallowEqual,
  useLibraryState,
  usePlayerSelector,
  usePlayerSessionSelector,
} from "../../../player/playerStore";
import {
  SpotifyService,
  type SpotifyArtistOverview,
  type SpotifyTrackCredits,
} from "../../../services/SpotifyService";
import { useTrackLyrics } from "../../hooks/useTrackLyrics";
import { usePlayHistory } from "../../../player/playHistory";
import { getLyricsOffset } from "../../settings/lyricsOffset";
import { CoverAmbienceCanvas } from "../CoverAmbienceCanvas";
import { TrackArtwork } from "../TrackArtwork";
import { useTrackContextMenu } from "../TrackContextMenu";

interface MobileNowPlayingSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenLyrics: () => void;
  onNavigateArtist: (artist: Artist) => void;
  onNavigateAlbum: (album: Album) => void;
}

function formatMonthlyListeners(count?: number | null): string | null {
  if (!count || count <= 0) return null;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M monthly listeners`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}K monthly listeners`;
  return `${count} monthly listeners`;
}

export function MobileNowPlayingSheet({
  isOpen,
  onClose,
  onOpenLyrics,
  onNavigateArtist,
  onNavigateAlbum,
}: MobileNowPlayingSheetProps) {
  const state = usePlayerSelector(
    (p) => ({
      currentTrack: p.currentTrack,
      status: p.status,
      shuffleEnabled: p.shuffleEnabled,
      playbackOrderMode: p.playbackOrderMode,
    }),
    shallowEqual,
  );
  const queueState = usePlayerSessionSelector(
    (s) => ({
      queue: s?.queue ?? [],
      queueIndex: s?.queueIndex ?? -1,
      queueWindowStart: s?.queueWindowStart ?? 0,
    }),
    shallowEqual,
  );
  const libraryState = useLibraryState();
  const playHistory = usePlayHistory();
  const { toggleTrackLike, openTrackMenu } = useTrackContextMenu();

  const currentTrack = state.currentTrack;
  const isPlaying = state.status === "playing";
  const repeatMode = state.playbackOrderMode;

  const [view, setView] = useState<"now-playing" | "queue">("now-playing");
  const [spotifyCover, setSpotifyCover] = useState<string | null>(null);
  const [credits, setCredits] = useState<SpotifyTrackCredits | null>(null);
  const [artistOverview, setArtistOverview] = useState<SpotifyArtistOverview | null>(null);
  const [relatedTracks, setRelatedTracks] = useState<Track[]>([]);
  const [similarArtists, setSimilarArtists] = useState<Artist[]>([]);
  const [copiedShare, setCopiedShare] = useState(false);
  const [followRefresh, setFollowRefresh] = useState(0);

  // Playback progress polling (4Hz while open & playing — super lightweight on Android)
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!isOpen) {
      setView("now-playing");
      return;
    }
    const sync = () => {
      setDuration(playerController.getDuration() || currentTrack?.durationSec || 0);
      setCurrentTime(playerController.getCurrentTime() || 0);
    };
    sync();
    const id = window.setInterval(sync, isPlaying ? 250 : 600);
    return () => window.clearInterval(id);
  }, [isOpen, isPlaying, currentTrack?.id, currentTrack?.durationSec]);

  const effectiveArtworkUrl =
    spotifyCover ??
    (currentTrack?.artworkUrl ||
      (currentTrack?.id ? getVideoArtworkFallback(currentTrack.id) : undefined));

  const primaryArtistName =
    currentTrack?.artists?.[0]?.name || currentTrack?.artist || "";
  const primaryArtistId = currentTrack?.artists?.[0]?.id;

  const isLiked = useMemo(() => {
    if (!currentTrack) return false;
    return Boolean(
      libraryState.library?.likedSongs?.some((t) => t.id === currentTrack.id),
    );
  }, [currentTrack, libraryState.library?.likedSongs]);

  // Fetch rich Spotify/related metadata lazily only while the sheet is open
  useEffect(() => {
    if (!isOpen || !currentTrack || currentTrack.source === "local") return;
    let active = true;
    setSpotifyCover(null);
    setCredits(null);
    setArtistOverview(null);
    setRelatedTracks([]);
    setSimilarArtists([]);

    void SpotifyService.getTrackCoverUrl(
      currentTrack.title,
      currentTrack.artist,
      currentTrack.album,
    )
      .then((url) => {
        if (active && url) setSpotifyCover(url);
      })
      .catch(() => {});

    void SpotifyService.getTrackCredits(currentTrack.title, primaryArtistName || currentTrack.artist)
      .then((data) => {
        if (active && data) setCredits(data);
      })
      .catch(() => {});

    if (primaryArtistName) {
      void SpotifyService.getArtistOverview(primaryArtistName)
        .then((overview) => {
          if (active && overview) setArtistOverview(overview);
        })
        .catch(() => {});
    }

    void libraryController
      .getRelated(currentTrack)
      .then(async (shelves) => {
        if (!active) return;
        const tracks: Track[] = [];
        const artists: Artist[] = [];
        if (Array.isArray(shelves)) {
          for (const shelf of shelves) {
            for (const t of shelf.tracks ?? []) {
              if (t.id !== currentTrack.id && !tracks.some((x) => x.id === t.id)) {
                tracks.push(t);
              }
            }
            for (const a of shelf.artists ?? []) {
              if (!artists.some((x) => x.id === a.id)) {
                artists.push(a);
              }
            }
          }
        }
        // Fallback when YT related shelves are empty so "You might also like" always populates
        if (tracks.length === 0) {
          try {
            const recs = await libraryController.getRecommendations(currentTrack);
            for (const t of recs ?? []) {
              if (t.id !== currentTrack.id && !tracks.some((x) => x.id === t.id)) {
                tracks.push(t);
              }
            }
          } catch {}
        }
        if (!active) return;
        setRelatedTracks(tracks.slice(0, 10));
        setSimilarArtists(artists.slice(0, 8));
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [isOpen, currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.album, primaryArtistName]);

  // Lyrics preview hook (shares cache with LyricsView / QueuePanel)
  const { status: lyricsStatus, lyrics } = useTrackLyrics(isOpen ? currentTrack : null);
  const activeLyricIndex = useMemo(() => {
    if (!lyrics?.lines?.length) return -1;
    const offset = getLyricsOffset(currentTrack?.id);
    const autoIntro = lyrics.autoIntroOffsetSec ?? 0;
    const t = currentTime - offset - autoIntro;
    let idx = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      const start = lyrics.lines[i]?.startTimeSec;
      if (start !== undefined && start <= t + 0.15) idx = i;
      else if (start !== undefined && start > t + 0.15) break;
    }
    return idx;
  }, [lyrics, currentTime, currentTrack?.id]);

  const previewLines = useMemo(() => {
    if (!lyrics?.lines?.length) return [];
    const startIdx = Math.max(0, activeLyricIndex >= 0 ? activeLyricIndex - 1 : 0);
    return lyrics.lines
      .slice(startIdx, startIdx + 5)
      .map((line, i) => ({ line, idx: startIdx + i }));
  }, [lyrics, activeLyricIndex]);

  const upcomingQueue = useMemo(() => {
    if (!queueState.queue.length) return [];
    const start = Math.max(0, queueState.queueIndex + 1);
    return queueState.queue.slice(start).map((track, offset) => ({
      track,
      queueIndex: queueState.queueWindowStart + start + offset,
    }));
  }, [queueState.queue, queueState.queueIndex, queueState.queueWindowStart]);

  // Keep queue recommendations flowing continuously on mobile so the queue never runs dry
  useEffect(() => {
    if (!currentTrack) return;
    if (upcomingQueue.length < 4) {
      playerController.ensureUpcomingRecommendations();
    }
  }, [currentTrack?.id, upcomingQueue.length]);

  const recentTracks = useMemo(
    () => playHistory.map((entry) => entry.track).filter((t) => t.id !== currentTrack?.id).slice(0, 15),
    [playHistory, currentTrack?.id],
  );

  const handleShare = async () => {
    if (!currentTrack || !isShareableTrack(currentTrack)) return;
    const shareUrl = `https://opentunex.vercel.app/watch?v=${encodeURIComponent(currentTrack.id)}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      }
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleToggleFollow = (artistName: string, artistId?: string) => {
    const key = artistId || artistName;
    const currentlyFollowing = isArtistFollowedLocally(key) || isArtistFollowedLocally(artistName);
    setArtistFollowedLocally(key, artistName, !currentlyFollowing);
    setFollowRefresh((n) => n + 1);
  };

  const isFollowingArtist = (artistName: string, artistId?: string) => {
    void followRefresh;
    return isArtistFollowedLocally(artistId || artistName) || isArtistFollowedLocally(artistName);
  };

  const albumInfo: Album | null = currentTrack?.album
    ? {
        id: currentTrack.albumId || currentTrack.album,
        title: currentTrack.album,
        artist: primaryArtistName,
        artworkUrl: effectiveArtworkUrl,
      }
    : null;

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <AnimatePresence>
      {isOpen && currentTrack && (
        <motion.div
          initial={{ y: "100%", opacity: 0.6 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "100%", opacity: 0.4 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-50 flex md:hidden flex-col overflow-hidden bg-[#0a0a0c] text-white"
          role="dialog"
          aria-modal="true"
          aria-label="Now Playing"
        >
          {/* Dynamic Ambient Background (matches lyrics view, lightweight on Android) */}
          <CoverAmbienceCanvas artworkUrl={effectiveArtworkUrl} intensity={0.95} />

          {/* Top Bar */}
          <header className="relative z-10 flex shrink-0 items-center justify-between gap-2 px-4 pt-[max(env(safe-area-inset-top),28px)] pb-3">
            {view === "queue" ? (
              <button
                type="button"
                onClick={() => setView("now-playing")}
                aria-label="Back to Now Playing"
                className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition cursor-pointer"
              >
                <ArrowLeftIcon size={18} />
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Now Playing"
                className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition cursor-pointer"
              >
                <ChevronDownIcon size={20} />
              </button>
            )}

            <div className="flex min-w-0 flex-1 flex-col items-center text-center">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/60">
                {view === "queue" ? "Playing Queue" : currentTrack.album ? "Playing from album" : "Now Playing"}
              </span>
              <span className="truncate max-w-full text-xs font-semibold text-white">
                {view === "queue" ? `${upcomingQueue.length} upcoming` : currentTrack.album || currentTrack.artist}
              </span>
            </div>

            {view === "now-playing" ? (
              <div className="flex items-center gap-1.5">
                {isShareableTrack(currentTrack) && (
                  <button
                    type="button"
                    onClick={() => void handleShare()}
                    aria-label="Share track"
                    className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition cursor-pointer"
                  >
                    <ShareIcon size={16} />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="flex size-9 items-center justify-center rounded-full bg-white/10 text-white active:scale-95 transition cursor-pointer"
              >
                <CloseIcon size={16} />
              </button>
            )}
          </header>

          {copiedShare && (
            <div className="pointer-events-none fixed left-1/2 top-20 z-[60] -translate-x-1/2 rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-black shadow-xl">
              Link copied
            </div>
          )}

          {view === "queue" ? (
            /* ── Full Editable Queue View ── */
            <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom),24px)] gap-4">
              {/* Now Playing Row */}
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                  Now playing
                </span>
                <div className="flex items-center gap-3 rounded-2xl bg-white/12 p-2.5">
                  <div className="size-12 shrink-0 overflow-hidden rounded-xl bg-white/10">
                    <TrackArtwork
                      artworkUrl={effectiveArtworkUrl}
                      size={120}
                      iconSize={20}
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-bold text-white">{currentTrack.title}</span>
                    <span className="truncate text-xs text-white/70">{currentTrack.artist}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void playerController.togglePlayPause()}
                    aria-label={isPlaying ? "Pause" : "Play"}
                    className="flex size-9 items-center justify-center rounded-full bg-white text-black active:scale-95 transition cursor-pointer"
                  >
                    {isPlaying ? <PauseActiveIcon size={16} /> : <PlayActiveIcon size={16} />}
                  </button>
                </div>
              </div>

              {/* Editable Up Next List */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                    Up next ({upcomingQueue.length})
                  </span>
                </div>

                {upcomingQueue.length === 0 ? (
                  <div className="rounded-2xl bg-white/[0.06] px-4 py-8 text-center text-xs text-white/60">
                    Your queue is empty. Play a song or pick something from Related.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {upcomingQueue.map((item, pos) => (
                      <div
                        key={`${item.track.id}-${item.queueIndex}`}
                        className="flex items-center gap-2.5 rounded-xl bg-white/[0.07] p-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            void playerController.playQueueTrackAt(item.queueIndex);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                        >
                          <div className="size-11 shrink-0 overflow-hidden rounded-lg bg-white/10">
                            <TrackArtwork
                              artworkUrl={item.track.artworkUrl || getVideoArtworkFallback(item.track.id)}
                              resolveReleaseFor={item.track}
                              size={100}
                              iconSize={16}
                              className="size-full object-cover"
                            />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] font-semibold text-white">
                              {item.track.title}
                            </span>
                            <span className="truncate text-[11px] text-white/60">
                              {item.track.artist}
                            </span>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={pos === 0}
                            onClick={() =>
                              playerController.moveQueueTrack(item.queueIndex, item.queueIndex - 1, false)
                            }
                            aria-label="Move up"
                            className="flex size-8 items-center justify-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-25 cursor-pointer"
                          >
                            <ArrowUpIcon size={15} />
                          </button>
                          <button
                            type="button"
                            disabled={pos === upcomingQueue.length - 1}
                            onClick={() =>
                              playerController.moveQueueTrack(item.queueIndex, item.queueIndex + 1, true)
                            }
                            aria-label="Move down"
                            className="flex size-8 items-center justify-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-25 cursor-pointer"
                          >
                            <ArrowDownIcon size={15} />
                          </button>
                          <button
                            type="button"
                            onClick={() => playerController.removeFromQueueAt(item.queueIndex)}
                            aria-label="Remove from queue"
                            className="flex size-8 items-center justify-center rounded-full text-white/70 hover:bg-red-500/20 hover:text-red-300 cursor-pointer"
                          >
                            <CloseIcon size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recently Played Section in Queue view */}
              {recentTracks.length > 0 && (
                <div className="flex shrink-0 flex-col gap-2 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                      Recently played
                    </span>
                    <span className="text-[11px] text-white/45">
                      {playHistory.length} total
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {recentTracks.map((rt) => (
                      <div
                        key={`rec-${rt.id}`}
                        className="flex items-center gap-2.5 rounded-xl bg-white/[0.05] p-2"
                      >
                        <button
                          type="button"
                          onClick={() => void playerController.loadTrack(rt)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                        >
                          <div className="size-10 shrink-0 overflow-hidden rounded-lg bg-white/10">
                            <TrackArtwork
                              artworkUrl={rt.artworkUrl || getVideoArtworkFallback(rt.id)}
                              resolveReleaseFor={rt}
                              size={80}
                              iconSize={15}
                              className="size-full object-cover"
                            />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] font-semibold text-white">
                              {rt.title}
                            </span>
                            <span className="truncate text-[11px] text-white/60">
                              {rt.artist}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => playerController.addToQueue(rt)}
                          aria-label={`Add ${rt.title} to queue`}
                          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white/80 active:scale-95 transition cursor-pointer"
                        >
                          <span className="text-sm leading-none">+</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* ── Main Spotify / YT-Music Style Now Playing Scroll View ── */
            <div className="relative z-10 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-[max(env(safe-area-inset-bottom),28px)]">
              {/* Big Album Artwork */}
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  onClick={() => {
                    if (albumInfo) {
                      onClose();
                      onNavigateAlbum(albumInfo);
                    }
                  }}
                  className="aspect-square w-full max-w-[330px] overflow-hidden rounded-2xl shadow-2xl bg-black/30 cursor-pointer active:scale-[0.99] transition"
                >
                  <TrackArtwork
                    artworkUrl={effectiveArtworkUrl}
                    size={640}
                    iconSize={72}
                    loading="eager"
                    className="size-full object-cover"
                  />
                </button>
              </div>

              {/* Title, Artist, Like & Quick Queue Button */}
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="flex min-w-0 flex-1 flex-col">
                  <h2 className="line-clamp-2 text-2xl font-bold tracking-tight text-white leading-tight">
                    {currentTrack.title}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      const targetName = primaryArtistName || currentTrack.artist;
                      if (!targetName) return;
                      onClose();
                      onNavigateArtist({
                        id: primaryArtistId || artistOverview?.spotifyId || targetName,
                        name: targetName,
                        artworkUrl: artistOverview?.avatarUrl || effectiveArtworkUrl,
                      });
                    }}
                    className="mt-1 truncate text-left text-sm font-medium text-white/80 hover:text-white active:opacity-75 transition cursor-pointer"
                  >
                    {currentTrack.artist}
                  </button>
                </div>
                <div className="flex shrink-0 items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void toggleTrackLike(currentTrack)}
                    aria-label={isLiked ? "Unlike song" : "Like song"}
                    className={cn(
                      "flex size-10 items-center justify-center rounded-full active:scale-90 transition cursor-pointer",
                      isLiked ? "text-white" : "text-white/75",
                    )}
                  >
                    {isLiked ? <HeartActiveIcon size={22} /> : <HeartIcon size={22} />}
                  </button>
                </div>
              </div>

              {/* Interactive Seek Slider */}
              <div className="flex flex-col gap-1.5">
                <input
                  type="range"
                  min={0}
                  max={duration > 0 ? duration : 100}
                  step={0.5}
                  value={duration > 0 ? Math.min(currentTime, duration) : 0}
                  disabled={duration <= 0}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setCurrentTime(next);
                    void playerController.seekTo(next);
                  }}
                  aria-label="Seek position"
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full outline-none [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white"
                  style={{
                    background: `linear-gradient(to right, #ffffff ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                  }}
                />
                <div className="flex items-center justify-between text-[11px] font-medium text-white/65 tabular-nums">
                  <span>{formatMinutesSeconds(currentTime)}</span>
                  <span>{formatMinutesSeconds(duration)}</span>
                </div>
              </div>

              {/* Big Clean Transport Controls (No EQ / Speed edits!) */}
              <div className="flex items-center justify-between px-1 py-1">
                <button
                  type="button"
                  onClick={() => playerController.toggleShuffle()}
                  aria-label="Toggle shuffle"
                  className={cn(
                    "flex size-10 items-center justify-center rounded-full active:scale-95 transition cursor-pointer",
                    state.shuffleEnabled ? "text-white" : "text-white/50",
                  )}
                >
                  <ShuffleIcon size={20} />
                </button>

                <button
                  type="button"
                  onClick={() => void playerController.skipToPrevious()}
                  aria-label="Previous track"
                  className="flex size-12 items-center justify-center rounded-full text-white active:scale-90 transition cursor-pointer"
                >
                  <SkipPreviousIcon size={28} />
                </button>

                <button
                  type="button"
                  onClick={() => void playerController.togglePlayPause()}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="flex size-16 items-center justify-center rounded-full bg-white text-black shadow-2xl active:scale-95 transition cursor-pointer"
                >
                  {isPlaying ? <PauseActiveIcon size={28} /> : <PlayActiveIcon size={28} />}
                </button>

                <button
                  type="button"
                  onClick={() => void playerController.skipToNext()}
                  aria-label="Next track"
                  className="flex size-12 items-center justify-center rounded-full text-white active:scale-90 transition cursor-pointer"
                >
                  <SkipNextIcon size={28} />
                </button>

                <button
                  type="button"
                  onClick={() => playerController.cyclePlaybackOrderMode()}
                  aria-label="Cycle repeat mode"
                  className={cn(
                    "flex size-10 items-center justify-center rounded-full active:scale-95 transition cursor-pointer",
                    repeatMode !== "in-order" ? "text-white" : "text-white/50",
                  )}
                >
                  {repeatMode === "repeat-one" ? (
                    <RepeatOneActiveIcon size={20} />
                  ) : (
                    <RepeatIcon size={20} />
                  )}
                </button>
              </div>

              {/* ── 1. Lyrics Preview Card (tapping opens full Lyrics view) ── */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenLyrics();
                }}
                className="flex shrink-0 w-full flex-col gap-3 overflow-hidden rounded-2xl bg-black/35 p-4 text-left active:scale-[0.99] transition cursor-pointer"
              >
                <div className="flex items-center justify-between w-full">
                  <span className="text-base font-bold text-white">Lyrics</span>
                  <span className="rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white">
                    Show lyrics
                  </span>
                </div>

                {lyricsStatus === "loading" || lyricsStatus === "idle" ? (
                  <div className="flex flex-col gap-2 py-2">
                    {[85, 65, 78].map((w, i) => (
                      <div key={i} className="h-3.5 rounded-full bg-white/15" style={{ width: `${w}%` }} />
                    ))}
                  </div>
                ) : previewLines.length === 0 ? (
                  <span className="text-xs text-white/60 py-2">
                    No lyrics available yet — tap to open lyrics page.
                  </span>
                ) : (
                  <div className="flex flex-col gap-1.5 w-full min-w-0">
                    {previewLines.map(({ line, idx }) => {
                      const displayLine =
                        line.words && line.words.length > 0
                          ? line.words
                              .map((w) => w.text.trim())
                              .filter(Boolean)
                              .join(" ")
                          : line.text;
                      return (
                        <p
                          key={idx}
                          className={cn(
                            "text-[15px] font-bold leading-snug break-words transition-colors",
                            idx === activeLyricIndex ? "text-white" : "text-white/45",
                          )}
                        >
                          {displayLine || "♪"}
                        </p>
                      );
                    })}
                  </div>
                )}
              </button>

              {/* ── 2. Up Next / Queue Preview Card (Replaces TRACK DETAILS!) ── */}
              <div className="flex shrink-0 flex-col gap-3 rounded-2xl bg-black/35 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <PlaylistIcon size={16} className="text-white/80" />
                    <span className="text-sm font-bold text-white">Up next</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setView("queue")}
                    className="rounded-full bg-white/15 px-3 py-1 text-[11px] font-semibold text-white active:scale-95 transition cursor-pointer"
                  >
                    {upcomingQueue.length > 0 ? `Open queue (${upcomingQueue.length})` : "Open queue"}
                  </button>
                </div>

                {upcomingQueue.length === 0 ? (
                  <span className="text-xs text-white/60 py-1">
                    No upcoming songs queued yet.
                  </span>
                ) : (
                  <div className="flex flex-col gap-2">
                    {upcomingQueue.slice(0, 3).map((item) => (
                      <button
                        key={`${item.track.id}-${item.queueIndex}`}
                        type="button"
                        onClick={() => void playerController.playQueueTrackAt(item.queueIndex)}
                        className="flex items-center gap-3 rounded-xl bg-white/[0.06] p-2 text-left active:scale-[0.99] transition cursor-pointer"
                      >
                        <div className="size-10 shrink-0 overflow-hidden rounded-lg bg-white/10">
                          <TrackArtwork
                            artworkUrl={item.track.artworkUrl || getVideoArtworkFallback(item.track.id)}
                            resolveReleaseFor={item.track}
                            size={80}
                            iconSize={16}
                            className="size-full object-cover"
                          />
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-[13px] font-semibold text-white">
                            {item.track.title}
                          </span>
                          <span className="truncate text-[11px] text-white/60">
                            {item.track.artist}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* ── 3. Credits Card ── */}
              {(credits?.artists?.length || credits?.writers?.length || credits?.producers?.length) ? (
                <div className="flex shrink-0 flex-col gap-3 rounded-2xl bg-black/35 p-4">
                  <span className="text-xs font-bold uppercase tracking-wider text-white/75">
                    Credits
                  </span>
                  {credits.artists && credits.artists.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-white/50">
                        Performed by
                      </span>
                      {credits.artists.slice(0, 4).map((a, i) => {
                        const artistKey = a.uri || a.name;
                        const following = isFollowingArtist(a.name, artistKey);
                        return (
                          <div key={`${a.name}-${i}`} className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onNavigateArtist({
                                  id: artistKey,
                                  name: a.name,
                                  artworkUrl: a.avatarUrl,
                                });
                              }}
                              className="flex min-w-0 flex-1 flex-col text-left cursor-pointer"
                            >
                              <span className="truncate text-sm font-semibold text-white">{a.name}</span>
                              <span className="text-[11px] text-white/55">
                                {i === 0 ? "Main Artist" : "Featured Artist"}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleFollow(a.name, artistKey)}
                              className={cn(
                                "shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold transition cursor-pointer",
                                following
                                  ? "bg-white/20 text-white"
                                  : "border border-white/25 text-white",
                              )}
                            >
                              {following ? "Following" : "Follow"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {credits.writers && credits.writers.length > 0 && (
                    <div className="flex flex-col gap-1 border-t border-white/10 pt-2.5">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-white/50">
                        Written by
                      </span>
                      <span className="text-xs text-white/80">
                        {credits.writers.slice(0, 4).map((w) => w.name).join(", ")}
                      </span>
                    </div>
                  )}
                </div>
              ) : null}

              {/* ── 4. From the Album Card ── */}
              {albumInfo && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateAlbum(albumInfo);
                  }}
                  className="flex shrink-0 items-center gap-3 rounded-2xl bg-black/35 p-3 text-left active:scale-[0.99] transition cursor-pointer"
                >
                  <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-white/10">
                    <TrackArtwork
                      artworkUrl={effectiveArtworkUrl}
                      size={100}
                      variant="album"
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-white/55">
                      From the album
                    </span>
                    <span className="truncate text-sm font-bold text-white">{albumInfo.title}</span>
                  </div>
                </button>
              )}

              {/* ── 5. About the Artist Card ── */}
              {artistOverview && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateArtist({
                      id: primaryArtistId || artistOverview.spotifyId || primaryArtistName,
                      name: primaryArtistName,
                      artworkUrl: artistOverview.avatarUrl || effectiveArtworkUrl,
                    });
                  }}
                  className="shrink-0 overflow-hidden rounded-2xl bg-black/35 text-left active:scale-[0.99] transition cursor-pointer"
                >
                  {(artistOverview.headerUrl || artistOverview.avatarUrl) && (
                    <div className="relative h-36 w-full overflow-hidden">
                      <img
                        src={artistOverview.headerUrl || artistOverview.avatarUrl || undefined}
                        alt={primaryArtistName}
                        referrerPolicy="no-referrer"
                        className="size-full object-cover"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                      <span className="absolute left-4 top-3 text-[11px] font-bold uppercase tracking-wider text-white/90">
                        About the artist
                      </span>
                      <span className="absolute bottom-3 left-4 text-lg font-bold text-white">
                        {primaryArtistName}
                      </span>
                    </div>
                  )}
                  <div className="flex flex-col gap-1.5 p-4">
                    {formatMonthlyListeners(artistOverview.monthlyListeners) && (
                      <span className="text-xs font-semibold text-white/75">
                        {formatMonthlyListeners(artistOverview.monthlyListeners)}
                      </span>
                    )}
                    {(artistOverview.cleanBio || artistOverview.bio) && (
                      <p className="line-clamp-3 text-xs leading-relaxed text-white/65">
                        {artistOverview.cleanBio || artistOverview.bio}
                      </p>
                    )}
                  </div>
                </button>
              )}

              {/* ── 6. You Might Also Like ── */}
              {relatedTracks.length > 0 && (
                <div className="flex shrink-0 flex-col gap-2.5 rounded-2xl bg-black/35 p-4">
                  <span className="text-xs font-bold uppercase tracking-wider text-white/75">
                    You might also like
                  </span>
                  <div className="flex flex-col gap-2">
                    {relatedTracks.map((rt) => (
                      <div key={rt.id} className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => void playerController.loadTrack(rt)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                        >
                          <div className="size-10 shrink-0 overflow-hidden rounded-lg bg-white/10">
                            <TrackArtwork
                              artworkUrl={rt.artworkUrl || getVideoArtworkFallback(rt.id)}
                              size={80}
                              className="size-full object-cover"
                            />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] font-semibold text-white">
                              {rt.title}
                            </span>
                            <span className="truncate text-[11px] text-white/60">
                              {rt.artist}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            playerController.addToQueue(rt);
                          }}
                          aria-label={`Add ${rt.title} to queue`}
                          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-white/20 text-white/80 active:scale-95 transition cursor-pointer"
                        >
                          <span className="text-sm leading-none">+</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ── 7. Similar Artists ── */}
              {similarArtists.length > 0 && (
                <div className="flex shrink-0 flex-col gap-2.5 rounded-2xl bg-black/35 p-4">
                  <span className="text-xs font-bold uppercase tracking-wider text-white/75">
                    Similar artists
                  </span>
                  <div className="flex items-start gap-4 overflow-x-auto pb-1 no-scrollbar">
                    {similarArtists.map((sa) => (
                      <button
                        key={sa.id}
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigateArtist(sa);
                        }}
                        className="flex w-16 shrink-0 flex-col items-center gap-1.5 text-center cursor-pointer"
                      >
                        <div className="size-16 overflow-hidden rounded-full bg-white/10">
                          <TrackArtwork
                            artworkUrl={sa.artworkUrl}
                            size={120}
                            variant="artist"
                            className="size-full object-cover"
                          />
                        </div>
                        <span className="w-full truncate text-[11px] font-medium text-white/85">
                          {sa.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Subtle More Options row */}
              <button
                type="button"
                onClick={(e) => {
                  openTrackMenu(e, currentTrack);
                }}
                className="mx-auto rounded-full bg-white/10 px-4 py-1.5 text-[11px] font-semibold text-white/75 cursor-pointer"
              >
                More options
              </button>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
