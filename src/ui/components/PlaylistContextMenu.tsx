import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { Loader } from "@/components/motion/loader";
import { BookmarkActiveIcon, BookmarkIcon, CheckIcon, DownloadIcon, EyeClosedIcon, EyeIcon, ImageIcon, ListIcon, PencilIcon, RefreshIcon, ShareIcon, ShuffleIcon, SkipNextIcon, TrashIcon } from "@/ui/icons";
import type { Album, Playlist, Track } from "../../datasource/types";
import type { LibraryController } from "../../player/LibraryController";
import { playerController } from "../../player/playerStore";
import { shuffleTracks } from "../../player/shuffleTracks";
import { isLocalFilesOnlyPlaylist, isLocalPlaylist, isShareableTrack, LOCAL_IMAGE_PREFIX, refreshLocalPlaylists } from "../../player/localPlaylists";
import { exportPlaylist } from "../../player/playlistTransfer";
import { hidePlaylist, unhidePlaylist, useHiddenPlaylistIds } from "../settings/hiddenPlaylists";
import { MAX_PINNED_PLAYLISTS, togglePinPlaylist, usePinnedPlaylistIds } from "../settings/pinnedPlaylists";
import {
  PlaylistContext,
  type PlaylistContextMenuValue,
} from "./playlistContextMenuContext";
import { generatePlaylistShareLink } from "../../player/playlistShare";
import { useAuthProfile } from "../../lib/authProfile";
import { SpotifyService } from "../../services/SpotifyService";
import { getCustomPlaylistArtwork, setCustomPlaylistArtwork } from "../../player/playlistArtwork";
import { PlaylistArtworkModal } from "./PlaylistArtworkModal";

/* Re-exported so existing `from "./PlaylistContextMenu"` imports keep working; the context
   itself has to live outside this file. See playlistContextMenuContext.ts. */
export { usePlaylistContextMenu } from "./playlistContextMenuContext";

export function PlaylistContextMenuProvider({
  children,
  libraryController,
}: {
  children: ReactNode;
  libraryController: LibraryController;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const { profile: cloudProfile } = useAuthProfile();
  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [album, setAlbum] = useState<Album | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [isArtworkModalOpen, setIsArtworkModalOpen] = useState(false);
  const [artworkModalPlaylist, setArtworkModalPlaylist] = useState<Playlist | null>(null);
  const [artworkModalTracks, setArtworkModalTracks] = useState<Track[] | undefined>(undefined);
  /*
   * Renaming happens inside the menu rather than in a separate dialog. The menu is already
   * anchored to the playlist you right-clicked, so swapping its body for a field keeps the
   * subject of the edit on screen — a centred modal loses that.
   */
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  /*
   * Selects the existing name once, when the field opens — never again.
   *
   * Keying this on `renameDraft` re-ran it on every keystroke: 40ms after each character the
   * whole value was selected again, so the next character replaced everything typed so far and
   * the field could never hold more than one letter. Keying it on *whether* a draft exists
   * means the effect fires on the null → string transition only.
   */
  const isRenaming = renameDraft !== null;
  useEffect(() => {
    if (!isRenaming) return;
    const timer = window.setTimeout(() => renameInputRef.current?.select(), 40);
    return () => window.clearTimeout(timer);
  }, [isRenaming]);

  useEffect(() => {
    if (!position) return;
    const close = () => {
      setPosition(null);
      setRenameDraft(null);
      setConfirmDelete(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
    };
  }, [position]);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    if (!position) return;

    const keepMenuInViewport = () => {
      const menu = menuRef.current;
      if (!menu) return;

      const viewportMargin = 8;
      const bounds = menu.getBoundingClientRect();
      const x = Math.max(
        viewportMargin,
        Math.min(position.x, window.innerWidth - bounds.width - viewportMargin),
      );
      const y = Math.max(
        viewportMargin,
        Math.min(position.y, window.innerHeight - bounds.height - viewportMargin),
      );

      if (x !== position.x || y !== position.y) {
        setPosition({ x, y });
      }
    };

    keepMenuInViewport();
    window.addEventListener("resize", keepMenuInViewport);
    return () => window.removeEventListener("resize", keepMenuInViewport);
  }, [album, playlist, position]);

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  };

  const showPersistentToast = (message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  };

  const openPlaylistMenu = (event: ReactMouseEvent, selected: Playlist) => {
    event.preventDefault();
    event.stopPropagation();
    setPlaylist(selected);
    setAlbum(null);
    // A menu reopened on a different playlist must not inherit the last one's rename draft
    // or an armed delete confirmation.
    setRenameDraft(null);
    setConfirmDelete(false);
    setPosition({ x: event.clientX, y: event.clientY });
  };

  const openAlbumMenu = (event: ReactMouseEvent, selected: Album) => {
    event.preventDefault();
    event.stopPropagation();
    setRenameDraft(null);
    setConfirmDelete(false);
    setAlbum(selected);
    setPlaylist(null);
    setPosition({ x: event.clientX, y: event.clientY });
  };

  const hiddenPlaylistIds = useHiddenPlaylistIds();
  const pinnedPlaylistIds = usePinnedPlaylistIds();
  const isPinnedPlaylist = Boolean(
    playlist && pinnedPlaylistIds.some((id) => id.replace(/^VL/, "") === playlist.id.replace(/^VL/, "")),
  );
  const togglePinnedPlaylist = () => {
    if (!playlist) return;
    const res = togglePinPlaylist(playlist.id);
    setPosition(null);
    if (res.limitReached) {
      showToast(`You can pin up to ${MAX_PINNED_PLAYLISTS} playlists.`);
      return;
    }
    showToast(res.pinned ? `Pinned "${playlist.title}" to profile` : `Unpinned "${playlist.title}"`);
  };
  const isHiddenPlaylist = Boolean(playlist && hiddenPlaylistIds.includes(playlist.id));
  const toggleHiddenPlaylist = () => {
    if (!playlist) return;
    if (isHiddenPlaylist) unhidePlaylist(playlist.id);
    else hidePlaylist(playlist.id);
    setPosition(null);
  };

  const isLocalPlaylistMenu = playlist ? isLocalPlaylist(playlist) : false;
  // Liked Songs is a system list: it has no name of its own and cannot be removed.
  const canEditPlaylist = Boolean(
    playlist
      && playlist.isEditable !== false
      && playlist.kind !== "liked-songs"
      && playlist.id !== "LM",
  );
  const canCopyPlaylistUrl = Boolean(
    playlist
      && playlist.kind !== "liked-songs"
      && playlist.id !== "LM"
      && !isLocalFilesOnlyPlaylist(playlist),
  );

  const getAlbumUrl = (album: Album): string => {
    if (album.id.startsWith("UC")) {
      return `https://music.youtube.com/channel/${encodeURIComponent(album.id)}`;
    }
    if (album.id) {
      return `https://music.youtube.com/browse/${encodeURIComponent(album.id)}`;
    }
    return `https://music.youtube.com/search?q=${encodeURIComponent(album.title)}`;
  };

  const getPlaylistUrl = (playlist: Playlist): string => {
    const playlistId = playlist.id.replace(/^VL/, "");
    return `https://music.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
  };

  const toggleAlbumSaved = async () => {
    if (!album || isSaving) return;
    const saved = libraryController.isAlbumSaved(album.id)
      || Boolean(album.playlistId && libraryController.isAlbumSaved(album.playlistId));
    setPosition(null);
    setIsSaving(true);
    showPersistentToast(saved ? "Removing..." : "Saving...");
    try {
      await libraryController.setAlbumSaved(album, !saved);
      showToast(saved ? "Removed from library" : "Saved to library");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to update this album.");
    } finally {
      setIsSaving(false);
    }
  };

  const isAlbumSaved = Boolean(
    album && (
      libraryController.isAlbumSaved(album.id)
      || (album.playlistId && libraryController.isAlbumSaved(album.playlistId))
    )
  );

  const shufflePlayAlbum = async () => {
    if (!album) return;
    setPosition(null);
    showToast(`Loading ${album.title}...`);
    try {
      const tracks = await libraryController.getAlbumTracks(album);
      if (tracks.length > 0) {
        const shuffled = shuffleTracks(tracks);
        await playerController.playTrackById(shuffled[0].id, tracks, false, true);
        playerController.setShuffleEnabled(true);
      }
    } catch {
      showToast("Unable to play album.");
    }
  };

  const playAlbumNext = async () => {
    if (!album) return;
    setPosition(null);
    try {
      const tracks = await libraryController.getAlbumTracks(album);
      if (tracks.length > 0) {
        for (let i = tracks.length - 1; i >= 0; i--) {
          playerController.playNext(tracks[i]);
        }
        showToast(`Playing ${album.title} next`);
      }
    } catch {
      showToast("Unable to queue album.");
    }
  };

  const addAlbumToQueue = async () => {
    if (!album) return;
    setPosition(null);
    try {
      const tracks = await libraryController.getAlbumTracks(album);
      if (tracks.length > 0) {
        playerController.addTracksToQueue(tracks);
        showToast(`Added ${album.title} to queue`);
      }
    } catch {
      showToast("Unable to queue album.");
    }
  };

  const copyAlbumUrl = async () => {
    if (!album || isSaving) return;
    setPosition(null);
    try {
      const shareUrl = await SpotifyService.getSharableLink({
        type: "album",
        title: album.title,
        artist: album.artist,
        id: album.id,
        fallbackUrl: getAlbumUrl(album),
      });
      await navigator.clipboard.writeText(shareUrl);
      showToast(shareUrl.includes("spotify.com") ? "Spotify album link copied" : "Album link copied");
    } catch {
      showToast("Unable to copy the link.");
    }
  };

  const copyPlaylistUrl = async () => {
    if (!playlist || isSaving) return;
    setPosition(null);
    try {
      let shareUrl: string;
      if (isLocalPlaylist(playlist)) {
        const tracks = await libraryController.getPlaylistTracks(playlist);
        if (isLocalFilesOnlyPlaylist(playlist, tracks)) {
          showToast("Local file playlists cannot be shared.");
          return;
        }
        const shareableTracks = tracks.filter(isShareableTrack);
        if (shareableTracks.length === 0) {
          showToast("Local file playlists cannot be shared.");
          return;
        }
        shareUrl = generatePlaylistShareLink(playlist, shareableTracks, cloudProfile?.username);
      } else {
        const spotifyUrl = await SpotifyService.getSharableLink({
          type: "playlist",
          title: playlist.title,
          id: playlist.id,
          fallbackUrl: getPlaylistUrl(playlist),
        }).catch(() => null);
        shareUrl = spotifyUrl || generatePlaylistShareLink(playlist, undefined, cloudProfile?.username);
      }
      await navigator.clipboard.writeText(shareUrl);
      showToast("Playlist share link copied!");
    } catch {
      showToast("Unable to copy playlist link.");
    }
  };

  /**
   * Exports the playlist's *full* contents, not the page that happens to be loaded.
   *
   * A playlist page loads incrementally, so exporting what is on screen would silently
   * truncate a long playlist — the one thing a backup must never do.
   */
  const exportSelectedPlaylist = async () => {
    if (!playlist || isSaving) return;
    const target = playlist;
    setPosition(null);
    setIsSaving(true);
    showPersistentToast("Preparing export...");

    try {
      const tracks = await libraryController.getPlaylistTracks(target);
      const result = await exportPlaylist(target, tracks);
      if (!result) {
        setToast(null);
        return;
      }
      showToast(
        result.format === "m3u" && result.written < tracks.length
          ? `Exported ${result.written} of ${tracks.length} — M3U only holds local files`
          : `Exported ${result.written} songs`,
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to export this playlist.");
    } finally {
      setIsSaving(false);
    }
  };

  const submitRename = async () => {
    if (!playlist || renameDraft === null) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === playlist.title) {
      setRenameDraft(null);
      setPosition(null);
      return;
    }

    setRenameDraft(null);
    setPosition(null);
    try {
      await libraryController.renamePlaylist(playlist, trimmed);
      showToast(`Renamed to ${trimmed}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to rename this playlist.");
    }
  };

  const deleteSelectedPlaylist = async () => {
    if (!playlist) return;
    const target = playlist;
    setConfirmDelete(false);
    setPosition(null);
    try {
      await libraryController.deletePlaylist(target);
      showToast(`Deleted ${target.title}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Unable to delete this playlist.");
    }
  };

  /* Same reasoning as TrackContextMenuProvider: this wraps the app, so a fresh value object
     would re-render every consumer each time the menu's own state moved. */
  const handlersRef = useRef({ openPlaylistMenu, openAlbumMenu });
  handlersRef.current = { openPlaylistMenu, openAlbumMenu };

  const contextValue = useMemo<PlaylistContextMenuValue>(
    () => ({
      openPlaylistMenu: (event, playlist) => handlersRef.current.openPlaylistMenu(event, playlist),
      openAlbumMenu: (event, album) => handlersRef.current.openAlbumMenu(event, album),
    }),
    [],
  );

  return (
    <PlaylistContext.Provider value={contextValue}>
      {children}
      {position && (album || playlist) && (
        <div
          ref={menuRef}
          className="fixed z-50 flex min-w-56 flex-col gap-0.5 rounded-xl bg-popover/95 p-1.5 shadow-2xl backdrop-blur"
          style={{ left: position.x, top: position.y }}
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
        >
          {renameDraft !== null ? (
            <div className="flex flex-col gap-2 p-1">
              <span className="text-xs font-medium text-muted-foreground">Rename playlist</span>
              <input
                ref={renameInputRef}
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submitRename();
                  if (event.key === "Escape") setRenameDraft(null);
                }}
                aria-label="Playlist name"
                className="w-full min-w-0 rounded-lg bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus:ring-1 focus:ring-inset focus:ring-border"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  className="rounded-full px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setRenameDraft(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-transform hover:scale-[1.02] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => void submitRename()}
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
          <>
          {album && (
            <>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void shufflePlayAlbum()}
              >
                <ShuffleIcon size={18} />
                <span>Shuffle play</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void playAlbumNext()}
              >
                <SkipNextIcon size={18} />
                <span>Play next</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void addAlbumToQueue()}
              >
                <ListIcon size={18} />
                <span>Add to queue</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void toggleAlbumSaved()}
              >
                {isAlbumSaved ? <BookmarkActiveIcon size={18} /> : <BookmarkIcon size={18} />}
                <span>{isAlbumSaved ? "Remove from library" : "Save album to library"}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => void copyAlbumUrl()}
              >
                <ShareIcon size={18} />
                <span>Share album</span>
              </button>
            </>
          )}
          {canCopyPlaylistUrl && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => void copyPlaylistUrl()}
            >
              <ShareIcon size={18} />
              <span>Share playlist</span>
            </button>
          )}
          {playlist && playlist.id !== "LM" && playlist.id !== "VLLM" && playlist.kind !== "liked-songs" && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={togglePinnedPlaylist}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill={isPinnedPlaylist ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 17v5" />
                <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
              </svg>
              <span>{isPinnedPlaylist ? "Unpin from profile" : "Pin to profile"}</span>
            </button>
          )}
          {playlist && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={toggleHiddenPlaylist}
            >
              {isHiddenPlaylist ? <EyeIcon size={18} /> : <EyeClosedIcon size={18} />}
              <span>{isHiddenPlaylist ? "Unhide from library" : "Hide from library"}</span>
            </button>
          )}
          {canEditPlaylist && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => setRenameDraft(playlist?.title ?? "")}
            >
              <PencilIcon size={18} />
              <span>Rename</span>
            </button>
          )}
          {(canEditPlaylist || isLocalPlaylistMenu) && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={async () => {
                const target = playlist;
                setPosition(null);
                if (target) {
                  setArtworkModalPlaylist(target);
                  const loadedTracks = await libraryController.getPlaylistTracks(target).catch(() => []);
                  setArtworkModalTracks(loadedTracks);
                  setIsArtworkModalOpen(true);
                }
              }}
            >
              <ImageIcon size={18} />
              <span>Change cover image</span>
            </button>
          )}
          {playlist && Boolean(getCustomPlaylistArtwork(playlist.id) || playlist.artworkUrl?.startsWith(LOCAL_IMAGE_PREFIX)) && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={async () => {
                const target = playlist;
                setPosition(null);
                if (target) {
                  await setCustomPlaylistArtwork(target.id, null);
                  showToast("Restored dynamic collage");
                }
              }}
            >
              <ImageIcon size={18} />
              <span>Restore dynamic collage</span>
            </button>
          )}
          {isLocalPlaylistMenu && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={async () => {
                setPosition(null);
                await refreshLocalPlaylists();
              }}
            >
              <RefreshIcon size={18} />
              <span>Refresh from folder</span>
            </button>
          )}
          {playlist && playlist.id !== "LM" && playlist.id !== "VLLM" && playlist.kind !== "liked-songs" && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={togglePinnedPlaylist}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill={isPinnedPlaylist ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 17v5" />
                <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
              </svg>
              <span>{isPinnedPlaylist ? "Unpin from profile" : "Pin to profile"}</span>
            </button>
          )}
          {playlist && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-card disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => void exportSelectedPlaylist()}
            >
              <DownloadIcon size={18} />
              <span>Export playlist</span>
            </button>
          )}
          {canEditPlaylist && (
            /* Two-step, in place: the second press is the confirmation, so a destructive
               action never happens on one click and never costs a modal either. */
            <button
              type="button"
              role="menuitem"
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                confirmDelete
                  ? "bg-destructive/10 text-destructive"
                  : "text-foreground hover:bg-card",
              )}
              onClick={() => {
                if (confirmDelete) {
                  void deleteSelectedPlaylist();
                  return;
                }
                setConfirmDelete(true);
              }}
            >
              <TrashIcon size={18} />
              <span>
                {confirmDelete
                  ? "Tap again to delete"
                  : isLocalPlaylistMenu
                    ? "Delete local playlist"
                    : "Delete playlist"}
              </span>
            </button>
          )}
          </>
          )}
        </div>
      )}
      {toast && (
        <div className="fixed bottom-28 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full bg-popover/95 px-4 py-2 text-sm text-foreground shadow-2xl backdrop-blur" role="status">
          {isSaving ? (
            <Loader variant="spinner" size={18} />
          ) : (toast.startsWith("Saved ") || toast.startsWith("Removed ") || toast === "Url copied to clipboard" || toast === "Local playlist deleted") && (
            <CheckIcon size={18} aria-hidden="true" />
          )}
          <span>{toast}</span>
        </div>
      )}
      {isArtworkModalOpen && artworkModalPlaylist && (
        <PlaylistArtworkModal
          isOpen={isArtworkModalOpen}
          onClose={() => {
            setIsArtworkModalOpen(false);
            setArtworkModalPlaylist(null);
          }}
          playlist={artworkModalPlaylist}
          tracks={artworkModalTracks}
          onArtworkApplied={(url) => {
            showToast(url ? "Playlist cover updated" : "Restored dynamic collage");
          }}
        />
      )}
    </PlaylistContext.Provider>
  );
}
