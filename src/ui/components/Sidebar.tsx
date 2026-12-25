import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/motion/tooltip";
import {
  BookmarkActiveIcon,
  BookmarkIcon,
  HomeActiveIcon,
  HomeIcon,
  SettingsIcon,
} from "@/ui/icons";
import type { Album, Artist, Playlist } from "../../datasource/types";
import { useLibraryState } from "../../player/playerStore";
import { useAuthProfile } from "../../lib/authProfile";
import { isGuestRestricted, promptAccountSignIn } from "../../lib/guestMode";
import { getLocalPlaylistItems, subscribeToLocalPlaylists } from "../../player/localPlaylists";
import { useUserStatus } from "../../lib/userStatus";
import { CollectionIconTile } from "./CollectionIconTile";
import { PlaylistArtwork } from "./PlaylistArtwork";
import { CreatePlaylistModal } from "./CreatePlaylistModal";
import { UserStatusBadge } from "./UserStatusBadge";
import { useT } from "../settings/i18n";

interface SidebarProps {
  width: number;
  isResizing?: boolean;
  onWidthChange: (width: number) => void;
  activeView?: string;
  isLikedActive?: boolean;
  onNavigateHome?: () => void;
  onNavigateAlbum: (album: Album) => void;
  onNavigatePlaylist: (playlist: Playlist) => void;
  onNavigateArtist: (artist: Artist) => void;
  onNavigateHistory: () => void;
  onNavigateLibrary: () => void;
  onNavigateSettings?: () => void;
  onNavigateBrowse?: () => void;
  onNavigateDownloads?: () => void;
  onNavigateReleases?: () => void;
  onNavigateLocalFiles?: () => void;
  onOpenProfile?: () => void;
  onCreateModalOpenChange?: (open: boolean) => void;
}

/**
 * Slim Liner-style icon rail.
 *
 * Includes Home, Library, Settings, Liked Songs, History, On this device, custom local
 * playlists, and the `+` button at the bottom to create playlists from local files (with
 * custom cover art) or existing songs.
 */
export function Sidebar({
  activeView,
  isLikedActive = false,
  onNavigateHome,
  onNavigatePlaylist,
  onNavigateHistory,
  onNavigateLibrary,
  onNavigateSettings,
  onNavigateBrowse,
  onNavigateLocalFiles,
  onOpenProfile,
  onCreateModalOpenChange,
}: SidebarProps) {
  const libraryState = useLibraryState();
  const { profile: cloudProfile } = useAuthProfile();
  const [userStatus] = useUserStatus();
  const t = useT();
  const profileName =
    cloudProfile?.username ||
    libraryState.library?.account?.name ||
    "OpenTune";
  const profileAvatar = cloudProfile?.avatarUrl || libraryState.library?.account?.artworkUrl;
  const profileInitial = profileName.charAt(0).toUpperCase() || "O";
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => {
    setAvatarFailed(false);
  }, [profileAvatar]);
  const localPlaylists = useSyncExternalStore(
    subscribeToLocalPlaylists,
    getLocalPlaylistItems,
    getLocalPlaylistItems,
  );
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const setCreateModalOpen = (open: boolean) => {
    setIsCreateOpen(open);
    onCreateModalOpenChange?.(open);
  };

  const likedPlaylist: Playlist = libraryState.library?.likedSongsPlaylist ?? {
    id: "LM",
    title: "Liked Songs",
    owner: "You",
    kind: "liked-songs",
  };

  const handleOpenLikedSongs = () => {
    onNavigatePlaylist({
      ...likedPlaylist,
      id: "LM",
      title: "Liked Songs",
      kind: "liked-songs",
    });
  };

  const isHomeActive = activeView === "home";
  const isLibraryActive = activeView === "library";
  const isSettingsActive = activeView === "settings";
  const isHistoryActive = activeView === "history";
  const isDeviceActive = activeView === "local-files";

  return (
    <>
      <aside
        aria-label="Primary navigation"
        className="hidden md:flex h-full w-[58px] shrink-0 select-none flex-col items-center gap-2 bg-transparent border-0 py-2 px-1"
      >
        <Tooltip content={t("nav.home")} side="right">
          <button
            type="button"
            onClick={() => (onNavigateHome ? onNavigateHome() : onNavigateBrowse?.())}
            aria-label={t("nav.home")}
            aria-current={isHomeActive ? "page" : undefined}
            className={cn(
              "grid size-11 shrink-0 place-items-center rounded-xl transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
              isHomeActive
                ? "bg-white/[0.12] text-foreground shadow-sm"
                : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
            )}
          >
            {isHomeActive ? <HomeActiveIcon size={21} /> : <HomeIcon size={21} />}
          </button>
        </Tooltip>

        <Tooltip content={t("nav.library")} side="right">
          <button
            type="button"
            onClick={onNavigateLibrary}
            aria-label={t("nav.library")}
            aria-current={isLibraryActive ? "page" : undefined}
            className={cn(
              "grid size-11 shrink-0 place-items-center rounded-xl transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
              isLibraryActive
                ? "bg-white/[0.12] text-foreground shadow-sm"
                : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
            )}
          >
            {isLibraryActive ? <BookmarkActiveIcon size={20} /> : <BookmarkIcon size={20} />}
          </button>
        </Tooltip>

        {onNavigateSettings && (
          <Tooltip content={t("nav.settings")} side="right">
            <button
              type="button"
              onClick={onNavigateSettings}
              aria-label={t("nav.settings")}
              aria-current={isSettingsActive ? "page" : undefined}
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-xl transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                isSettingsActive
                  ? "bg-white/[0.12] text-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
              )}
            >
              <SettingsIcon size={20} />
            </button>
          </Tooltip>
        )}

        <div className="my-1 w-7 shrink-0 border-t border-white/10" aria-hidden="true" />

        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto overflow-x-hidden py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Tooltip content={t("nav.likedSongs")} side="right">
            <button
              type="button"
              onClick={handleOpenLikedSongs}
              aria-label={t("nav.likedSongs")}
              className="grid size-11 shrink-0 place-items-center rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <CollectionIconTile variant="liked" sizeClass="size-10 rounded-xl" iconSize={18} />
            </button>
          </Tooltip>

          <Tooltip content={t("nav.history")} side="right">
            <button
              type="button"
              onClick={onNavigateHistory}
              aria-label={t("nav.history")}
              aria-current={isHistoryActive ? "page" : undefined}
              className={cn(
                "grid size-11 shrink-0 place-items-center rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                isHistoryActive && "bg-white/[0.12]",
              )}
            >
              <CollectionIconTile variant="history" sizeClass="size-10 rounded-xl" iconSize={18} />
            </button>
          </Tooltip>

          {onNavigateLocalFiles && (
            <Tooltip content={t("nav.onDevice")} side="right">
              <button
                type="button"
                onClick={onNavigateLocalFiles}
                aria-label={t("nav.onDevice")}
                aria-current={isDeviceActive ? "page" : undefined}
                className={cn(
                  "grid size-11 shrink-0 place-items-center rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
                  isDeviceActive && "bg-white/[0.12]",
                )}
              >
                <CollectionIconTile variant="device" sizeClass="size-10 rounded-xl" iconSize={18} />
              </button>
            </Tooltip>
          )}

          {localPlaylists.map((playlist) => (
            <Tooltip key={playlist.id} content={playlist.title} side="right">
              <button
                type="button"
                onClick={() => onNavigatePlaylist(playlist)}
                aria-label={playlist.title}
                className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                <PlaylistArtwork
                  playlist={playlist}
                  size={40}
                  className="size-10 rounded-xl"
                  iconSize={18}
                />
              </button>
            </Tooltip>
          ))}

          <Tooltip content={t("nav.createPlaylist")} side="right">
            <button
              type="button"
              onClick={() => {
                if (isGuestRestricted()) {
                  promptAccountSignIn();
                  return;
                }
                setCreateModalOpen(true);
              }}
              aria-label={t("nav.createPlaylist")}
              className="grid size-11 shrink-0 place-items-center rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <span className="grid size-10 place-items-center rounded-xl bg-white/[0.07] text-muted-foreground transition-colors hover:bg-white/[0.14] hover:text-foreground">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </span>
            </button>
          </Tooltip>
        </div>

        {onOpenProfile && (
          <Tooltip content={t("nav.profile")} side="right">
            <button
              type="button"
              onClick={onOpenProfile}
              aria-label={t("nav.profile")}
              className="relative mt-auto grid size-11 shrink-0 place-items-center rounded-xl transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              {profileAvatar && !avatarFailed ? (
                <img
                  src={profileAvatar}
                  alt={profileName}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="size-10 rounded-xl object-cover"
                />
              ) : (
                <span className="grid size-10 place-items-center rounded-xl bg-white/[0.1] text-sm font-bold text-foreground">
                  {profileInitial}
                </span>
              )}
              <UserStatusBadge
                status={userStatus}
                size={13}
                cutoutColor="#09090b"
                className="absolute bottom-0 right-0"
              />
            </button>
          </Tooltip>
        )}
      </aside>

      {/* Native Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-40 flex md:hidden items-center justify-around border-t border-white/[0.08] bg-zinc-950/98 px-2 pt-2 pb-[max(env(safe-area-inset-bottom),10px)]"
      >
        <button
          type="button"
          onClick={() => (onNavigateHome ? onNavigateHome() : onNavigateBrowse?.())}
          aria-current={isHomeActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium transition-colors cursor-pointer",
            isHomeActive ? "text-white" : "text-muted-foreground",
          )}
        >
          {isHomeActive ? <HomeActiveIcon size={21} /> : <HomeIcon size={21} />}
          <span>{t("nav.home")}</span>
        </button>

        <button
          type="button"
          onClick={onNavigateLibrary}
          aria-current={isLibraryActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium transition-colors cursor-pointer",
            isLibraryActive ? "text-white" : "text-muted-foreground",
          )}
        >
          {isLibraryActive ? <BookmarkActiveIcon size={20} /> : <BookmarkIcon size={20} />}
          <span>{t("nav.library")}</span>
        </button>

        <button
          type="button"
          onClick={handleOpenLikedSongs}
          aria-current={isLikedActive ? "page" : undefined}
          className={cn(
            "flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium transition-colors cursor-pointer",
            isLikedActive ? "text-white" : "text-muted-foreground",
          )}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill={isLikedActive ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth={isLikedActive ? "1.6" : "1.9"}
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
          </svg>
          <span>Liked</span>
        </button>

        <button
          type="button"
          onClick={() => setCreateModalOpen(true)}
          className="flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium text-muted-foreground transition-colors cursor-pointer"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>Create</span>
        </button>

        {onOpenProfile && (
          <button
            type="button"
            onClick={onOpenProfile}
            className="flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium text-muted-foreground transition-colors cursor-pointer"
          >
            {profileAvatar && !avatarFailed ? (
              <img
                src={profileAvatar}
                alt={profileName}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="size-5 rounded-full object-cover"
              />
            ) : (
              <span className="grid size-5 place-items-center rounded-full bg-white/[0.14] text-[10px] font-bold text-foreground">
                {profileInitial}
              </span>
            )}
            <span>Profile</span>
          </button>
        )}
      </nav>

      <CreatePlaylistModal
        isOpen={isCreateOpen}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(playlist) => onNavigatePlaylist(playlist)}
      />
    </>
  );
}
