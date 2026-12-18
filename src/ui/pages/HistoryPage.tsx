import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { ClockIcon, HeartActiveIcon, HeartIcon, TrashIcon } from "@/ui/icons";
import type { Track } from "../../datasource/types";
import type { PlayerControllerActions } from "../../player/playerStore";
import {
  clearPlayHistory,
  removePlayHistoryEntry,
  usePlayHistory,
  type PlayHistoryEntry,
} from "../../player/playHistory";
import { TrackRow } from "../components/TrackRow";
import { useTrackContextMenu } from "../components/TrackContextMenu";
import { useNowPlaying } from "../hooks/useNowPlaying";
import type { LibraryState } from "../../player/LibraryController";
import { useLibraryState } from "../../player/playerStore";
import { useYouTubeHistorySync } from "../settings/youtubeAccount";

const DAY_MS = 86_400_000;

/** "TODAY" / "YESTERDAY" / "TUESDAY, DECEMBER 15" matching the chronological diary layout. */
function formatDayLabel(timestamp: number): string {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const startOfDay = startOfToday.getTime();

  if (timestamp >= startOfDay) return "Today";
  if (timestamp >= startOfDay - DAY_MS) return "Yesterday";

  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === startOfToday.getFullYear();
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

interface HistoryDay {
  label: string;
  entries: PlayHistoryEntry[];
}

/**
 * Everything you have played, newest first, merged into one single chronological list.
 */
export function HistoryPage({
  playerController,
  libraryState: externalLibraryState,
}: {
  playerController: PlayerControllerActions;
  libraryState?: LibraryState;
}) {
  const localLibraryState = useLibraryState();
  const libraryState = externalLibraryState ?? localLibraryState;
  const localEntries = usePlayHistory();
  const youtubeHistorySync = useYouTubeHistorySync();
  const entries = useMemo<PlayHistoryEntry[]>(() => {
    const remoteTracks = youtubeHistorySync ? (libraryState.library?.recentlyPlayed ?? []) : [];
    if (remoteTracks.length === 0) return localEntries;

    const seenIds = new Set(localEntries.map((entry) => entry.track.id));
    const oldestLocalAt = localEntries.length > 0
      ? localEntries[localEntries.length - 1].playedAt
      : Date.now();
    const merged = [...localEntries];
    remoteTracks.forEach((track, index) => {
      if (!track?.id || seenIds.has(track.id)) return;
      seenIds.add(track.id);
      merged.push({
        track,
        playedAt: oldestLocalAt - (index + 1) * 60_000,
      });
    });
    return merged;
  }, [localEntries, youtubeHistorySync, libraryState.library?.recentlyPlayed]);
  const { currentTrackId, isPlaying } = useNowPlaying();
  const { openTrackMenu, openPlaylistPicker, toggleTrackLike } = useTrackContextMenu();
  const [confirmClear, setConfirmClear] = useState(false);
  const [historyClearedAt, setHistoryClearedAt] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("amber_history_cleared_at") || 0);
    } catch {
      return 0;
    }
  });

  const likedTrackIds = useMemo(
    () => new Set((libraryState.library?.likedSongs ?? []).map((t) => t.id)),
    [libraryState.library?.likedSongs],
  );

  const days = useMemo<HistoryDay[]>(() => {
    const validEntries = historyClearedAt > 0
      ? entries.filter((e) => e.playedAt > historyClearedAt)
      : entries;

    const grouped: HistoryDay[] = [];
    for (const entry of validEntries) {
      const label = formatDayLabel(entry.playedAt);
      const last = grouped[grouped.length - 1];
      if (last?.label === label) {
        if (!last.entries.some((e) => e.track.id === entry.track.id)) {
          last.entries.push(entry);
        }
      } else {
        grouped.push({ label, entries: [entry] });
      }
    }
    return grouped;
  }, [entries, historyClearedAt]);

  const INITIAL_LIMIT = 60;
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_LIMIT);

  const totalEntriesCount = useMemo(() => {
    return days.reduce((sum, d) => sum + d.entries.length, 0);
  }, [days]);

  const visibleDays = useMemo(() => {
    let remaining = visibleLimit;
    const result: HistoryDay[] = [];
    for (const day of days) {
      if (remaining <= 0) break;
      if (day.entries.length <= remaining) {
        result.push(day);
        remaining -= day.entries.length;
      } else {
        result.push({
          label: day.label,
          entries: day.entries.slice(0, remaining),
        });
        remaining = 0;
      }
    }
    return result;
  }, [days, visibleLimit]);

  const allHistoryTracks = useMemo(() => {
    return days.flatMap((day) => day.entries.map((entry) => entry.track));
  }, [days]);

  const playHistoryTrack = (track: Track) => {
    void playerController.playTrackById(track.id, allHistoryTracks, true);
  };

  const hasAnyHistory = days.length > 0 && allHistoryTracks.length > 0;

  if (!hasAnyHistory) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center py-24">
        <span className="grid size-12 place-items-center rounded-full bg-card text-muted-foreground">
          <ClockIcon size={24} aria-hidden="true" />
        </span>
        <p className="text-sm font-medium text-foreground">No listening history yet</p>
        <p className="max-w-xs text-sm text-muted-foreground">
          Songs you play appear here with the time you played them.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-6">
      <header className="flex items-end justify-between gap-4 px-1">
        <div className="flex flex-col gap-1">
          <h1 className="text-3xl font-bold tracking-[-0.02em] text-foreground">History</h1>
          <p className="text-xs text-muted-foreground">
            {allHistoryTracks.length} {allHistoryTracks.length === 1 ? "song" : "songs"}
          </p>
        </div>

        {allHistoryTracks.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (confirmClear) {
                const now = Date.now();
                try {
                  localStorage.setItem("amber_history_cleared_at", now.toString());
                } catch {}
                setHistoryClearedAt(now);
                clearPlayHistory();
                setConfirmClear(false);
                return;
              }
              setConfirmClear(true);
            }}
            onBlur={() => setConfirmClear(false)}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              confirmClear
                ? "bg-destructive/15 text-destructive"
                : "bg-white/[0.06] text-muted-foreground hover:bg-white/[0.1] hover:text-foreground",
            )}
          >
            <TrashIcon size={14} aria-hidden="true" />
            {confirmClear ? "Click again to clear" : "Clear history"}
          </button>
        )}
      </header>

      {/* Unified Chronological History View */}
      <div className="flex flex-col gap-6">
        {visibleDays.map((day) => (
          <section key={day.label} className="flex flex-col gap-1.5">
            <h2 className="sticky top-0 z-10 -mx-2 bg-background/90 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground/75 backdrop-blur-md">
              {day.label}
            </h2>

            <div className="flex flex-col gap-0.5">
              {day.entries.map((entry, index) => {
                const isLiked = likedTrackIds.has(entry.track.id);
                const canLike = entry.track.source !== "local";
                return (
                  <TrackRow
                    key={`${entry.playedAt}:${entry.track.id}:${index}`}
                    track={entry.track}
                    index={index}
                    showAlbum
                    isCurrent={currentTrackId === entry.track.id}
                    isPlaying={isPlaying && currentTrackId === entry.track.id}
                    onSelect={() => playHistoryTrack(entry.track)}
                    onContextMenu={(event) => openTrackMenu(event, entry.track)}
                    onQuickAdd={() => openPlaylistPicker(entry.track)}
                    onQuickAddToQueue={() => playerController.addToQueue(entry.track)}
                    trailing={
                      <span className="flex shrink-0 items-center gap-4">
                        {canLike && (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void toggleTrackLike(entry.track);
                            }}
                            aria-label={isLiked ? "Unlike song" : "Like song"}
                            className={cn(
                              "grid size-7 place-items-center rounded-full transition-colors cursor-pointer",
                              isLiked
                                ? "text-foreground"
                                : "text-muted-foreground/50 opacity-0 group-hover/row:opacity-100 hover:text-foreground",
                            )}
                          >
                            {isLiked ? <HeartActiveIcon size={15} /> : <HeartIcon size={15} />}
                          </button>
                        )}
                        <span className="w-16 text-right text-xs tabular-nums text-muted-foreground/75">
                          {formatTime(entry.playedAt)}
                        </span>
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Remove ${entry.track.title} from history`}
                          className="grid size-7 place-items-center rounded-full text-muted-foreground opacity-0 transition hover:bg-white/[0.08] hover:text-foreground group-hover/row:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                          onClick={(event) => {
                            event.stopPropagation();
                            removePlayHistoryEntry(entry.playedAt);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            event.stopPropagation();
                            removePlayHistoryEntry(entry.playedAt);
                          }}
                        >
                          <TrashIcon size={14} aria-hidden="true" />
                        </span>
                      </span>
                    }
                  />
                );
              })}
            </div>
          </section>
        ))}

        {totalEntriesCount > visibleLimit && (
          <div className="flex justify-center pt-2 pb-6">
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 60)}
              className="rounded-full bg-white/[0.06] hover:bg-white/[0.12] px-6 py-2.5 text-xs font-semibold text-foreground transition-all duration-200 border border-white/10 active:scale-95 cursor-pointer shadow-sm"
            >
              Show more ({totalEntriesCount - visibleLimit} remaining)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
