import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { SpinnerSteps } from "@/components/motion/loader";
import { ArrowDownIcon, ArrowUpIcon, BookmarkIcon, CheckIcon, CloseIcon, CloudIcon, FolderAddIcon, GlobeIcon, LockIcon, PencilIcon, SearchIcon, ShareIcon } from "@/ui/icons";
import type { Playlist, Track } from "../../datasource/types";
import type { LibraryController } from "../../player/LibraryController";
import type { PlayerControllerActions } from "../../player/playerStore";
import { markPlaylistPlayed } from "../../player/recentPlaylists";
import { shuffleTracks } from "../../player/shuffleTracks";
import { useTrackContextMenu } from "../components/TrackContextMenu";
import { addLocalPlaylistPath, getLocalPlaylistPublishBlockReason, isLocalFilesOnlyPlaylist, isLocalPlaylist, isShareableTrack, notifyLocalPlaylistsChanged, setLocalPlaylistPrivacy } from "../../player/localPlaylists";
import { generatePlaylistShareLink, saveSharedPlaylistToLibrary } from "../../player/playlistShare";
import { useAuthProfile } from "../../lib/authProfile";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Tooltip } from "@/components/motion/tooltip";
import { logInternalError, logInternalWarn } from "../../internal/logging";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";
import { MAX_PINNED_PLAYLISTS, togglePinPlaylist, usePinnedPlaylistIds } from "../settings/pinnedPlaylists";
import { SelectionBar } from "../components/SelectionBar";
import { useTrackSelection } from "../hooks/useTrackSelection";
import { queueDownloads, useOfflineState } from "../../player/offlineStore";
import { usePlaylistContextMenu } from "../components/PlaylistContextMenu";
import { formatCollectionMeta, MediaHeader } from "../components/MediaHeader";
import { isLikedSongsId } from "../likedSongsArtwork";
import { CollectionIconTile } from "../components/CollectionIconTile";
import { TrackListSkeleton } from "../components/Skeleton";
import { TrackRow } from "../components/TrackRow";
import { PlaylistArtwork } from "../components/PlaylistArtwork";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { useKeyboardShortcuts } from "../settings/keyboardShortcuts";
import { shouldStartPageSearch } from "./pageSearchKeyboard";
import { collectTrackPages } from "./collectTrackPages";
import { PlaylistArtworkModal } from "../components/PlaylistArtworkModal";
import {
  getCustomPlaylistArtwork,
  getCustomPlaylistTracksArtwork,
  PLAYLIST_ARTWORK_CHANGED_EVENT,
  type PlaylistArtworkChangeDetail,
} from "../../player/playlistArtwork";

/*
 * Collapsed search affordance that widens on hover/focus or while it holds a query —
 * the behaviour the original .playlistSearch width transition provided.
 */
const SEARCH_FIELD =
  "group/search flex min-h-8 items-center gap-1.5 overflow-hidden rounded-full bg-white/[0.04] px-2.5 " +
  "text-muted-foreground transition-[width,background-color] duration-200 cursor-text " +
  "hover:bg-white/[0.08] focus-within:bg-white/[0.08] focus-within:text-foreground " +
  "[&_input]:min-w-0 [&_input]:flex-1 [&_input]:bg-transparent [&_input]:text-sm " +
  "[&_input]:text-foreground [&_input]:outline-none [&_input]:placeholder:text-muted-foreground";
const SEARCH_FIELD_COLLAPSED = "w-9 hover:w-56 focus-within:w-56";

/*
 * Ceiling on a whole-playlist sweep. At YouTube page sizes this is far more than any real
 * playlist, and it exists only so a source that keeps reporting "more" cannot loop forever.
 */
const MAX_COLLECT_PAGES = 200;

interface PlaylistViewProps {
  playlist?: Playlist;
  playerController: PlayerControllerActions;
  libraryController: LibraryController;
  onOpenPlaylist?: (playlist: Playlist) => void;
  onOpenProfile?: () => void;
}

type PlaylistSort = "dateAdded" | "name" | "album";
type SortDirection = "asc" | "desc";

const playlistSorts: Array<{ value: PlaylistSort; label: string }> = [
  { value: "name", label: "Name" },
  { value: "album", label: "Album" },
  { value: "dateAdded", label: "Date Added" },
];

function compareText(left: string | undefined, right: string | undefined): number {
  return (left || "\uffff").localeCompare(right || "\uffff", undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function getDirectionLabel(sort: PlaylistSort, direction: SortDirection): string {
  if (sort === "dateAdded") return direction === "desc" ? "Newest" : "Oldest";
  return direction === "asc" ? "Asc" : "Desc";
}

function SortDirectionIcon({ direction }: { direction: SortDirection }) {
  return direction === "asc"
    ? <ArrowUpIcon size={13} strokeWidth={2.2} aria-hidden="true" />
    : <ArrowDownIcon size={13} strokeWidth={2.2} aria-hidden="true" />;
}

function getTrackRenderKey(track: Track, index: number): string {
  return track.playlistItemId ?? `${track.id}:${index}`;
}

function isVideoThumbnailUrl(url?: string): boolean {
  if (!url) return false;
  return /i\d?\.ytimg\.com\/vi(?:_webp)?\//i.test(url) || /img\.youtube\.com\/vi\//i.test(url);
}

function getUniqueNewTracks(current: Track[], next: Track[]): Track[] {
  const existingIds = new Set(current.map((track) => track.id));
  return next.filter((track) => {
    if (existingIds.has(track.id)) return false;
    existingIds.add(track.id);
    return true;
  });
}

function PlaylistLoadingSpinner({ label }: { label: string }) {
  return (
    <div className="grid place-items-center px-2 py-16 text-muted-foreground" role="status" aria-live="polite" aria-label={label}>
      <SpinnerSteps size={18} color="currentColor" />
    </div>
  );
}

/**
 * A playlist's description, editable in place when the playlist is the user's own.
 *
 * Collapsed to three lines by default. Descriptions are frequently a wall of text pasted from
 * somewhere else, and letting one push the track list off the screen would be a worse default
 * than hiding the tail behind a click.
 */
function PlaylistDescription({
  playlist,
  libraryController,
}: {
  playlist: Playlist;
  libraryController: LibraryController;
}) {
  const canEdit = Boolean(playlist.isEditable) && !isLocalPlaylist(playlist);
  /*
   * Fetched rather than read off the prop. The library shelves that produce Playlist objects
   * carry a title, an owner and a cover but never the description — only the playlist's own
   * page has it, so asking for it is the only way to show one that already exists.
   */
  const [description, setDescription] = useState(playlist.description?.trim() ?? "");
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(description);
  const [isSaving, setIsSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // A different playlist means a different description; keeping the old draft would offer to
  // save one playlist's text onto another.
  useEffect(() => {
    let active = true;
    setIsEditing(false);
    setExpanded(false);
    const initial = playlist.description?.trim() ?? "";
    setDescription(initial);
    setDraft(initial);

    void libraryController.getPlaylistDescription(playlist).then((fetched) => {
      if (!active || fetched === null) return;
      setDescription(fetched);
      setDraft(fetched);
    }).catch(() => {
      // A missing description is indistinguishable from an empty one to the reader.
    });

    return () => {
      active = false;
    };
  }, [libraryController, playlist]);

  if (!description && !canEdit) return null;

  if (isEditing) {
    return (
      <div className="flex flex-col gap-2">
        <textarea
          className="min-h-20 w-full resize-y rounded-xl bg-white/[0.04] px-3 py-2 text-sm text-foreground outline-none ring-1 ring-white/10 placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          value={draft}
          autoFocus
          maxLength={5000}
          placeholder="Describe this playlist"
          onChange={(event) => setDraft(event.target.value)}
          aria-label="Playlist description"
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={isSaving}
            onClick={() => {
              setIsSaving(true);
              void libraryController.setPlaylistDescription(playlist, draft)
                .then(() => {
                  setDescription(draft.trim());
                  setIsEditing(false);
                })
                .catch((error: unknown) => {
                  logInternalError("PlaylistView.setPlaylistDescription failed", error);
                })
                .finally(() => setIsSaving(false));
            }}
          >
            {isSaving ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            className="rounded-full px-4 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={isSaving}
            onClick={() => {
              setDraft(description);
              setIsEditing(false);
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2">
      {description ? (
        <p
          className={cn(
            "min-w-0 flex-1 whitespace-pre-wrap text-sm text-muted-foreground",
            !expanded && "line-clamp-3",
          )}
          onClick={() => setExpanded((previous) => !previous)}
        >
          {description}
        </p>
      ) : (
        <p className="min-w-0 flex-1 text-sm italic text-muted-foreground">No description yet.</p>
      )}
      {canEdit && (
        <button
          type="button"
          className="shrink-0 rounded-full px-3 py-1 text-sm font-medium text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setIsEditing(true)}
        >
          {description ? "Edit" : "Add description"}
        </button>
      )}
    </div>
  );
}

function getInitialPlaylistPrivacy(playlist?: Playlist): "private" | "public" {
  if (!playlist?.id) return "private";
  if (playlist.id.startsWith("community-playlist:")) return "public";
  if (playlist.privacy === "public" || playlist.privacy === "private") {
    return playlist.privacy;
  }
  const stored = typeof localStorage !== "undefined"
    ? localStorage.getItem(`opentune:playlist-privacy:${playlist.id}`)
    : null;
  if (stored === "public" || stored === "private") return stored;
  return "private";
}

export function PlaylistView({ playlist, playerController, libraryController, onOpenPlaylist, onOpenProfile }: PlaylistViewProps) {
  const { openPlaylistPicker, openTrackMenu } = useTrackContextMenu();
  const { openPlaylistMenu } = usePlaylistContextMenu();
  const keyboardShortcuts = useKeyboardShortcuts();

  const [isShareCopied, setIsShareCopied] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [sharingStatus, setSharingStatus] = useState<string | null>(null);
  const [privacyFeedback, setPrivacyFeedback] = useState<string | null>(null);
  const [isSavingToLibrary, setIsSavingToLibrary] = useState(false);
  const isCommunityPlaylistView = Boolean(playlist?.id?.startsWith("community-playlist:"));
  const isSharedPlaylistView = Boolean(playlist?.id?.startsWith("shared-playlist:")) || isCommunityPlaylistView;
  const pinnedIds = usePinnedPlaylistIds();
  const isPinnedToProfile = Boolean(
    playlist && pinnedIds.some((id) => id.replace(/^VL/, "") === playlist.id.replace(/^VL/, "")),
  );
  const [pinFeedback, setPinFeedback] = useState<string | null>(null);

  const [privacy, setPrivacy] = useState<"private" | "public">(() => getInitialPlaylistPrivacy(playlist));
  const { profile: cloudProfile } = useAuthProfile();
  const isPlaceholderOwner = (value: string) =>
    !value || /^(custom playlist|local files|playlist|opentune user|you)$/i.test(value.trim());
  // Who the playlist belongs to, for the header line: the real owner when known,
  // otherwise the signed-in user's name (it is their own playlist).
  const ownerLabel = useMemo(() => {
    const raw = (playlist?.ownerUsername || playlist?.owner || "").trim();
    if (!isPlaceholderOwner(raw)) return raw;
    return cloudProfile?.username?.trim() || "You";
  }, [playlist?.owner, playlist?.ownerUsername, cloudProfile?.username]);
  // The avatar and the pressable profile only make sense when the owner is the signed-in
  // user - a shared playlist's owner has no profile page in this app.
  const isOwnerSelf = useMemo(() => {
    const raw = (playlist?.owner ?? "").trim();
    if (isPlaceholderOwner(raw)) return true;
    if (playlist?.ownerUsername && cloudProfile?.username && playlist.ownerUsername === cloudProfile.username) {
      return true;
    }
    return Boolean(cloudProfile?.username && raw === cloudProfile.username);
  }, [playlist?.owner, playlist?.ownerUsername, cloudProfile?.username]);
  const ownerAvatarUrl = isOwnerSelf ? cloudProfile?.avatarUrl : playlist?.ownerAvatarUrl;
  const [customArtworkOverride, setCustomArtworkOverride] = useState<string | null>(() =>
    playlist?.id ? getCustomPlaylistArtwork(playlist.id) : null
  );
  const [customTracksArtworkOverride, setCustomTracksArtworkOverride] = useState<string | null>(() =>
    playlist?.id ? getCustomPlaylistTracksArtwork(playlist.id) : null
  );
  const [isArtworkModalOpen, setIsArtworkModalOpen] = useState(false);
  const [pendingArtworkPath, setPendingArtworkPath] = useState<string | null>(null);

  useEffect(() => {
    setPrivacy(getInitialPlaylistPrivacy(playlist));
    setCustomArtworkOverride(playlist?.id ? getCustomPlaylistArtwork(playlist.id) : null);
    setCustomTracksArtworkOverride(playlist?.id ? getCustomPlaylistTracksArtwork(playlist.id) : null);
    if (playlist?.id && !playlist.id.startsWith("community-playlist:")) {
      void getAppSetting<string>(`opentune:playlist-privacy:${playlist.id}`).then((stored) => {
        if (stored === "public" || stored === "private") {
          setPrivacy(stored);
        }
      });
    }
  }, [playlist?.id, playlist?.privacy]);

  useEffect(() => {
    if (!playlist?.id) return;
    const handleArtworkChanged = (event: Event) => {
      const customEvent = event as CustomEvent<PlaylistArtworkChangeDetail>;
      if (customEvent.detail?.playlistId === playlist.id) {
        setCustomArtworkOverride(customEvent.detail.artworkUrl);
        setCustomTracksArtworkOverride(
          customEvent.detail.applyToTracks ? customEvent.detail.artworkUrl : null
        );
      }
    };
    window.addEventListener(PLAYLIST_ARTWORK_CHANGED_EVENT, handleArtworkChanged);
    return () => window.removeEventListener(PLAYLIST_ARTWORK_CHANGED_EVENT, handleArtworkChanged);
  }, [playlist?.id]);

  const handleTogglePrivacy = () => {
    if (!playlist) return;
    const next = privacy === "private" ? "public" : "private";
    if (next === "public" && isLocalPlaylist(playlist)) {
      const blockReason = getLocalPlaylistPublishBlockReason(playlist.id, tracks);
      if (blockReason) {
        setPrivacyFeedback(blockReason);
        window.setTimeout(() => setPrivacyFeedback(null), 3500);
        return;
      }
    }
    setPrivacy(next);
    const key = `opentune:playlist-privacy:${playlist.id}`;
    localStorage.setItem(key, next);
    void setAppSetting(key, next);
    if (playlist.id.startsWith("local-playlist:")) {
      const applied = setLocalPlaylistPrivacy(playlist.id, next);
      if (!applied) {
        setPrivacy(privacy);
        return;
      }
      notifyLocalPlaylistsChanged();
    }
  };

  const handleChooseCustomArtwork = async () => {
    if (!playlist) return;
    try {
      const selected = await openDialog({
        multiple: false,
        title: "Choose playlist cover image",
        filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "gif", "bmp", "webp"] }],
      });
      if (typeof selected !== "string") return;
      setPendingArtworkPath(selected);
      setIsArtworkModalOpen(true);
    } catch (error) {
      logInternalWarn("PlaylistView.handleChooseCustomArtwork failed", { error });
    }
  };

  const handleSharePlaylist = async () => {
    if (!playlist || isSharing) return;
    if (isLocalFilesOnlyPlaylist(playlist, tracks)) {
      setSharingStatus("Local file playlists cannot be shared");
      window.setTimeout(() => setSharingStatus(null), 3000);
      return;
    }

    const shareableTracks = isLocalPlaylist(playlist)
      ? tracks.filter(isShareableTrack)
      : tracks;
    if (isLocalPlaylist(playlist) && shareableTracks.length === 0) {
      setSharingStatus("Local file playlists cannot be shared");
      window.setTimeout(() => setSharingStatus(null), 3000);
      return;
    }

    setIsSharing(true);
    setSharingStatus(null);
    try {
      const shareUrl = generatePlaylistShareLink({ ...playlist, privacy }, shareableTracks, cloudProfile?.username);
      await navigator.clipboard.writeText(shareUrl);
      setIsShareCopied(true);
      setSharingStatus("Link copied!");
      window.setTimeout(() => {
        setIsShareCopied(false);
        setSharingStatus(null);
      }, 3000);
    } catch (err) {
      logInternalError("PlaylistView.handleSharePlaylist failed", err);
      setSharingStatus("Failed to share");
      window.setTimeout(() => setSharingStatus(null), 3000);
    } finally {
      setIsSharing(false);
    }
  };

  const handleSaveSharedToLibrary = async () => {
    if (!playlist || isSavingToLibrary) return;
    setIsSavingToLibrary(true);
    try {
      const saved = await saveSharedPlaylistToLibrary(playlist, tracks);
      onOpenPlaylist?.(saved);
    } catch (err) {
      logInternalError("PlaylistView.handleSaveSharedToLibrary failed", err);
    } finally {
      setIsSavingToLibrary(false);
    }
  };
  /*
   * Only the identity of the current track and the transport status are needed here, and
   * both change at most once per track. Playback *position* deliberately never enters this
   * component — it lives in SeekBar's local state, so a long playlist is not re-rendered on
   * every tick.
   */
  const {
    currentTrackId,
    isPlaying,
    isLoading: isPlayerLoading,
    playbackOrderMode,
  } = useNowPlaying();
  const [tracks, setTracks] = useState<Track[]>([]);
  /** Bumped when a folder is added, so the scan re-runs in place. */
  const [localFolderToken, setLocalFolderToken] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreTracks, setHasMoreTracks] = useState(false);
  const [isCollectingAll, setIsCollectingAll] = useState(false);
  const [nextPageKey, setNextPageKey] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [sort, setSort] = useState<PlaylistSort>("dateAdded");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [playlistSearchQuery, setPlaylistSearchQuery] = useState("");
  const [showCloudSyncModal, setShowCloudSyncModal] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [cloudSynced, setCloudSynced] = useState(false);
  const [dropTargetIndex, setDropTargetIndex] = useState<{ localPath: string; insertAfter: boolean } | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const playlistSearchInputRef = useRef<HTMLInputElement | null>(null);
  const playlistIdRef = useRef<string | undefined>(undefined);
  const isLoadingMoreRef = useRef(false);
  const isCollectingAllRef = useRef(false);
  const tracksRef = useRef<Track[]>([]);
  const pointerDragRef = useRef<{
    pointerId: number;
    localPath: string;
    startY: number;
    isDragging: boolean;
  } | null>(null);
  const dropTargetRef = useRef<{ localPath: string; insertAfter: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  playlistIdRef.current = playlist?.id;
  isLoadingMoreRef.current = isLoadingMore;
  tracksRef.current = tracks;

  /*
   * Derived from the offline store so the header button can say what pressing it would do.
   * Recomputed from entries rather than tracked separately: a count kept in parallel with the
   * store is a count that drifts the moment a download finishes elsewhere.
   */
  const offlineState = useOfflineState();
  const downloadCounts = useMemo(
    () => ({
      downloaded: tracks.filter((track) => Boolean(offlineState.entries[track.id])).length,
      total: tracks.length,
      isPartial: hasMoreTracks,
    }),
    [tracks, offlineState.entries, hasMoreTracks],
  );

  const isLikedSongs = Boolean(playlist && isLikedSongsId(playlist.id, playlist.kind));
  const isLocalPlaylistView = playlist ? isLocalPlaylist(playlist) : false;
  const canSharePlaylist = Boolean(playlist && !isLikedSongs && !isLocalFilesOnlyPlaylist(playlist, tracks));
  const publishBlockReason = useMemo(() => {
    if (!playlist || !isLocalPlaylist(playlist)) return null;
    return getLocalPlaylistPublishBlockReason(playlist.id, tracks);
  }, [playlist, tracks]);
  const canChangeArtwork = Boolean(
    !isLikedSongs && (isLocalPlaylistView || playlist?.isEditable !== false),
  );
  /*
   * Reordering now reaches YouTube too, not just local playlists. Liked Songs is excluded
   * because it has no user-defined order to persist.
   */
  const canReorderTracks = Boolean(
    playlist
      && (isLocalPlaylistView
        || (playlist.isEditable !== false && !isLikedSongs)),
  );

  useEffect(() => {
    if (!isLikedSongs) return;
    const handleTrackUnliked = (event: Event) => {
      const customEvent = event as CustomEvent<{ trackId: string }>;
      const unlikedId = customEvent.detail?.trackId;
      if (!unlikedId) return;
      setTracks((current) => current.filter((track) => track.id !== unlikedId));
    };
    window.addEventListener("opentune:track-unliked", handleTrackUnliked);
    return () => window.removeEventListener("opentune:track-unliked", handleTrackUnliked);
  }, [isLikedSongs]);

  useEffect(() => {
    if (!playlist) return;
    let active = true;
    setSort("dateAdded");
    setSortDirection("desc");
    setPlaylistSearchQuery("");
    setTracks([]);
    setIsLoading(true);
    setIsLoadingMore(false);
    setHasMoreTracks(false);
    setNextPageKey(undefined);
    setError(null);
    setLoadMoreError(null);
    let showedPage = false;
    const showPage = (page: { tracks: Track[]; hasMore: boolean; nextPageKey?: string }) => {
      if (!active) return;
      showedPage = true;
      setTracks(page.tracks);
      setHasMoreTracks(page.hasMore);
      setNextPageKey(page.nextPageKey);
      setIsLoading(false);
    };
    void libraryController.getPlaylistTrackPage(playlist, undefined, (page) => {
      if (page.tracks.length > 0) showPage(page);
    })
      .then((page) => {
        showPage(page);
      })
      .catch(() => {
        if (active && !showedPage) setError("Unable to load this playlist.");
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [playlist, libraryController, localFolderToken]);

  /*
   * Assigning folders lives on the page as well as in Settings.
   *
   * A local playlist *is* its list of folders, so an empty one has nothing to offer but a
   * message — and the only way to fix it was a settings screen two levels away with no hint
   * that it was where to go.
   */
  const [isChoosingFolder, setIsChoosingFolder] = useState(false);
  const handleAddLocalFolder = useCallback(async () => {
    if (!playlist) return;
    setIsChoosingFolder(true);
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Choose music folder",
      });
      if (typeof selected !== "string") return;
      addLocalPlaylistPath(playlist.id, selected);
      // The load effect keys off this, so the new folder is scanned without a navigation.
      setLocalFolderToken((token) => token + 1);
    } catch (error) {
      logInternalError("PlaylistView local folder pick failed", error);
    } finally {
      setIsChoosingFolder(false);
    }
  }, [playlist]);

  const loadMoreTracks = useCallback(async () => {
    if (!playlist || !hasMoreTracks || !nextPageKey || isLoading) return;
    if (isLoadingMoreRef.current || isCollectingAllRef.current) return;
    const loadingPlaylistId = playlist.id;
    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);
    setLoadMoreError(null);

    try {
      const page = await libraryController.getPlaylistTrackPage(playlist, nextPageKey);
      if (playlistIdRef.current !== loadingPlaylistId) return;
      const uniqueNewTracks = getUniqueNewTracks(tracksRef.current, page.tracks);
      if (uniqueNewTracks.length > 0) {
        setTracks((current) => [...current, ...uniqueNewTracks]);
      }
      setHasMoreTracks(page.hasMore);
      setNextPageKey(page.nextPageKey);
    } catch {
      if (playlistIdRef.current === loadingPlaylistId) {
        setLoadMoreError("Could not load more songs.");
      }
    } finally {
      if (playlistIdRef.current === loadingPlaylistId) {
        isLoadingMoreRef.current = false;
        setIsLoadingMore(false);
      }
    }
  }, [hasMoreTracks, isLoading, libraryController, nextPageKey, playlist]);

  /**
   * Pulls every remaining page, and returns the complete list.
   *
   * Whole-collection actions — download all, queue all, add all to a playlist — are the only
   * things that need more than what is on screen, so the rest is fetched when one is invoked
   * rather than on mount. Eagerly paging a 5,000-track playlist would spend dozens of round
   * trips before the first row appeared, to serve a button most visits never press.
   *
   * Returns the tracks rather than relying on the state it also sets, because callers act on
   * the result immediately and a `setTracks` in the same tick is not visible to them yet.
   */
  const collectAllTracks = useCallback(async (): Promise<Track[]> => {
    if (!playlist || !hasMoreTracks || !nextPageKey) return tracksRef.current;

    const loadingPlaylistId = playlist.id;
    // Held for the whole sweep so the scroll sentinel does not fetch the same pages alongside it.
    isCollectingAllRef.current = true;
    setIsCollectingAll(true);
    setLoadMoreError(null);

    try {
      return await collectTrackPages({
        initial: tracksRef.current,
        hasMore: hasMoreTracks,
        nextPageKey,
        maxPages: MAX_COLLECT_PAGES,
        fetchPage: (pageKey) => libraryController.getPlaylistTrackPage(playlist, pageKey),
        isStale: () => playlistIdRef.current !== loadingPlaylistId,
        // Written through on every page so the list fills in as it loads, and the work already
        // done survives if the sweep is abandoned partway.
        onPage: (collected, more, pageKey) => {
          tracksRef.current = collected;
          setTracks(collected);
          setHasMoreTracks(more);
          setNextPageKey(pageKey);
        },
      });
    } catch {
      if (playlistIdRef.current === loadingPlaylistId) {
        setLoadMoreError("Could not load the rest of this playlist.");
      }
      return tracksRef.current;
    } finally {
      if (playlistIdRef.current === loadingPlaylistId) {
        isCollectingAllRef.current = false;
        setIsCollectingAll(false);
      }
    }
  }, [hasMoreTracks, libraryController, nextPageKey, playlist]);

  useEffect(() => {
    if (!hasMoreTracks) return;
    const sentinel = loadMoreRef.current;
    if (!sentinel) return;
    const scrollRoot = sentinel.closest("[data-page-scroll-root]");

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        void loadMoreTracks();
      }
    }, {
      root: scrollRoot instanceof Element ? scrollRoot : null,
      rootMargin: "700px 0px",
    });

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreTracks, loadMoreTracks, tracks.length]);

  useEffect(() => {
    if (!playlist || isLoading || error || tracks.length === 0) return;

    const handlePageSearchKeyDown = (event: KeyboardEvent) => {
      if (!shouldStartPageSearch(event, keyboardShortcuts)) return;
      event.preventDefault();
      setPlaylistSearchQuery((current) => `${current}${event.key}`);
      window.requestAnimationFrame(() => playlistSearchInputRef.current?.focus());
    };

    window.addEventListener("keydown", handlePageSearchKeyDown);
    return () => window.removeEventListener("keydown", handlePageSearchKeyDown);
  }, [error, isLoading, keyboardShortcuts, playlist, tracks.length]);

  const enrichedTracks = useMemo(() => {
    let sourceTracks = tracks;
    if (customTracksArtworkOverride) {
      sourceTracks = sourceTracks.map((t) => ({ ...t, artworkUrl: customTracksArtworkOverride }));
    }

    const albumArtworkMap = new Map<string, string>();
    for (const t of sourceTracks) {
      if (t.artworkUrl && !isVideoThumbnailUrl(t.artworkUrl)) {
        if (t.albumId) albumArtworkMap.set(t.albumId, t.artworkUrl);
        if (t.album) albumArtworkMap.set(t.album.toLowerCase().trim(), t.artworkUrl);
      }
    }

    if (albumArtworkMap.size === 0) return sourceTracks;

    return sourceTracks.map((t) => {
      if (isVideoThumbnailUrl(t.artworkUrl) || !t.artworkUrl) {
        const square = (t.albumId && albumArtworkMap.get(t.albumId))
          || (t.album && albumArtworkMap.get(t.album.toLowerCase().trim()));
        if (square) {
          return { ...t, artworkUrl: square };
        }
      }
      return t;
    });
  }, [tracks, customTracksArtworkOverride]);

  const dynamicPlaylistArtworks = useMemo(() => {
    const seen = new Set<string>();
    const arts: string[] = [];
    for (const t of enrichedTracks) {
      if (t.artworkUrl && !isVideoThumbnailUrl(t.artworkUrl) && !seen.has(t.artworkUrl)) {
        seen.add(t.artworkUrl);
        arts.push(t.artworkUrl);
        if (arts.length === 4) break;
      }
    }
    if (arts.length < 4) {
      for (const t of enrichedTracks) {
        if (t.artworkUrl && !seen.has(t.artworkUrl)) {
          seen.add(t.artworkUrl);
          arts.push(t.artworkUrl);
          if (arts.length === 4) break;
        }
      }
    }
    return arts;
  }, [enrichedTracks]);

  const hasCustomArtwork = useMemo(() => {
    return Boolean(
      playlist?.artworkUrl
      && !playlist.artworkUrl.endsWith("playlistplaceholder.svg")
      && !playlist.artworkUrl.includes("playlistplaceholder")
      && !playlist.artworkUrl.startsWith("data:image/svg+xml")
      && !playlist.artworkUrl.startsWith("dynamic:")
    );
  }, [playlist?.artworkUrl]);

  const effectiveArtwork = customArtworkOverride
    ?? (hasCustomArtwork ? playlist?.artworkUrl : undefined);

  const sortedTracks = useMemo(() => {
    if (sort === "dateAdded") {
      return sortDirection === "desc" ? enrichedTracks : [...enrichedTracks].reverse();
    }
    const sorted = [...enrichedTracks].sort((left, right) => {
      if (sort === "name") {
        return compareText(left.title, right.title)
          || compareText(left.artist, right.artist)
          || compareText(left.album, right.album);
      }
      return compareText(left.album, right.album)
        || compareText(left.title, right.title)
        || compareText(left.artist, right.artist);
    });
    return sortDirection === "asc" ? sorted : sorted.reverse();
  }, [sort, sortDirection, enrichedTracks]);

  const sortedTracksRef = useRef(sortedTracks);
  sortedTracksRef.current = sortedTracks;

  const visibleTracks = useMemo(() => {
    const query = playlistSearchQuery.trim().toLocaleLowerCase();
    if (!query) return sortedTracks;
    return sortedTracks.filter((track) => [
      track.title,
      track.artist,
      track.album,
      ...(track.artists?.map((artist) => artist.name) ?? []),
    ].some((value) => value?.toLocaleLowerCase().includes(query)));
  }, [playlistSearchQuery, sortedTracks]);

  /*
   * Drag to reorder.
   *
   * Rows are keyed by playlistItemId where there is one, because YouTube addresses a playlist
   * entry by the row it sits in — the same song can appear twice, and keying on the video id
   * would move whichever copy came first.
   */
  useEffect(() => {
    if (!canReorderTracks) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = pointerDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;

      if (!drag.isDragging) {
        const distance = Math.abs(event.clientY - drag.startY);
        if (distance < 6) return;
        drag.isDragging = true;
      }

      event.preventDefault();
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-playlist-track-path]");
      if (!target) {
        setDropTargetIndex(null);
        dropTargetRef.current = null;
        return;
      }

      const bounds = target.getBoundingClientRect();
      const nextTarget = {
        localPath: target.dataset.playlistTrackPath ?? "",
        insertAfter: event.clientY >= bounds.top + bounds.height / 2,
      };
      dropTargetRef.current = nextTarget;
      setDropTargetIndex(nextTarget);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const drag = pointerDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;

      if (drag.isDragging && dropTargetRef.current && playlist) {
        const fromPath = drag.localPath;
        const toPath = dropTargetRef.current.localPath;
        if (!fromPath || !toPath) {
          pointerDragRef.current = null;
          setDropTargetIndex(null);
          return;
        }

        const sorted = sortedTracksRef.current;
        const rowKey = (t: Track) => t.localPath ?? t.playlistItemId ?? t.id;
        const fromIndex = sorted.findIndex((item) => rowKey(item) === fromPath);
        const toIndex = sorted.findIndex((item) => rowKey(item) === toPath);
        if (fromIndex < 0 || toIndex < 0) return;

        const clampedToIndex = dropTargetRef.current.insertAfter
          ? Math.min(toIndex + 1, sorted.length)
          : toIndex;
        const insertIndex = fromIndex < clampedToIndex
          ? clampedToIndex - 1
          : clampedToIndex;

        if (fromIndex !== insertIndex) {
          const movedTrack = sorted[fromIndex];
          const reordered = [...sorted];
          reordered.splice(fromIndex, 1);
          reordered.splice(insertIndex, 0, movedTrack);
          // YouTube positions a row *after* another one, so it needs the new neighbour above.
          const predecessorTrack = insertIndex > 0 ? reordered[insertIndex - 1] : null;
          const previousTracks = sorted;

          setTracks(reordered);
          void libraryController
            .reorderPlaylistTracks(playlist, movedTrack, predecessorTrack, {
              from: fromIndex,
              to: clampedToIndex,
            })
            .catch((error: unknown) => {
              // Snapping back is the honest outcome: the row is not where it looks.
              logInternalError("PlaylistView.reorder failed", error, {
                playlistId: playlist.id,
                trackId: movedTrack.id,
              });
              setTracks(previousTracks);
            });
        }
      }

      if (drag.isDragging) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
      dropTargetRef.current = null;
      pointerDragRef.current = null;
      setDropTargetIndex(null);
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [canReorderTracks, libraryController, playlist]);

  const playPlaylistTrack = async (track: Track) => {
    const started = await playerController.playTrackById(track.id, visibleTracks);
    if (started && playlist) markPlaylistPlayed(playlist.id);
  };

  /*
   * O(1) membership test instead of scanning the track array on every render — these lists
   * run to several hundred rows.
   */
  const trackIds = useMemo(() => new Set(tracks.map((track) => track.id)), [tracks]);
  const isCurrentCollection = currentTrackId !== null && trackIds.has(currentTrackId);

  /*
   * Resumes rather than restarts when this collection is already loaded: pressing Play on
   * the playlist you just paused should pick up where it left off, not jump to track one.
   */
  const togglePlayCollection = async () => {
    if (isCurrentCollection) {
      playerController.togglePlayPause();
      return;
    }
    await playInOrder();
  };

  const playInOrder = async () => {
    const firstTrack = enrichedTracks[0];
    if (!firstTrack) return;

    const started = await playerController.playTrackById(firstTrack.id, enrichedTracks);
    if (started && playlist) markPlaylistPlayed(playlist.id);
  };

  const playInLoop = async () => {
    const firstTrack = enrichedTracks[0];
    if (!firstTrack) return;

    // Set before starting, so a very short first track cannot end before the mode applies.
    playerController.setPlaybackOrderMode("repeat-all");
    const started = await playerController.playTrackById(firstTrack.id, enrichedTracks);
    if (started && playlist) markPlaylistPlayed(playlist.id);
  };

  /*
   * The queue is handed the playlist in its real order and shuffle is switched on afterwards,
   * rather than being given a pre-shuffled array. Two reasons: the player bar's shuffle toggle
   * then reflects reality instead of reading "off" over a shuffled queue, and turning shuffle
   * back off restores the playlist's actual order — with a pre-shuffled array the queue's
   * "original" order *is* the shuffle, so there is nothing to restore.
   */
  const playShuffled = async () => {
    const firstTrack = shuffleTracks(enrichedTracks)[0];
    if (!firstTrack) return;

    const started = await playerController.playTrackById(firstTrack.id, enrichedTracks, false, true);
    if (!started) return;
    playerController.setShuffleEnabled(true);
    if (playlist) markPlaylistPlayed(playlist.id);
  };

  const selection = useTrackSelection(visibleTracks);

  const removeTrackFromList = (removedTrack: Track) => {
    if (!playlist) return;
    setTracks((current) => current.filter((item) =>
      playlist.kind === "liked-songs" || playlist.id === "LM"
        ? item.id !== removedTrack.id
        : removedTrack.localPath
          ? item.localPath !== removedTrack.localPath
          : item.playlistItemId !== removedTrack.playlistItemId
    ));
  };

  const selectSort = (nextSort: PlaylistSort) => {
    if (nextSort === sort) {
      setSortDirection((current) => current === "asc" ? "desc" : "asc");
      return;
    }
    setSort(nextSort);
    setSortDirection(nextSort === "dateAdded" ? "desc" : "asc");
  };

  const handlePlaylistSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Backspace" || playlistSearchQuery) return;
    event.preventDefault();
    event.currentTarget.blur();
  };

  const handlePointerDown = (event: React.PointerEvent, track: Track) => {
    if (!canReorderTracks || event.button !== 0) return;
    pointerDragRef.current = {
      pointerId: event.pointerId,
      localPath: track.localPath ?? track.playlistItemId ?? track.id,
      startY: event.clientY,
      isDragging: false,
    };
  };

  if (!playlist) return null;

  return (
    <div className="flex flex-col gap-8">
      <div onContextMenu={(event) => openPlaylistMenu(event, playlist)}>
        <MediaHeader
          eyebrow="Playlist"
          title={playlist.title}
          subtitle={
            <div className="flex flex-wrap items-center gap-2">
              {isOwnerSelf && onOpenProfile ? (
                <button
                  type="button"
                  onClick={onOpenProfile}
                  className="inline-flex items-center text-foreground hover:text-primary transition-colors cursor-pointer font-medium hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded text-left"
                  title="Open your profile"
                >
                  {ownerLabel}
                </button>
              ) : (
                <span className="font-medium text-foreground">{ownerLabel}</span>
              )}
              <span className="text-muted-foreground/50">•</span>
              {isCommunityPlaylistView ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary select-none">
                  <GlobeIcon size={12} className="shrink-0" />
                  <span>Public</span>
                </span>
              ) : (
                <Tooltip
                  content={
                    privacy === "private"
                      ? (publishBlockReason || "Private playlist — only people with the link can open it. Click to publish to Tuners Playlists")
                      : "Published to Tuners Playlists. Click to make Private"
                  }
                >
                  <button
                    type="button"
                    onClick={handleTogglePrivacy}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold transition-all border cursor-pointer select-none",
                      privacy === "private"
                        ? "border-white/10 bg-white/5 text-muted-foreground hover:text-foreground hover:bg-white/10"
                        : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20",
                    )}
                  >
                    {privacy === "private" ? <LockIcon size={12} className="shrink-0" /> : <GlobeIcon size={12} className="shrink-0" />}
                    <span>{privacy === "private" ? "Private" : "Public"}</span>
                  </button>
                </Tooltip>
              )}
            </div>
          }
          meta={
            <>
              <span className="inline-flex items-center gap-1.5 align-middle">
                {ownerAvatarUrl ? (
                  <img
                    src={ownerAvatarUrl}
                    alt=""
                    className="size-4 rounded-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : null}
                {isOwnerSelf && onOpenProfile ? (
                  <button
                    type="button"
                    onClick={onOpenProfile}
                    className="font-medium text-foreground hover:text-primary hover:underline transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
                    title="Open your profile"
                  >
                    {ownerLabel}
                  </button>
                ) : (
                  <span className="font-medium text-foreground">{ownerLabel}</span>
                )}
              </span>
              <span className="mx-1.5 text-muted-foreground/50">·</span>
              {formatCollectionMeta(tracks, hasMoreTracks)}
            </>
          }
          artworkUrl={effectiveArtwork ?? (dynamicPlaylistArtworks.length > 0 ? dynamicPlaylistArtworks[0] : undefined)}
          artworkVariant="playlist"
          artworkSlot={isLikedSongs ? (
            <CollectionIconTile
              variant="liked"
              sizeClass="size-44 rounded-2xl shadow-2xl"
              iconSize={64}
            />
          ) : (
            <div className="group relative size-44 shrink-0 overflow-hidden rounded-xl shadow-2xl">
              <PlaylistArtwork
                playlist={effectiveArtwork ? { ...playlist, artworkUrl: effectiveArtwork } : playlist}
                tracks={enrichedTracks}
                size={176}
                iconSize={48}
                preferProxy
                className="size-full transition-transform duration-200 group-hover:scale-105"
              />
              {canChangeArtwork && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleChooseCustomArtwork();
                  }}
                  className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/60 opacity-0 transition-opacity group-hover:opacity-100 text-white text-xs font-semibold cursor-pointer z-10"
                  title={effectiveArtwork ? "Change playlist cover" : "Set custom cover image"}
                >
                  <PencilIcon size={20} />
                  <span>{effectiveArtwork ? "Change cover" : "Set cover image"}</span>
                </button>
              )}
            </div>
          )}
          actions={(
            <div className="flex items-center gap-2">
              {isSharedPlaylistView && (
                <button
                  type="button"
                  disabled={isSavingToLibrary || tracks.length === 0}
                  onClick={() => void handleSaveSharedToLibrary()}
                  className="flex items-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-transform hover:scale-[1.02] active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  {isSavingToLibrary ? (
                    <SpinnerSteps size={16} color="currentColor" />
                  ) : (
                    <BookmarkIcon size={16} aria-hidden="true" />
                  )}
                  <span>Save to Library</span>
                </button>
              )}

              {privacyFeedback && (
                <span className="max-w-56 text-xs font-medium text-muted-foreground" role="status">
                  {privacyFeedback}
                </span>
              )}

              {!isSharedPlaylistView && playlist?.id !== "LM" && playlist?.id !== "VLLM" && playlist?.kind !== "liked-songs" && (
                <Tooltip
                  content={
                    pinFeedback
                      ? pinFeedback
                      : isPinnedToProfile
                        ? "Pinned to profile (click to unpin)"
                        : "Pin to profile"
                  }
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!playlist) return;
                      const res = togglePinPlaylist(playlist.id);
                      if (res.limitReached) {
                        setPinFeedback(`Max ${MAX_PINNED_PLAYLISTS} pinned`);
                      } else {
                        setPinFeedback(res.pinned ? "Pinned to profile!" : "Unpinned");
                      }
                      window.setTimeout(() => setPinFeedback(null), 2500);
                    }}
                    aria-label={isPinnedToProfile ? "Unpin playlist from profile" : "Pin playlist to profile"}
                    className={cn(
                      "flex size-11 items-center justify-center rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isPinnedToProfile
                        ? "bg-primary/15 text-primary ring-1 ring-primary/40 hover:bg-primary/25"
                        : "bg-card text-foreground hover:bg-muted hover:text-primary",
                    )}
                  >
                    <svg
                      width={18}
                      height={18}
                      viewBox="0 0 24 24"
                      fill={isPinnedToProfile ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 17v5" />
                      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                    </svg>
                  </button>
                </Tooltip>
              )}

              {canSharePlaylist && (
                <Tooltip content={sharingStatus || (isShareCopied ? "Link copied!" : "Share playlist")}>
                  <button
                    type="button"
                    disabled={tracks.length === 0 || isSharing}
                    onClick={() => void handleSharePlaylist()}
                    aria-label="Share playlist"
                    className="flex size-11 items-center justify-center rounded-full bg-card text-foreground transition-colors hover:bg-muted hover:text-primary disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    {isSharing ? (
                      <SpinnerSteps size={18} color="currentColor" />
                    ) : isShareCopied ? (
                      <CheckIcon size={18} className="text-primary" aria-hidden="true" />
                    ) : (
                      <ShareIcon size={18} aria-hidden="true" />
                    )}
                  </button>
                </Tooltip>
              )}

              {isLocalPlaylistView && (
                <>
                  <Tooltip content="Add a folder of music to this playlist">
                    <button
                      type="button"
                      onClick={() => void handleAddLocalFolder()}
                      disabled={isChoosingFolder}
                      aria-label="Add a music folder"
                      className="flex size-11 items-center justify-center rounded-full bg-card text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                    >
                      {isChoosingFolder ? (
                        <SpinnerSteps size={18} color="currentColor" />
                      ) : (
                        <FolderAddIcon size={18} aria-hidden="true" />
                      )}
                    </button>
                  </Tooltip>

                  <Tooltip content="Sync playlist to Cloud">
                    <button
                      type="button"
                      onClick={() => setShowCloudSyncModal(true)}
                      aria-label="Sync playlist to cloud"
                      className="flex size-11 items-center justify-center rounded-full bg-card text-foreground transition-colors hover:bg-muted hover:text-primary disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                    >
                      <CloudIcon size={18} aria-hidden="true" />
                    </button>
                  </Tooltip>
                </>
              )}
            </div>
          )}
          actionsDisabled={isLoading || Boolean(error) || tracks.length === 0}
          playback={{
            onToggle: () => void togglePlayCollection(),
            isPlaying: isCurrentCollection && isPlaying,
            isLoading: isCurrentCollection && isPlayerLoading,
          }}
          onShuffle={() => void playShuffled()}
          loop={{
            onPlay: () => void playInLoop(),
            onCycle: () => playerController.setPlaybackOrderMode(
              playbackOrderMode === "repeat-all" ? "repeat-one" : "in-order",
            ),
            mode: isCurrentCollection ? playbackOrderMode : "in-order",
          }}
          /*
           * Whole-collection actions page in the rest of the playlist first. Acting on the
           * loaded `tracks` alone would quietly cover only what had scrolled into view —
           * "download this playlist" on a 500-song list would fetch the visible 100 and look
           * finished.
           */
          onAddToQueue={() => {
            void collectAllTracks().then((all) => playerController.addTracksToQueue(all));
          }}
          onAddToPlaylist={() => {
            void collectAllTracks().then((all) => openPlaylistPicker(all[0], all));
          }}
          download={{
            onStart: () => {
              void collectAllTracks().then(queueDownloads);
            },
            counts: downloadCounts,
            isBusy: isCollectingAll,
          }}
        />
        <PlaylistDescription playlist={playlist} libraryController={libraryController} />
      </div>
      {error && <p className="px-2 py-10 text-center text-sm text-muted-foreground">{error}</p>}
      {!isLoading && !error && !hasMoreTracks && tracks.length === 0 && (
        <p className="px-2 py-10 text-center text-sm text-muted-foreground">
          {/* The empty state is exactly when the folder button needs pointing at. */}
          {isLocalPlaylistView
            ? "No music yet — use the folder button above to add one."
            : "This playlist is empty."}
        </p>
      )}
      {/*
       * Sort and search stand apart from the loading state below them: they don't depend on
       * the tracks being in yet, and hiding them behind the skeleton would make every playlist
       * flash them in only once songs had already arrived.
       */}
      {!error && (isLoading || tracks.length > 0 || hasMoreTracks) && (
        <>
          <div
            className="flex flex-wrap items-center gap-1.5 self-start [&>button]:flex [&>button]:min-h-8 [&>button]:min-w-0 [&>button]:items-center [&>button]:justify-center [&>button]:gap-1.5 [&>button]:rounded-full [&>button]:bg-white/[0.04] [&>button]:px-3 [&>button]:text-sm [&>button]:font-medium [&>button]:text-muted-foreground [&>button]:transition-colors hover:[&>button]:bg-white/[0.08] hover:[&>button]:text-foreground focus-visible:[&>button]:outline-none focus-visible:[&>button]:ring-2 focus-visible:[&>button]:ring-ring"
            role="group"
            aria-label="Playlist song tools"
          >
            {playlistSorts.map((item) => (
              <button
                key={item.value}
                type="button"
                className={sort === item.value ? "bg-primary/15 text-foreground" : ""}
                aria-pressed={sort === item.value}
                aria-label={`Sort by ${item.label} ${
                  sort === item.value ? getDirectionLabel(item.value, sortDirection) : ""
                }`.trim()}
                onClick={() => selectSort(item.value)}
              >
                <span>{item.label}</span>
                {sort === item.value && (
                  <span
                    className={`${"flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"} ${
                      item.value === "dateAdded" ? "flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" : ""
                    }`}
                    aria-hidden="true"
                  >
                    <span className="shrink-0">
                      <SortDirectionIcon direction={sortDirection} />
                    </span>
                    {item.value === "dateAdded" && (
                      <span className="sr-only">
                        {getDirectionLabel(item.value, sortDirection)}
                      </span>
                    )}
                  </span>
                )}
              </button>
            ))}
            <div
              className={cn(SEARCH_FIELD, playlistSearchQuery ? "w-56" : SEARCH_FIELD_COLLAPSED)}
              role="search"
              onClick={() => playlistSearchInputRef.current?.focus()}
            >
              <span className="shrink-0">
                <SearchIcon size={16} aria-hidden="true" />
              </span>
              <input
                ref={playlistSearchInputRef}
                type="text"
                value={playlistSearchQuery}
                aria-label="Search songs in playlist"
                placeholder="Search playlist"
                onChange={(event) => setPlaylistSearchQuery(event.target.value)}
                onKeyDown={handlePlaylistSearchKeyDown}
              />
              {playlistSearchQuery && (
                <button
                  className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  type="button"
                  aria-label="Clear playlist search"
                  onClick={() => setPlaylistSearchQuery("")}
                >
                  <CloseIcon size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          {isLoading ? (
            <TrackListSkeleton label="Loading songs" />
          ) : visibleTracks.length === 0 && playlistSearchQuery.trim() ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">No songs match this search.</p>
          ) : (
          <div className="flex flex-col gap-0.5">
            {visibleTracks.map((track, index) => {
              const trackPath = track.localPath ?? track.playlistItemId ?? track.id;
              /*
               * Match on the *player's* current track rather than a row index: the same
               * track can appear more than once, and the queue can be reordered or shuffled
               * out from under this list.
               */
              const isCurrent = currentTrackId !== null && track.id === currentTrackId;
              const isCurrentPlaying = isCurrent && isPlaying;
              const isDragged = pointerDragRef.current?.localPath === trackPath && pointerDragRef.current.isDragging;
              const isDropBefore = dropTargetIndex
                && dropTargetIndex.localPath === trackPath
                && !dropTargetIndex.insertAfter;
              const isDropAfter = dropTargetIndex
                && dropTargetIndex.localPath === trackPath
                && dropTargetIndex.insertAfter;
              return (
                <TrackRow
                  key={getTrackRenderKey(track, index)}
                  track={track}
                  index={index}
                  showAlbum
                  isCurrent={isCurrent}
                  isPlaying={isCurrentPlaying}
                  data-playlist-track-path={trackPath}
                  className={cn(isDragged && "opacity-40")}
                  isSelected={selection.isSelected(track.id)}
                  isSelectionActive={selection.isActive}
                  onToggleSelected={() => selection.toggle(track.id, index)}
                  onSelect={(event) => {
                    // A drag that ended on this row must not also count as a click.
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false;
                      return;
                    }
                    if (selection.handleRowClick(event, index)) return;
                    void playPlaylistTrack(track);
                  }}
                  showDownload

                  showRating
                  onQuickAddToQueue={() => playerController.addToQueue(track)}
                  onQuickAdd={() => openPlaylistPicker(track)}
                  onContextMenu={(event) => openTrackMenu(event, track, {
                    playlist,
                    onRemove: removeTrackFromList,
                  })}
                  onPointerDown={(event) => handlePointerDown(event, track)}
                >
                  {/* Reorder drop indicators, drawn inside the row so they track it. */}
                  {isDropBefore && (
                    <span className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-primary" />
                  )}
                  {isDropAfter && (
                    <span className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 bg-primary" />
                  )}
                </TrackRow>
              );
            })}
          </div>
          )}
          {!isLoading && (
            <div ref={loadMoreRef} className="px-2 py-4 text-center text-sm text-muted-foreground" aria-live="polite">
              {isLoadingMore ? (
                <PlaylistLoadingSpinner label="Loading more songs" />
              ) : loadMoreError ? (
                loadMoreError
              ) : hasMoreTracks ? (
                ""
              ) : (
                ""
              )}
            </div>
          )}
        </>
      )}
      <SelectionBar
        selection={selection}
        removeLabel="Remove"
        onAddToQueue={(selected) => {
          playerController.addTracksToQueue(selected);
          selection.clear();
        }}
        onAddToPlaylist={(selected) => {
          openPlaylistPicker(selected[0], selected);
          selection.clear();
        }}
        onDownload={(selected) => {
          queueDownloads(selected);
          selection.clear();
        }}
        onRemove={async (selected) => {
          // Instant optimistic UI update so deletion feels 0ms
          const selectedItemIds = new Set(selected.map((t) => t.playlistItemId || t.id));
          setTracks((current) => current.filter((t) => !selectedItemIds.has(t.playlistItemId || t.id)));
          selection.clear();

          try {
            await libraryController.removeTracksFromPlaylist(selected, playlist);
          } catch (error) {
            logInternalError("PlaylistView.batchRemove failed", error, {
              count: selected.length,
              playlistId: playlist.id,
            });
          }
        }}
      />

      {showCloudSyncModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border/60 bg-card p-6 shadow-xl">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                <CloudIcon size={22} aria-hidden="true" />
              </span>
              <div className="flex flex-col">
                <h3 className="text-base font-semibold text-foreground">Sync to Cloud</h3>
                <span className="text-xs text-muted-foreground">Backup & cross-device sync</span>
              </div>
            </div>

            <p className="text-sm text-muted-foreground leading-relaxed">
              Do you want to sync <strong className="text-foreground">{playlist?.title}</strong> to your cloud account? 
              This makes your playlist accessible and synced across all your devices.
            </p>

            {cloudSynced ? (
              <div className="rounded-xl bg-primary/10 p-3 text-center text-sm font-medium text-primary">
                Playlist synced successfully to Cloud!
              </div>
            ) : null}

            <div className="mt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setShowCloudSyncModal(false);
                  setCloudSynced(false);
                }}
                className="rounded-full px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {cloudSynced ? "Done" : "Cancel"}
              </button>
              {!cloudSynced && (
                <button
                  type="button"
                  disabled={syncingCloud}
                  onClick={async () => {
                    setSyncingCloud(true);
                    try {
                      if (playlist) {
                        const created = await libraryController.createPlaylist(playlist.title, { local: false });
                        if (tracks.length > 0) {
                          await libraryController.addTracksToPlaylist(tracks, created);
                        }
                        setCloudSynced(true);
                      }
                    } catch (e) {
                      console.error("Cloud sync failed", e);
                    } finally {
                      setSyncingCloud(false);
                    }
                  }}
                  className="flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-transform hover:scale-[1.02] active:scale-95 disabled:opacity-50"
                >
                  {syncingCloud ? "Syncing..." : "Sync Playlist"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {isArtworkModalOpen && playlist && (
        <PlaylistArtworkModal
          isOpen={isArtworkModalOpen}
          onClose={() => {
            setIsArtworkModalOpen(false);
            setPendingArtworkPath(null);
          }}
          playlist={playlist}
          initialImagePath={pendingArtworkPath}
          tracks={tracks}
          onArtworkApplied={(newUrl) => {
            setCustomArtworkOverride(newUrl);
            setPendingArtworkPath(null);
          }}
        />
      )}

    </div>
  );
}
