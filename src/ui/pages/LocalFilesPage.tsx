import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cn } from "@/lib/utils";
import {
  CloseIcon,
  DownloadIcon,
  FolderOpenIcon,
  PlayActiveIcon,
  PlusIcon,
  SearchIcon,
  ShuffleIcon,
  SortIcon,
  TrashIcon,
} from "@/ui/icons";
import type { Playlist, Track } from "../../datasource/types";
import type { PlayerControllerActions } from "../../player/playerStore";
import { TrackRow } from "../components/TrackRow";
import { useTrackContextMenu } from "../components/TrackContextMenu";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { CollectionIconTile } from "../components/CollectionIconTile";
import {
  addLocalMusicFilePaths,
  removeLocalMusicFilePath,
  scanAddedLocalFiles,
  scanLocalMusicFolder,
  setLocalMusicFolder,
  useAddedLocalFilePaths,
  useLocalMusicFolder,
} from "../../player/localFilesManager";
import {
  removeAllDownloads,
  removeDownload,
  useOfflineState,
} from "../../player/offlineStore";

const AUDIO_EXTENSIONS = ["mp3", "flac", "m4a", "ogg", "opus", "wav", "aac", "wma"];
const AUDIO_EXT_REGEX = /\.(mp3|flac|m4a|ogg|opus|wav|aac|wma)$/i;

type LocalSort = "recent" | "title" | "artist";
type DeviceSectionTab = "all" | "local" | "downloaded";

function formatSize(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function LocalFilesPage({
  playerController,
  initialSection = "all",
}: {
  playerController: PlayerControllerActions;
  onNavigatePlaylist?: (playlist: Playlist) => void;
  initialSection?: DeviceSectionTab;
}) {
  const currentFolder = useLocalMusicFolder();
  const addedPaths = useAddedLocalFilePaths();
  const offline = useOfflineState();
  const [sectionTab, setSectionTab] = useState<DeviceSectionTab>(initialSection);
  const [folderTracks, setFolderTracks] = useState<Track[]>([]);
  const [addedTracks, setAddedTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [sortMode, setSortMode] = useState<LocalSort>("recent");
  const [isDragActive, setIsDragActive] = useState(false);
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
  const { currentTrackId, isPlaying } = useNowPlaying();
  const { openTrackMenu, openPlaylistPicker } = useTrackContextMenu();

  useEffect(() => {
    setSectionTab(initialSection);
  }, [initialSection]);

  useEffect(() => {
    let active = true;
    if (!currentFolder) {
      setFolderTracks([]);
      return;
    }
    setLoading(true);
    scanLocalMusicFolder(currentFolder)
      .then((scanned) => {
        if (active) setFolderTracks(scanned);
      })
      .catch((err) => {
        console.error("Error scanning local folder:", err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentFolder]);

  useEffect(() => {
    let active = true;
    if (!addedPaths.length) {
      setAddedTracks([]);
      return;
    }
    scanAddedLocalFiles(addedPaths)
      .then((scanned) => {
        if (active) setAddedTracks(scanned);
      })
      .catch((err) => {
        console.error("Error scanning added local files:", err);
      });
    return () => {
      active = false;
    };
  }, [addedPaths]);

  // Listen to Tauri file drag-drop so dropping files anywhere on the window works
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "over" || event.payload.type === "enter") {
            setIsDragActive(true);
          } else if (event.payload.type === "leave") {
            setIsDragActive(false);
          } else if (event.payload.type === "drop") {
            setIsDragActive(false);
            const droppedAudio = (event.payload.paths ?? []).filter((p) =>
              AUDIO_EXT_REGEX.test(p),
            );
            if (droppedAudio.length > 0) {
              void addLocalMusicFilePaths(droppedAudio);
            }
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Non-Tauri environment fallback
    }
    return () => {
      unlisten?.();
    };
  }, []);

  const allLocalTracks = useMemo(() => {
    const byPath = new Map<string, Track>();
    for (const t of [...addedTracks, ...folderTracks]) {
      const key = t.localPath || t.id;
      if (!byPath.has(key)) byPath.set(key, t);
    }
    return [...byPath.values()];
  }, [addedTracks, folderTracks]);

  const downloadedEntries = useMemo(
    () => Object.values(offline.entries).sort((a, b) => b.downloadedAt - a.downloadedAt),
    [offline.entries],
  );

  const inFlightDownloads = useMemo(() => {
    const ids = [
      ...(offline.downloadingId ? [offline.downloadingId] : []),
      ...offline.queued,
    ];
    return ids
      .map((id) => offline.pending[id])
      .filter((track): track is Track => Boolean(track));
  }, [offline.downloadingId, offline.pending, offline.queued]);

  const applyFilterAndSort = useCallback(
    (source: Track[]) => {
      let list = source;
      if (filterText.trim()) {
        const q = filterText.trim().toLowerCase();
        list = list.filter(
          (t) =>
            t.title.toLowerCase().includes(q)
            || t.artist.toLowerCase().includes(q)
            || (t.album && t.album.toLowerCase().includes(q)),
        );
      }
      if (sortMode === "title") {
        return [...list].sort((a, b) => a.title.localeCompare(b.title));
      }
      if (sortMode === "artist") {
        return [...list].sort((a, b) => a.artist.localeCompare(b.artist));
      }
      return list;
    },
    [filterText, sortMode],
  );

  const filteredLocalTracks = useMemo(
    () => applyFilterAndSort(allLocalTracks),
    [allLocalTracks, applyFilterAndSort],
  );

  const filteredDownloadedTracks = useMemo(
    () => applyFilterAndSort(downloadedEntries.map((entry) => entry.track)),
    [downloadedEntries, applyFilterAndSort],
  );

  const activePlaybackTracks = useMemo(() => {
    if (sectionTab === "local") return filteredLocalTracks;
    if (sectionTab === "downloaded") return filteredDownloadedTracks;
    return [...filteredLocalTracks, ...filteredDownloadedTracks];
  }, [sectionTab, filteredLocalTracks, filteredDownloadedTracks]);

  const handleAddFiles = useCallback(async () => {
    try {
      const selected = await open({
        directory: false,
        multiple: true,
        title: "Add audio files",
        filters: [{ name: "Audio Files", extensions: AUDIO_EXTENSIONS }],
      });
      const paths = Array.isArray(selected)
        ? selected
        : typeof selected === "string"
          ? [selected]
          : [];
      if (paths.length > 0) {
        await addLocalMusicFilePaths(paths);
      }
    } catch (err) {
      console.error("Failed to pick audio files:", err);
    }
  }, []);

  const handleChooseFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Select Local Music Folder",
      });
      if (selected && typeof selected === "string") {
        setLocalMusicFolder(selected);
      }
    } catch (err) {
      console.error("Failed to pick folder:", err);
    }
  }, []);

  const handlePlayAll = (shuffle = false) => {
    if (!activePlaybackTracks.length) return;
    const queue = [...activePlaybackTracks];
    if (shuffle) {
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [queue[i], queue[j]] = [queue[j], queue[i]];
      }
    }
    void playerController.playTrackById(queue[0].id, queue, true);
  };

  const cycleSort = () => {
    setSortMode((prev) => (prev === "recent" ? "title" : prev === "title" ? "artist" : "recent"));
  };

  const addedPathSet = useMemo(() => new Set(addedPaths), [addedPaths]);
  const totalCount = allLocalTracks.length + downloadedEntries.length;
  const showLocalSection = sectionTab === "all" || sectionTab === "local";
  const showDownloadedSection = sectionTab === "all" || sectionTab === "downloaded";

  return (
    <div
      className={cn(
        "flex min-h-full flex-col gap-5 pb-6 transition-colors",
        isDragActive && "ring-2 ring-primary/60 rounded-2xl",
      )}
    >
      {/* Playlist-style Header */}
      <header className="flex flex-col sm:flex-row sm:items-end gap-5 pt-1">
        <CollectionIconTile
          variant="device"
          sizeClass="size-28 sm:size-32 rounded-2xl shadow-2xl"
          iconSize={50}
        />
        <div className="flex flex-col gap-1.5 min-w-0 pb-0.5">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-foreground">
            On this device
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Audio files you added and songs downloaded for offline listening. Everything stays on this computer.
          </p>
          <p className="text-xs font-medium text-muted-foreground/85 tabular-nums mt-0.5">
            {totalCount} {totalCount === 1 ? "song" : "songs"}
            {` • ${allLocalTracks.length} added • ${downloadedEntries.length} downloaded`}
            {offline.usedBytes > 0 ? ` (${formatSize(offline.usedBytes)})` : ""}
            {currentFolder ? ` • Folder: ${currentFolder.split(/[\\/]/).pop()}` : ""}
          </p>
        </div>
      </header>

      {/* Section Filter Tabs + Action Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handlePlayAll(false)}
            disabled={!activePlaybackTracks.length}
            className="flex items-center gap-2 rounded-lg bg-white/[0.08] px-4 py-2 text-xs font-semibold text-foreground transition-all hover:bg-white/[0.14] disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
          >
            <PlayActiveIcon size={14} aria-hidden="true" />
            <span>Play all</span>
          </button>
          <button
            type="button"
            onClick={() => handlePlayAll(true)}
            disabled={!activePlaybackTracks.length}
            aria-label="Shuffle device songs"
            title="Shuffle"
            className="grid size-8 place-items-center rounded-lg bg-white/[0.06] text-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-foreground disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
          >
            <ShuffleIcon size={15} aria-hidden="true" />
          </button>

          <div
            role="tablist"
            aria-label="On this device sections"
            className="ml-1 flex items-center gap-1 rounded-lg bg-white/[0.04] p-0.5"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "local", label: `Your files (${allLocalTracks.length})` },
                { id: "downloaded", label: `Downloaded (${downloadedEntries.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={sectionTab === tab.id}
                onClick={() => setSectionTab(tab.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                  sectionTab === tab.id
                    ? "bg-white/[0.14] text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <SearchIcon
              size={14}
              className="pointer-events-none absolute left-3 text-muted-foreground"
            />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Search on device"
              className="w-44 sm:w-52 rounded-lg bg-white/[0.06] border border-white/[0.06] pl-8 pr-7 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/75 focus:outline-none focus:border-white/20"
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText("")}
                className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="Clear filter"
              >
                <CloseIcon size={12} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={cycleSort}
            title={`Sort: ${sortMode}`}
            aria-label={`Sort by ${sortMode}`}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.06] px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
          >
            <SortIcon size={15} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => void handleChooseFolder()}
            title={currentFolder ? `Folder: ${currentFolder}` : "Add music folder"}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
          >
            <FolderOpenIcon size={14} aria-hidden="true" />
            <span>Folder</span>
          </button>

          <button
            type="button"
            onClick={() => void handleAddFiles()}
            className="flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.1] px-3.5 text-xs font-semibold text-foreground transition-colors hover:bg-white/[0.16] cursor-pointer"
          >
            <PlusIcon size={14} aria-hidden="true" />
            <span>Add files</span>
          </button>
        </div>
      </div>

      {/* Section 1: User's Own Local Files */}
      {showLocalSection && (
        <section className="flex flex-col gap-2 rounded-2xl bg-white/[0.02] border border-white/[0.05] p-3 sm:p-4">
          <div className="flex items-center justify-between px-1 pb-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">Added from your device</h2>
              <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {filteredLocalTracks.length}
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              MP3, FLAC, M4A, OGG, OPUS, WAV
            </span>
          </div>

          {loading && allLocalTracks.length === 0 ? (
            <div className="flex min-h-[160px] items-center justify-center text-sm text-muted-foreground">
              Scanning local audio files...
            </div>
          ) : filteredLocalTracks.length === 0 ? (
            <div className="flex min-h-[190px] flex-col items-center justify-center gap-3 text-center px-4 py-8">
              <div className="grid size-11 place-items-center rounded-xl bg-white/[0.05] text-muted-foreground">
                <FolderOpenIcon size={20} aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-1 max-w-sm">
                <h3 className="text-sm font-semibold text-foreground">
                  {filterText.trim() ? "No matching local files" : "No added files yet"}
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {filterText.trim()
                    ? `No tracks match "${filterText.trim()}".`
                    : "Add audio files or a music folder, or drag & drop files anywhere in the window."}
                </p>
              </div>
              {!filterText.trim() && (
                <button
                  type="button"
                  onClick={() => void handleAddFiles()}
                  className="mt-1 rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground transition hover:opacity-90 active:scale-95 cursor-pointer"
                >
                  Add files
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredLocalTracks.map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  isCurrent={currentTrackId === track.id}
                  isPlaying={isPlaying && currentTrackId === track.id}
                  showArtwork
                  showAlbum
                  showDownload={false}
                  showRating={false}
                  onSelect={() => void playerController.playTrackById(track.id, filteredLocalTracks, true)}
                  onContextMenu={(e) => openTrackMenu(e, track)}
                  onQuickAddToQueue={() => playerController.addTracksToQueue([track])}
                  onQuickAdd={() => openPlaylistPicker(track)}
                  trailing={
                    track.localPath && addedPathSet.has(track.localPath) ? (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Remove ${track.title} from On this device`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (track.localPath) removeLocalMusicFilePath(track.localPath);
                        }}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" && e.key !== " ") return;
                          e.preventDefault();
                          e.stopPropagation();
                          if (track.localPath) removeLocalMusicFilePath(track.localPath);
                        }}
                        className="grid size-7 place-items-center rounded-full text-muted-foreground opacity-0 transition hover:bg-white/[0.08] hover:text-foreground group-hover/row:opacity-100 cursor-pointer"
                      >
                        <TrashIcon size={14} aria-hidden="true" />
                      </span>
                    ) : undefined
                  }
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Section 2: Downloaded Offline Songs */}
      {showDownloadedSection && (
        <section className="flex flex-col gap-2 rounded-2xl bg-white/[0.02] border border-white/[0.05] p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">Downloaded songs</h2>
              <span className="rounded-full bg-white/[0.07] px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {filteredDownloadedTracks.length}
              </span>
              {offline.usedBytes > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  • {formatSize(offline.usedBytes)}
                </span>
              )}
              {inFlightDownloads.length > 0 && (
                <span className="text-xs text-primary tabular-nums">
                  • {inFlightDownloads.length} downloading
                </span>
              )}
            </div>

            {downloadedEntries.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (confirmRemoveAll) {
                    void removeAllDownloads();
                    setConfirmRemoveAll(false);
                    return;
                  }
                  setConfirmRemoveAll(true);
                }}
                onBlur={() => setConfirmRemoveAll(false)}
                className={cn(
                  "rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer",
                  confirmRemoveAll
                    ? "bg-destructive/15 text-destructive"
                    : "bg-white/[0.06] text-muted-foreground hover:bg-white/[0.1] hover:text-foreground",
                )}
              >
                {confirmRemoveAll ? "Click again to remove all" : "Remove all downloads"}
              </button>
            )}
          </div>

          {inFlightDownloads.length > 0 && (
            <div className="flex flex-col gap-0.5">
              {inFlightDownloads.map((track, index) => {
                const isActive = offline.downloadingId === track.id;
                return (
                  <TrackRow
                    key={`pending:${track.id}`}
                    track={track}
                    index={index}
                    isCurrent={false}
                    isPlaying={false}
                    onSelect={() => void playerController.playTrackById(track.id, [track], true)}
                    onContextMenu={(event) => openTrackMenu(event, track)}
                    showDownload
                    showRating={false}
                    className="opacity-75"
                    trailing={
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {isActive
                          ? offline.progress !== null
                            ? `${offline.progress}%`
                            : "Downloading"
                          : "Queued"}
                      </span>
                    }
                  />
                );
              })}
            </div>
          )}

          {filteredDownloadedTracks.length === 0 && inFlightDownloads.length === 0 ? (
            <div className="flex min-h-[160px] flex-col items-center justify-center gap-2.5 text-center px-4 py-6">
              <div className="grid size-11 place-items-center rounded-xl bg-white/[0.05] text-muted-foreground">
                <DownloadIcon size={20} aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-1 max-w-sm">
                <h3 className="text-sm font-semibold text-foreground">
                  {filterText.trim() ? "No matching downloaded songs" : "Nothing downloaded yet"}
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {filterText.trim()
                    ? `No downloaded tracks match "${filterText.trim()}".`
                    : "Use the download button on any song to keep it on this machine for offline playback."}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredDownloadedTracks.map((track, index) => (
                <TrackRow
                  key={`dl:${track.id}`}
                  track={track}
                  index={index}
                  isCurrent={currentTrackId === track.id}
                  isPlaying={isPlaying && currentTrackId === track.id}
                  showArtwork
                  showAlbum
                  showDownload
                  showRating
                  onSelect={() => void playerController.playTrackById(track.id, filteredDownloadedTracks, true)}
                  onContextMenu={(e) => openTrackMenu(e, track)}
                  onQuickAddToQueue={() => playerController.addTracksToQueue([track])}
                  onQuickAdd={() => openPlaylistPicker(track)}
                  trailing={
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`Remove ${track.title} from downloads`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeDownload(track.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        e.stopPropagation();
                        void removeDownload(track.id);
                      }}
                      className="grid size-7 place-items-center rounded-full text-muted-foreground opacity-0 transition hover:bg-white/[0.08] hover:text-foreground group-hover/row:opacity-100 cursor-pointer"
                    >
                      <TrashIcon size={14} aria-hidden="true" />
                    </span>
                  }
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
