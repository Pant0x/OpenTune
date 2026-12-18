import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  CloseIcon,
  FolderOpenIcon,
  ImageIcon,
  MusicNoteIcon,
  PlusIcon,
  SearchIcon,
} from "@/ui/icons";
import type { Playlist, Track } from "../../datasource/types";
import { searchController, useLibraryState } from "../../player/playerStore";
import { useOfflineState } from "../../player/offlineStore";
import { usePlayHistory } from "../../player/playHistory";
import {
  addLocalPlaylistPath,
  addTracksToLocalPlaylist,
  createLocalPlaylist,
  LOCAL_IMAGE_PREFIX,
  localPlaylistToPlaylist,
} from "../../player/localPlaylists";
import { setCustomPlaylistArtwork } from "../../player/playlistArtwork";
import { isGuestRestricted, promptAccountSignIn } from "../../lib/guestMode";
import { TrackArtwork } from "./TrackArtwork";

const AUDIO_EXTENSIONS = ["mp3", "flac", "m4a", "ogg", "opus", "wav", "aac", "wma"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

type CreatorMode = "local" | "existing";
type ExistingFilter = "all" | "liked" | "downloaded" | "history";

interface CreatePlaylistModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (playlist: Playlist) => void;
}

export function CreatePlaylistModal({
  isOpen,
  onClose,
  onCreated,
}: CreatePlaylistModalProps) {
  const libraryState = useLibraryState();
  const offline = useOfflineState();
  const playHistory = usePlayHistory();

  const [name, setName] = useState("");
  const [mode, setMode] = useState<CreatorMode>("local");
  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [applyCoverToTracks, setApplyCoverToTracks] = useState(true);
  const [localPaths, setLocalPaths] = useState<string[]>([]);

  const [existingFilter, setExistingFilter] = useState<ExistingFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [onlineResults, setOnlineResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedTracks, setSelectedTracks] = useState<Record<string, Track>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (isGuestRestricted()) {
      onClose();
      promptAccountSignIn();
      return;
    }
    setName("");
    setMode("local");
    setCoverPath(null);
    setApplyCoverToTracks(true);
    setLocalPaths([]);
    setExistingFilter("all");
    setSearchQuery("");
    setOnlineResults([]);
    setSelectedTracks({});
    setIsSaving(false);
    setError(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || mode !== "existing") return;
    const q = searchQuery.trim();
    if (q.length < 2) {
      setOnlineResults([]);
      setIsSearching(false);
      return;
    }
    let active = true;
    setIsSearching(true);
    const timer = window.setTimeout(() => {
      void searchController
        .searchTracks(q)
        .then((tracks) => {
          if (active) setOnlineResults(tracks.slice(0, 25));
        })
        .catch(() => {
          if (active) setOnlineResults([]);
        })
        .finally(() => {
          if (active) setIsSearching(false);
        });
    }, 280);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isOpen, mode, searchQuery]);

  const savedPool = useMemo(() => {
    const liked = libraryState.library?.likedSongs ?? [];
    const downloaded = Object.values(offline.entries).map((e) => e.track);
    const history = playHistory.map((e) => e.track);

    let raw: Track[] = [];
    if (existingFilter === "liked") raw = liked;
    else if (existingFilter === "downloaded") raw = downloaded;
    else if (existingFilter === "history") raw = history;
    else raw = [...liked, ...downloaded, ...history];

    const deduped: Track[] = [];
    const seen = new Set<string>();
    for (const track of raw) {
      if (!track?.id || seen.has(track.id)) continue;
      seen.add(track.id);
      deduped.push(track);
    }

    const q = searchQuery.trim().toLowerCase();
    const filteredSaved = q
      ? deduped.filter(
          (t) =>
            t.title.toLowerCase().includes(q)
            || t.artist.toLowerCase().includes(q)
            || (t.album && t.album.toLowerCase().includes(q)),
        )
      : deduped;

    if (!q || existingFilter !== "all") return filteredSaved;

    // Merge online search results cleanly below matching local saved tracks
    const result = [...filteredSaved];
    const existingIds = new Set(result.map((t) => t.id));
    for (const t of onlineResults) {
      if (!existingIds.has(t.id)) {
        existingIds.add(t.id);
        result.push(t);
      }
    }
    return result;
  }, [
    libraryState.library?.likedSongs,
    offline.entries,
    playHistory,
    existingFilter,
    searchQuery,
    onlineResults,
  ]);

  if (!isOpen) return null;

  const coverPreviewUrl = coverPath ? `${LOCAL_IMAGE_PREFIX}${coverPath}` : undefined;
  const selectedTrackList = Object.values(selectedTracks);

  const handlePickCover = async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        title: "Choose playlist cover art",
        filters: [{ name: "Images", extensions: IMAGE_EXTENSIONS }],
      });
      if (typeof selected === "string" && selected.trim()) {
        setCoverPath(selected);
      }
    } catch (err) {
      console.error("Failed to pick playlist cover:", err);
    }
  };

  const handlePickLocalFiles = async () => {
    try {
      const selected = await openDialog({
        directory: false,
        multiple: true,
        title: "Choose audio files for playlist",
        filters: [{ name: "Audio Files", extensions: AUDIO_EXTENSIONS }],
      });
      const picked = Array.isArray(selected)
        ? selected
        : typeof selected === "string"
          ? [selected]
          : [];
      if (picked.length > 0) {
        setLocalPaths((prev) => Array.from(new Set([...prev, ...picked])));
      }
    } catch (err) {
      console.error("Failed to pick local audio files:", err);
    }
  };

  const handlePickLocalFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Choose music folder for playlist",
      });
      if (typeof selected === "string" && selected.trim()) {
        setLocalPaths((prev) => Array.from(new Set([...prev, selected])));
      }
    } catch (err) {
      console.error("Failed to pick local folder:", err);
    }
  };

  const toggleTrackSelection = (track: Track) => {
    setSelectedTracks((prev) => {
      if (prev[track.id]) {
        const next = { ...prev };
        delete next[track.id];
        return next;
      }
      return { ...prev, [track.id]: track };
    });
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a playlist name.");
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const created = createLocalPlaylist(trimmed);

      for (const path of localPaths) {
        addLocalPlaylistPath(created.id, path);
      }

      const customCoverUrl = coverPath ? `${LOCAL_IMAGE_PREFIX}${coverPath}` : undefined;
      if (selectedTrackList.length > 0) {
        const tracksToStore =
          applyCoverToTracks && customCoverUrl
            ? selectedTrackList.map((t) => ({ ...t, artworkUrl: customCoverUrl }))
            : selectedTrackList;
        addTracksToLocalPlaylist(tracksToStore, created);
      }

      if (coverPath) {
        await setCustomPlaylistArtwork(created.id, coverPath, {
          applyToTracks: applyCoverToTracks,
        });
      }

      const playlistObj: Playlist = {
        ...localPlaylistToPlaylist(created),
        localPaths,
        ...(customCoverUrl ? { artworkUrl: customCoverUrl } : {}),
      };
      onCreated(playlistObj);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create playlist.");
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create playlist"
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[88vh] w-full max-w-xl flex-col gap-4 overflow-hidden rounded-2xl bg-card p-6 text-foreground shadow-2xl border border-white/10"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">Create Playlist</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-full p-1.5 text-muted-foreground transition hover:bg-white/10 hover:text-foreground cursor-pointer"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {/* Cover + Playlist Name */}
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => void handlePickCover()}
            title="Choose cover art"
            className="group relative size-24 shrink-0 overflow-hidden rounded-xl bg-white/[0.05] shadow-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {coverPreviewUrl ? (
              <TrackArtwork
                artworkUrl={coverPreviewUrl}
                size={96}
                variant="playlist"
                className="size-full object-cover"
              />
            ) : (
              <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground group-hover:text-foreground transition-colors">
                <ImageIcon size={24} />
                <span className="text-[10px] font-medium">Cover art</span>
              </div>
            )}
          </button>

          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isSaving) void handleCreate();
              }}
              placeholder="Playlist name..."
              className="w-full rounded-xl bg-white/[0.06] border border-white/10 px-3.5 py-2.5 text-sm font-medium text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-white/25"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePickCover()}
                className="rounded-lg bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-white/[0.12] transition-colors cursor-pointer"
              >
                {coverPath ? "Change cover" : "Upload cover art"}
              </button>
              {coverPath && (
                <button
                  type="button"
                  onClick={() => setCoverPath(null)}
                  className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  Remove
                </button>
              )}
              <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyCoverToTracks}
                  onChange={(e) => setApplyCoverToTracks(e.target.checked)}
                  className="accent-primary rounded"
                />
                <span>Apply cover to songs</span>
              </label>
            </div>
          </div>
        </div>

        {/* Mode Switcher: Local files vs Existing songs */}
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.05] p-1">
          <button
            type="button"
            onClick={() => setMode("local")}
            className={cn(
              "rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer",
              mode === "local"
                ? "bg-white/[0.14] text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            From local files ({localPaths.length})
          </button>
          <button
            type="button"
            onClick={() => setMode("existing")}
            className={cn(
              "rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer",
              mode === "existing"
                ? "bg-white/[0.14] text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            From existing songs ({selectedTrackList.length})
          </button>
        </div>

        {/* Mode Content */}
        {mode === "local" ? (
          <div className="flex min-h-[210px] max-h-[280px] flex-col gap-3 overflow-y-auto rounded-xl bg-white/[0.03] p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePickLocalFiles()}
                className="flex items-center gap-1.5 rounded-lg bg-white/[0.1] px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.16] transition-colors cursor-pointer"
              >
                <PlusIcon size={14} />
                <span>Add audio files</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePickLocalFolder()}
                className="flex items-center gap-1.5 rounded-lg bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-white/[0.12] hover:text-foreground transition-colors cursor-pointer"
              >
                <FolderOpenIcon size={14} />
                <span>Add folder</span>
              </button>
            </div>

            {localPaths.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 py-8 text-center">
                <MusicNoteIcon size={24} className="text-muted-foreground/50" />
                <p className="text-xs text-muted-foreground">
                  Upload tracks or folders from your device. Your cover art applies cleanly to all uploaded songs.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                {localPaths.map((p) => {
                  const base = p.split(/[\\/]/).pop() || p;
                  return (
                    <div
                      key={p}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs"
                    >
                      <span className="truncate font-medium text-foreground" title={p}>
                        {base}
                      </span>
                      <button
                        type="button"
                        onClick={() => setLocalPaths((prev) => prev.filter((item) => item !== p))}
                        className="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
                        aria-label={`Remove ${base}`}
                      >
                        <CloseIcon size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-[240px] max-h-[300px] flex-col gap-2.5 overflow-hidden rounded-xl bg-white/[0.03] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex flex-1 items-center min-w-[160px]">
                <SearchIcon size={13} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search saved or catalog songs..."
                  className="w-full rounded-lg bg-white/[0.06] pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "liked", label: "Liked" },
                    { id: "downloaded", label: "Downloaded" },
                    { id: "history", label: "History" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setExistingFilter(f.id)}
                    className={cn(
                      "rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                      existingFilter === f.id
                        ? "bg-white/[0.15] text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-1 pr-1">
              {isSearching && savedPool.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">Searching...</p>
              ) : savedPool.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  {searchQuery.trim()
                    ? "No matching songs found."
                    : "No liked, downloaded, or history songs yet. Type above to search songs."}
                </p>
              ) : (
                savedPool.map((track) => {
                  const selected = Boolean(selectedTracks[track.id]);
                  return (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => toggleTrackSelection(track)}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer",
                        selected ? "bg-primary/15" : "hover:bg-white/[0.06]",
                      )}
                    >
                      <TrackArtwork
                        artworkUrl={track.artworkUrl}
                        size={36}
                        className="size-9 shrink-0 rounded-md object-cover"
                        iconSize={16}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-semibold text-foreground">
                          {track.title}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {track.artist}
                        </span>
                      </div>
                      <span
                        className={cn(
                          "grid size-5 shrink-0 place-items-center rounded-full border transition-colors",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-white/20 text-transparent",
                        )}
                      >
                        <CheckIcon size={12} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {error && <p className="text-xs font-medium text-destructive">{error}</p>}

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs text-muted-foreground">
            Saved locally on this device
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSaving || !name.trim()}
              onClick={() => void handleCreate()}
              className="rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {isSaving ? "Creating..." : "Create playlist"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
