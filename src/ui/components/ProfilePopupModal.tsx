import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  CloseIcon,
  DiscordIcon,
  HeartActiveIcon,
  MusicNoteIcon,
  PencilIcon,
  PlayActiveIcon,
  PlayIcon,
  PlaylistIcon,
  ShareIcon,
  UserPlusIcon,
} from "@/ui/icons";
import { useAuthProfile } from "../../lib/authProfile";
import {
  USER_STATUS_OPTIONS,
  useUserStatus,
} from "../../lib/userStatus";
import {
  friendsListeningService,
  useFriendsActivity,
} from "../../lib/friendsListeningService";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";
import {
  playerController,
  useLibraryState,
  usePlayerSelector,
  usePlayerSessionSelector,
  shallowEqual,
} from "../../player/playerStore";
import { usePlayHistory } from "../../player/playHistory";
import {
  buildOpenTuneProfileLink,
  type OpenTuneProfileLink,
} from "../../datasource/youtube/links";
import { useSpotifyArtistAvatar, useSpotifyTrackCover } from "../../services/SpotifyService";
import { isVideoThumbnailUrl } from "../../datasource/youtube/artwork";
import type { Album, Artist, Playlist, Track } from "../../datasource/types";
import { PlaylistArtwork } from "./PlaylistArtwork";
import { TrackArtwork } from "./TrackArtwork";
import { UserStatusBadge, UserStatusMenu } from "./UserStatusBadge";
import { getLocalPlaylistItems, subscribeToLocalPlaylists } from "../../player/localPlaylists";
import {
  MAX_PINNED_PLAYLISTS,
  togglePinPlaylist,
  unpinPlaylist,
  usePinnedPlaylistIds,
} from "../settings/pinnedPlaylists";

export type ProfileModuleId =
  | "recent"
  | "top-artists"
  | "top-tracks"
  | "liked-songs"
  | "pinned-playlists"
  | "saved-releases"
  | "now-playing";

interface ProfileLayoutState {
  visible: ProfileModuleId[];
  hidden: ProfileModuleId[];
  displayName?: string;
  handle?: string;
  bio?: string;
  avatarDataUrl?: string;
}

const ALL_MODULES: ProfileModuleId[] = [
  "recent",
  "top-artists",
  "top-tracks",
  "liked-songs",
  "pinned-playlists",
  "saved-releases",
  "now-playing",
];

const LAYOUT_STORAGE_KEY = "opentune_profile_layout_v1";

function readInitialLayout(): ProfileLayoutState {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProfileLayoutState>;
      const validSet = new Set<ProfileModuleId>(ALL_MODULES);
      const visible = Array.isArray(parsed.visible)
        ? parsed.visible.filter((m): m is ProfileModuleId => validSet.has(m))
        : [];
      const seen = new Set(visible);
      const hidden = [
        ...(Array.isArray(parsed.hidden)
          ? parsed.hidden.filter((m): m is ProfileModuleId => validSet.has(m) && !seen.has(m))
          : []),
        ...ALL_MODULES.filter((m) => !seen.has(m) && !(parsed.hidden ?? []).includes(m)),
      ];
      return {
        visible,
        hidden,
        displayName: typeof parsed.displayName === "string" ? parsed.displayName : undefined,
        handle: typeof parsed.handle === "string" ? parsed.handle : undefined,
        bio: typeof parsed.bio === "string" ? parsed.bio : undefined,
        avatarDataUrl: typeof parsed.avatarDataUrl === "string" ? parsed.avatarDataUrl : undefined,
      };
    }
  } catch {}
  return {
    visible: [],
    hidden: [...ALL_MODULES],
  };
}

function saveLayout(state: ProfileLayoutState): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail: { kind: "library" } }));
  } catch {}
  void setAppSetting(LAYOUT_STORAGE_KEY, state);
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function resizeImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const size = 160;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(e.target?.result as string);
          return;
        }
        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function MonochromeEyeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </svg>
  );
}

const MODULE_LABELS: Record<ProfileModuleId, string> = {
  "recent": "Recent",
  "top-artists": "Top artists",
  "top-tracks": "Top tracks",
  "liked-songs": "Liked Songs",
  "pinned-playlists": "Pinned playlists",
  "saved-releases": "Saved Releases",
  "now-playing": "Now Playing",
};

export type ViewedUserProfile = OpenTuneProfileLink & {
  bio?: string | null;
};

interface ProfilePopupModalProps {
  isOpen: boolean;
  viewedProfile?: ViewedUserProfile | null;
  onClose: () => void;
  onNavigateLibrary?: () => void;
  onNavigateReleases?: () => void;
  onNavigatePlaylist?: (playlist: Playlist) => void;
  onNavigateAlbum?: (album: Album) => void;
  onNavigateArtist?: (artist: Artist) => void;
}

function ProfileTopArtistAvatar({
  name,
  fallbackUrl,
  size,
  className,
  iconSize,
}: {
  name: string;
  fallbackUrl?: string;
  size: number;
  className: string;
  iconSize: number;
}) {
  const avatarUrl = useSpotifyArtistAvatar(name, fallbackUrl);
  return (
    <TrackArtwork
      artworkUrl={avatarUrl}
      size={size}
      variant="artist"
      preferProxy
      className={className}
      iconSize={iconSize}
    />
  );
}

export function ProfilePopupModal({
  isOpen,
  viewedProfile = null,
  onClose,
  onNavigateLibrary,
  onNavigateReleases,
  onNavigatePlaylist,
  onNavigateAlbum,
  onNavigateArtist,
}: ProfilePopupModalProps) {
  const { profile: cloudProfile, updateUsername, updateAvatarUrl } = useAuthProfile();
  const { friends, addFriend, removeFriendByTarget, hasFriend } = useFriendsActivity();
  const libraryState = useLibraryState();
  const playerState = usePlayerSelector(
    (s) => ({
      currentTrack: s.currentTrack,
      status: s.status,
      history: s.history,
    }),
    shallowEqual,
  );
  const durablePlayHistory = usePlayHistory();
  const positionSec = usePlayerSessionSelector((s) => s?.positionSec ?? 0);

  const currentTrack = playerState.currentTrack;
  const needsReleaseCover =
    Boolean(currentTrack) && (!currentTrack?.artworkUrl || isVideoThumbnailUrl(currentTrack.artworkUrl));
  const spotifyNowPlayingCover = useSpotifyTrackCover(
    needsReleaseCover ? currentTrack?.title : undefined,
    needsReleaseCover ? currentTrack?.artist : undefined,
    currentTrack?.artworkUrl,
    currentTrack?.album,
  );
  const nowPlayingArtwork =
    (needsReleaseCover ? spotifyNowPlayingCover : currentTrack?.artworkUrl) || currentTrack?.artworkUrl;

  const [layout, setLayout] = useState<ProfileLayoutState>(() => readInitialLayout());
  useEffect(() => {
    const onLayoutSync = () => setLayout(readInitialLayout());
    window.addEventListener("opentune:profile-layout:change", onLayoutSync);
    return () => window.removeEventListener("opentune:profile-layout:change", onLayoutSync);
  }, []);
  const [draggingId, setDraggingId] = useState<ProfileModuleId | null>(null);
  const [dropZone, setDropZone] = useState<"visible" | "hidden" | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftHandle, setDraftHandle] = useState("");
  const [draftBio, setDraftBio] = useState("");
  const [draftAvatar, setDraftAvatar] = useState<string | undefined>(undefined);
  const [copiedShare, setCopiedShare] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [confirmRemoveFriend, setConfirmRemoveFriend] = useState(false);
  const [userStatus, setUserStatus] = useUserStatus();
  const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);
  const [isPickingPinned, setIsPickingPinned] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const pinnedIds = usePinnedPlaylistIds();
  const localPlaylists = useSyncExternalStore(
    subscribeToLocalPlaylists,
    getLocalPlaylistItems,
    getLocalPlaylistItems,
  );
  const statusPickerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setConfirmRemoveFriend(false);
    setIsEditing(false);
    setIsStatusMenuOpen(false);
    setIsPickingPinned(false);
    setPinError(null);
  }, [isOpen, viewedProfile?.handle, viewedProfile?.id]);

  useEffect(() => {
    if (!isStatusMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (statusPickerRef.current && !statusPickerRef.current.contains(e.target as Node)) {
        setIsStatusMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [isStatusMenuOpen]);
  const visibleZoneRef = useRef<HTMLDivElement>(null);
  const hiddenZoneRef = useRef<HTMLDivElement>(null);
  const [dragState, setDragState] = useState<{
    id: ProfileModuleId;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    active: boolean;
  } | null>(null);

  useEffect(() => {
    if (!dragState) return;
    const onMove = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
      const isNowActive = dragState.active || dist > 6;
      setDragState((prev) =>
        prev ? { ...prev, curX: e.clientX, curY: e.clientY, active: isNowActive } : null,
      );
      if (isNowActive) {
        const visRect = visibleZoneRef.current?.getBoundingClientRect();
        const hidRect = hiddenZoneRef.current?.getBoundingClientRect();
        if (visRect && e.clientX >= visRect.left && e.clientX <= visRect.right && e.clientY >= visRect.top && e.clientY <= visRect.bottom) {
          setDropZone("visible");
        } else if (hidRect && e.clientX >= hidRect.left && e.clientX <= hidRect.right && e.clientY >= hidRect.top && e.clientY <= hidRect.bottom) {
          setDropZone("hidden");
        } else {
          setDropZone(null);
        }
      }
    };
    const onUp = (e: PointerEvent) => {
      if (dragState.active) {
        const visEl = visibleZoneRef.current;
        const hidEl = hiddenZoneRef.current;
        const visRect = visEl?.getBoundingClientRect();
        const hidRect = hidEl?.getBoundingClientRect();
        if (visEl && visRect && e.clientX >= visRect.left && e.clientX <= visRect.right && e.clientY >= visRect.top && e.clientY <= visRect.bottom) {
          // Check if pointer is over an existing visible card for exact insert index
          let targetIndex: number | undefined;
          const cards = visEl.querySelectorAll<HTMLElement>("[data-visible-idx]");
          cards.forEach((card) => {
            const r = card.getBoundingClientRect();
            if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
              const parsed = Number(card.dataset.visibleIdx);
              if (Number.isFinite(parsed)) targetIndex = parsed;
            }
          });
          moveModule(dragState.id, "visible", targetIndex);
        } else if (hidRect && e.clientX >= hidRect.left && e.clientX <= hidRect.right && e.clientY >= hidRect.top && e.clientY <= hidRect.bottom) {
          moveModule(dragState.id, "hidden");
        }
      }
      setDragState(null);
      setDraggingId(null);
      setDropZone(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragState]);

  useEffect(() => {
    void getAppSetting<ProfileLayoutState>(LAYOUT_STORAGE_KEY).then((stored) => {
      if (stored && Array.isArray(stored.visible) && Array.isArray(stored.hidden)) {
        setLayout(stored);
      }
    });
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setIsEditing(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isEditing) setIsEditing(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isEditing, onClose]);

  const ytAccount = libraryState.library?.account;
  const isOwnProfile =
    !viewedProfile ||
    (Boolean(cloudProfile?.id) && viewedProfile.id === cloudProfile?.id) ||
    (!viewedProfile.id &&
      Boolean(cloudProfile?.handle) &&
      cloudProfile?.handle?.toLowerCase() === viewedProfile.handle.toLowerCase());

  const livePeerMatch = useMemo(() => {
    if (isOwnProfile || !viewedProfile) return null;
    void friends;
    return friendsListeningService.findPeerOrFriend({
      id: viewedProfile.id,
      handle: viewedProfile.handle,
      username: viewedProfile.username,
    });
  }, [isOwnProfile, viewedProfile, friends]);

  const ownDisplayName =
    layout.displayName?.trim() ||
    cloudProfile?.username ||
    ytAccount?.name ||
    "OpenTune Listener";
  const ownHandle =
    layout.handle?.trim().replace(/^@+/, "") ||
    cloudProfile?.handle ||
    ownDisplayName.toLowerCase().replace(/[^a-z0-9_]/g, "") ||
    "opentune";

  const displayName = isOwnProfile
    ? ownDisplayName
    : livePeerMatch?.username || viewedProfile?.username || viewedProfile?.handle || "OpenTune Listener";
  const handle = isOwnProfile
    ? ownHandle
    : (viewedProfile?.handle || livePeerMatch?.handle || displayName.toLowerCase().replace(/[^a-z0-9_.-]/g, "") || "user")
        .replace(/^@+/, "");
  const targetUserId = isOwnProfile ? cloudProfile?.id : viewedProfile?.id || livePeerMatch?.id;
  const avatarUrl = isOwnProfile
    ? layout.avatarDataUrl || cloudProfile?.avatarUrl || ytAccount?.artworkUrl
    : livePeerMatch?.avatarUrl || viewedProfile?.avatarUrl || undefined;
  const profileBio = isOwnProfile ? layout.bio : viewedProfile?.bio || undefined;
  const initialLetter = displayName.charAt(0).toUpperCase() || "P";
  const rawDiscordTag = isOwnProfile
    ? cloudProfile?.discordHandle || (cloudProfile?.isDiscordConnected ? handle : null)
    : livePeerMatch?.discordHandle || viewedProfile?.discordHandle || null;
  const discordTag = rawDiscordTag ? rawDiscordTag.replace(/#0+$/g, "") : null;

  const isTargetFriend = !isOwnProfile
    ? hasFriend({ id: targetUserId, handle, username: displayName })
    : false;

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  // Recent tracks from synced durable play history + session history + library recentlyPlayed
  const recentTracks = useMemo(() => {
    const combined = [
      ...durablePlayHistory.map((entry) => entry.track),
      ...[...playerState.history].reverse(),
      ...(libraryState.library?.recentlyPlayed ?? []),
    ];
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of combined) {
      if (!t?.id || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= 5) break;
    }
    return out;
  }, [durablePlayHistory, playerState.history, libraryState.library?.recentlyPlayed]);

  // Top artists, top tracks & top liked songs (most listened + liked) computed from synced history + liked pool
  const { topArtists, topTracks, topLikedTracks, totalMinutes } = useMemo(() => {
    const likedList = libraryState.library?.likedSongs ?? [];
    const likedIdSet = new Set(likedList.map((t) => t.id));
    const durableTracks = durablePlayHistory.map((entry) => entry.track);
    const historyPool =
      durableTracks.length > 0
        ? [
            ...durableTracks,
            ...playerState.history.filter((t) => t?.id && !durableTracks.some((d) => d.id === t.id)),
          ]
        : [
            ...playerState.history,
            ...(libraryState.library?.recentlyPlayed ?? []),
          ];
    const pool = [
      ...historyPool,
      ...likedList,
    ];
    const artistCounts = new Map<string, { id?: string; name: string; count: number; artworkUrl?: string }>();
    const trackCounts = new Map<string, { track: Track; count: number }>();
    const historyCounts = new Map<string, number>();
    let totalSec = 0;

    for (const track of historyPool) {
      if (!track?.id) continue;
      historyCounts.set(track.id, (historyCounts.get(track.id) ?? 0) + 1);
    }

    for (const track of pool) {
      if (!track?.id) continue;
      totalSec += track.durationSec ?? 180;
      const existingTrack = trackCounts.get(track.id);
      if (existingTrack) {
        existingTrack.count += 1;
      } else {
        trackCounts.set(track.id, { track, count: 1 });
      }

      const primaryArtist = track.artists?.[0];
      const artistName = primaryArtist?.name?.trim() || (track.artist || "Unknown Artist").split(/[,&]/)[0]?.trim() || "Unknown Artist";
      const key = artistName.toLowerCase();
      const existingArtist = artistCounts.get(key);
      if (existingArtist) {
        existingArtist.count += 1;
        if (!existingArtist.id && primaryArtist?.id) {
          existingArtist.id = primaryArtist.id;
        }
        if (!existingArtist.artworkUrl && track.artworkUrl) {
          existingArtist.artworkUrl = track.artworkUrl;
        }
      } else {
        artistCounts.set(key, {
          id: primaryArtist?.id,
          name: artistName,
          count: 1,
          artworkUrl: track.artworkUrl,
        });
      }
    }

    const sortedArtists = [...artistCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const sortedTracks = [...trackCounts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((entry) => entry.track);

    const sortedLiked = likedList
      .filter((t) => Boolean(t?.id) && likedIdSet.has(t.id))
      .map((track, idx) => ({
        track,
        plays: historyCounts.get(track.id) ?? 0,
        idx,
      }))
      .sort((a, b) => {
        if (b.plays !== a.plays) return b.plays - a.plays;
        return a.idx - b.idx;
      })
      .slice(0, 5)
      .map((entry) => entry.track);

    return {
      topArtists: sortedArtists,
      topTracks: sortedTracks,
      topLikedTracks: sortedLiked,
      totalMinutes: Math.max(1, Math.round(totalSec / 60)),
    };
  }, [durablePlayHistory, playerState.history, libraryState.library?.recentlyPlayed, libraryState.library?.likedSongs]);

  const availablePlaylists = useMemo<Playlist[]>(() => {
    const remote = (libraryState.library?.playlists ?? []).filter(
      (p) =>
        p.id !== "SE" &&
        !p.id.startsWith("MPSP") &&
        p.id !== "LM" &&
        p.id !== "VLLM" &&
        p.kind !== "liked-songs",
    );
    const seen = new Set<string>();
    const out: Playlist[] = [];
    for (const pl of [...localPlaylists, ...remote]) {
      const norm = pl.id.replace(/^VL/, "");
      if (!pl.id || norm === "LM" || pl.kind === "liked-songs" || seen.has(norm)) continue;
      seen.add(norm);
      out.push(pl);
    }
    return out;
  }, [localPlaylists, libraryState.library?.playlists]);

  const playlists = useMemo(() => {
    const out: Playlist[] = [];
    for (const pinnedId of pinnedIds) {
      const norm = pinnedId.replace(/^VL/, "");
      const match = availablePlaylists.find((p) => p.id.replace(/^VL/, "") === norm);
      if (match) out.push(match);
    }
    return out.slice(0, MAX_PINNED_PLAYLISTS);
  }, [pinnedIds, availablePlaylists]);
  const albums = (libraryState.library?.albums ?? []).slice(0, 4);

  const moveModule = (id: ProfileModuleId, target: "visible" | "hidden", targetIndex?: number) => {
    setLayout((prev) => {
      const nextVisible = prev.visible.filter((m) => m !== id);
      const nextHidden = prev.hidden.filter((m) => m !== id);
      if (target === "visible") {
        if (typeof targetIndex === "number" && targetIndex >= 0 && targetIndex <= nextVisible.length) {
          nextVisible.splice(targetIndex, 0, id);
        } else {
          nextVisible.push(id);
        }
      } else {
        nextHidden.push(id);
      }
      const next: ProfileLayoutState = { ...prev, visible: nextVisible, hidden: nextHidden };
      saveLayout(next);
      return next;
    });
  };

  const handleOpenEdit = () => {
    setDraftName(displayName);
    setDraftHandle(handle);
    setDraftBio(layout.bio ?? "");
    setDraftAvatar(avatarUrl);
    setIsEditing(true);
  };

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || file.size > 8 * 1024 * 1024) return;
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setDraftAvatar(dataUrl);
    } catch {}
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = draftName.trim().slice(0, 64) || displayName;
    const cleanHandle = draftHandle.trim().replace(/^@+/, "") || handle;
    const cleanBio = draftBio.trim().slice(0, 300);
    const next: ProfileLayoutState = {
      ...layout,
      displayName: cleanName,
      handle: cleanHandle,
      bio: cleanBio || undefined,
      avatarDataUrl: draftAvatar,
    };
    setLayout(next);
    saveLayout(next);
    setIsEditing(false);
    if (cloudProfile) {
      try {
        if (cleanName !== cloudProfile.username) await updateUsername(cleanName);
        if (draftAvatar && draftAvatar !== cloudProfile.avatarUrl) await updateAvatarUrl(draftAvatar);
      } catch {}
    }
  };

  const handleCopyText = (text: string) => {
    try {
      void navigator.clipboard?.writeText(text);
    } catch {}
    setCopiedShare(true);
    window.setTimeout(() => setCopiedShare(false), 2000);
  };

  const handleShareProfile = () => {
    const link = buildOpenTuneProfileLink({
      id: targetUserId,
      handle,
      username: displayName,
      discordHandle: discordTag || undefined,
      avatarUrl: avatarUrl || undefined,
    });
    handleCopyText(link);
  };

  const handleCopyDiscordHandle = () => {
    if (!discordTag) return;
    handleCopyText(discordTag.replace(/^@+/, ""));
  };

  const renderModuleCard = (id: ProfileModuleId, zone: "visible" | "hidden", idx: number) => {
    const isVisible = zone === "visible";
    const isBeingDragged = dragState?.active && dragState.id === id;

    return (
      <div
        key={id}
        data-visible-idx={isVisible ? idx : undefined}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button, a, input, textarea")) return;
          setDraggingId(id);
          setDragState({
            id,
            startX: e.clientX,
            startY: e.clientY,
            curX: e.clientX,
            curY: e.clientY,
            active: false,
          });
        }}
        className={cn(
          "group/mod relative flex flex-col gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4 transition-all select-none cursor-grab active:cursor-grabbing hover:border-white/15 hover:bg-white/[0.05]",
          (isBeingDragged || draggingId === id && dragState?.active) && "opacity-40 scale-[0.98]",
        )}
      >
        <button
          type="button"
          onClick={() => moveModule(id, isVisible ? "hidden" : "visible")}
          className="absolute top-3 right-3 z-10 inline-flex min-w-[3rem] items-center justify-center whitespace-nowrap rounded-full border border-white/10 bg-[#1e1e22] px-2.5 py-0.5 text-[10px] font-semibold text-zinc-200 opacity-0 transition-opacity group-hover/mod:opacity-100 focus-visible:opacity-100 hover:bg-white/15 hover:text-white cursor-pointer"
          title={isVisible ? "Move back to Hidden" : "Show on profile"}
        >
          {isVisible ? "Hide" : "Show"}
        </button>

        {id === "recent" && (
          <>
            <div className="truncate pr-20 text-xs font-semibold text-foreground">Recent</div>
            {recentTracks.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">No recent tracks played yet.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {recentTracks.map((t, i) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void playerController.loadTrack(t)}
                    title={`Play ${t.title}`}
                    className="group/item flex w-full items-center justify-between gap-3 rounded-xl px-1.5 py-1.5 text-left transition-colors hover:bg-white/[0.07] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="relative size-9 shrink-0 overflow-hidden rounded-lg">
                        <TrackArtwork
                          artworkUrl={t.artworkUrl}
                          resolveReleaseFor={t}
                          size={36}
                          preferProxy
                          className="size-9 rounded-lg"
                          iconSize={15}
                        />
                        <span className="absolute inset-0 grid place-items-center bg-black/55 opacity-0 transition-opacity group-hover/item:opacity-100">
                          <PlayActiveIcon size={14} className="text-white" />
                        </span>
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-[13px] font-medium text-foreground group-hover/item:text-primary transition-colors">{t.title}</span>
                        <span className="truncate text-xs text-muted-foreground">{t.artist}</span>
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {i === 0 ? "recent" : `${i + 1}h`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {id === "top-artists" && (
          <>
            <div className="flex min-w-0 items-baseline gap-1.5 pr-20">
              <span className="truncate text-xs font-semibold text-foreground">Top artists</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">Month</span>
            </div>
            {topArtists.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">Listen to music to build your top artists.</p>
            ) : (
              <div className="flex items-center justify-between gap-3.5">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  {topArtists.map((artist, i) => (
                    <button
                      key={artist.name}
                      type="button"
                      onClick={() => {
                        onNavigateArtist?.({
                          id: artist.id || "",
                          name: artist.name,
                          artworkUrl: artist.artworkUrl,
                        });
                        onClose();
                      }}
                      title={`Open ${artist.name}`}
                      className="group/artist flex w-full items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-white/[0.07] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="w-3.5 text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                      <ProfileTopArtistAvatar
                        name={artist.name}
                        fallbackUrl={artist.artworkUrl}
                        size={28}
                        className="size-7 rounded-full shrink-0"
                        iconSize={13}
                      />
                      <span className="truncate text-[13px] font-medium text-foreground group-hover/artist:text-primary transition-colors">
                        {artist.name}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 shrink-0">
                  {topArtists.slice(0, 4).map((artist) => (
                    <button
                      key={`art-${artist.name}`}
                      type="button"
                      onClick={() => {
                        onNavigateArtist?.({
                          id: artist.id || "",
                          name: artist.name,
                          artworkUrl: artist.artworkUrl,
                        });
                        onClose();
                      }}
                      title={`Open ${artist.name}`}
                      className="rounded-full transition-transform hover:scale-105 active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ProfileTopArtistAvatar
                        name={artist.name}
                        fallbackUrl={artist.artworkUrl}
                        size={48}
                        className="size-12 rounded-full"
                        iconSize={18}
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {id === "top-tracks" && (
          <>
            <div className="flex min-w-0 items-center justify-between gap-2 pr-20">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">Top tracks</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">Month</span>
              </div>
              <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-foreground tabular-nums">{totalMinutes} Min</span>
            </div>
            {topTracks.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">No listening history yet.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {topTracks.map((t, i) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void playerController.loadTrack(t)}
                    title={`Play ${t.title}`}
                    className="group/item flex w-full items-center gap-3 rounded-xl px-1.5 py-1.5 text-left transition-colors hover:bg-white/[0.07] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="w-3.5 text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="relative size-9 shrink-0 overflow-hidden rounded-lg">
                      <TrackArtwork
                        artworkUrl={t.artworkUrl}
                        resolveReleaseFor={t}
                        size={36}
                        preferProxy
                        className="size-9 rounded-lg"
                        iconSize={15}
                      />
                      <span className="absolute inset-0 grid place-items-center bg-black/55 opacity-0 transition-opacity group-hover/item:opacity-100">
                        <PlayActiveIcon size={14} className="text-white" />
                      </span>
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium text-foreground group-hover/item:text-primary transition-colors">{t.title}</span>
                      <span className="truncate text-xs text-muted-foreground">{t.artist}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {id === "liked-songs" && (
          <>
            <div className="flex min-w-0 items-center justify-between gap-2 pr-20">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="grid size-4 shrink-0 place-items-center rounded bg-[radial-gradient(circle_at_25%_20%,#ef4444_0%,#991b1b_65%,#450a0a_100%)] text-white">
                  <HeartActiveIcon size={9} />
                </span>
                <span className="truncate text-xs font-semibold text-foreground">Liked Songs</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">Most played</span>
              </div>
              <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-foreground tabular-nums">
                {libraryState.library?.likedSongs?.length ?? 0}
              </span>
            </div>
            {topLikedTracks.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">No liked songs yet.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {topLikedTracks.map((t, i) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void playerController.loadTrack(t)}
                    title={`Play ${t.title}`}
                    className="group/item flex w-full items-center gap-3 rounded-xl px-1.5 py-1.5 text-left transition-colors hover:bg-white/[0.07] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="w-3.5 text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="relative size-9 shrink-0 overflow-hidden rounded-lg">
                      <TrackArtwork
                        artworkUrl={t.artworkUrl}
                        resolveReleaseFor={t}
                        size={36}
                        preferProxy
                        className="size-9 rounded-lg"
                        iconSize={15}
                      />
                      <span className="absolute inset-0 grid place-items-center bg-black/55 opacity-0 transition-opacity group-hover/item:opacity-100">
                        <PlayActiveIcon size={14} className="text-white" />
                      </span>
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium text-foreground group-hover/item:text-primary transition-colors">{t.title}</span>
                      <span className="truncate text-xs text-muted-foreground">{t.artist}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {id === "pinned-playlists" && (
          <>
            <div className="flex min-w-0 items-center justify-between gap-2 pr-20">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">Pinned playlists</span>
                {playlists.length > 0 && (
                  <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {playlists.length}/{MAX_PINNED_PLAYLISTS}
                  </span>
                )}
              </div>
              {playlists.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPinError(null);
                    setIsPickingPinned(true);
                  }}
                  className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[10px] font-semibold text-zinc-200 hover:bg-white/[0.12] hover:text-white transition cursor-pointer"
                >
                  Edit
                </button>
              )}
            </div>
            {playlists.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                {playlists.map((pl) => (
                  <div
                    key={pl.id}
                    className="group/pin relative flex items-center gap-2 rounded-xl bg-white/[0.04] p-1.5 hover:bg-white/[0.08] transition"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onNavigatePlaylist?.(pl);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                    >
                      <PlaylistArtwork playlist={pl} size={32} className="size-8 rounded-lg shrink-0" iconSize={14} />
                      <span className="truncate text-xs font-medium text-foreground">{pl.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        unpinPlaylist(pl.id);
                      }}
                      aria-label={`Unpin ${pl.title}`}
                      title="Unpin playlist"
                      className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 transition group-hover/pin:opacity-100 hover:bg-white/15 hover:text-white cursor-pointer"
                    >
                      <CloseIcon size={11} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/[0.06] text-muted-foreground">
                    <PlaylistIcon size={15} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <strong className="text-xs font-semibold text-foreground">No pinned playlists</strong>
                    <span className="truncate text-[10px] text-muted-foreground">Pin up to four playlists</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPinError(null);
                    setIsPickingPinned(true);
                  }}
                  className="shrink-0 rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90 cursor-pointer"
                >
                  Pin playlists
                </button>
              </div>
            )}
          </>
        )}

        {id === "saved-releases" && (
          <>
            <div className="truncate pr-20 text-xs font-semibold text-foreground">Saved Releases</div>
            {albums.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                {albums.map((alb) => (
                  <button
                    key={alb.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateAlbum?.(alb);
                    }}
                    className="flex items-center gap-2 rounded-xl bg-white/[0.04] p-1.5 text-left hover:bg-white/[0.08] transition cursor-pointer"
                  >
                    <TrackArtwork artworkUrl={alb.artworkUrl} size={32} variant="album" className="size-8 rounded-lg shrink-0" iconSize={14} />
                    <span className="truncate text-[11px] font-medium text-foreground">{alb.title}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/[0.06] text-muted-foreground">
                    <MusicNoteIcon size={15} />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <strong className="text-xs font-semibold text-foreground">No releases picked</strong>
                    <span className="truncate text-[10px] text-muted-foreground">Pick up to four releases from your library</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    (onNavigateReleases ?? onNavigateLibrary)?.();
                  }}
                  className="shrink-0 rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90 cursor-pointer"
                >
                  Pick releases
                </button>
              </div>
            )}
          </>
        )}

        {id === "now-playing" && (() => {
          const track = currentTrack;
          const dur = track?.durationSec || 0;
          const pct = dur > 0 ? Math.min(100, Math.round((positionSec / dur) * 100)) : 0;
          return (
            <div className="flex flex-col gap-2.5">
              <div className="flex min-w-0 items-center justify-between gap-3 pr-20">
                <div className="flex min-w-0 items-center gap-2.5">
                  <TrackArtwork
                    artworkUrl={nowPlayingArtwork}
                    size={40}
                    preferProxy
                    className="size-10 rounded-lg shrink-0"
                    iconSize={16}
                  />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {track?.title || "Nothing playing"}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {track?.artist || "OpenTune"}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground transition-opacity group-hover/mod:opacity-0">
                  {playerState.status === "playing" ? "Playing" : "Paused"}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[10px] tabular-nums text-muted-foreground">
                <span>{formatDuration(positionSec)}</span>
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                  <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
                <span>{formatDuration(dur)}</span>
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Profile"
        >
          {isEditing ? (
            <motion.form
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => void handleSaveEdit(e)}
              className="flex w-full max-w-md flex-col gap-4 rounded-3xl border border-white/10 bg-[#141416] p-5 text-foreground shadow-2xl"
            >
              {/* Avatar picker row */}
              <div className="flex items-center gap-4 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
                {draftAvatar && !avatarFailed ? (
                  <img
                    src={draftAvatar}
                    alt={draftName}
                    className="size-14 rounded-2xl object-cover ring-1 ring-white/10"
                  />
                ) : (
                  <div className="grid size-14 place-items-center rounded-2xl bg-white/[0.08] text-xl font-bold text-foreground ring-1 ring-white/10">
                    {(draftName.trim().charAt(0) || initialLetter).toUpperCase()}
                  </div>
                )}
                <div className="flex flex-col gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleAvatarSelected(e)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.07] px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.12] transition cursor-pointer"
                  >
                    <span>Change avatar</span>
                  </button>
                  <span className="text-[11px] text-muted-foreground">Up to 8 MB</span>
                </div>
              </div>

              {/* About card */}
              <div className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
                <h3 className="text-sm font-bold text-foreground">About</h3>

                <div className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>Display name</span>
                    <span className="tabular-nums">{draftName.length}/64</span>
                  </div>
                  <input
                    type="text"
                    maxLength={64}
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="bg-transparent text-xs font-semibold text-foreground outline-none"
                  />
                </div>

                <div className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-2.5">
                  <span className="text-[11px] text-muted-foreground">Username</span>
                  <div className="flex items-center gap-1 text-xs font-semibold text-foreground">
                    <span className="text-muted-foreground">@</span>
                    <input
                      type="text"
                      maxLength={32}
                      value={draftHandle}
                      onChange={(e) => setDraftHandle(e.target.value.replace(/^@+/, ""))}
                      className="w-full bg-transparent outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>About me</span>
                    <span className="tabular-nums">{draftBio.length}/300</span>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={300}
                    value={draftBio}
                    onChange={(e) => setDraftBio(e.target.value)}
                    placeholder="No bio yet"
                    className="resize-none bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
                  />
                </div>
              </div>

              {/* Integrations card */}
              {discordTag && (
                <div className="flex flex-col gap-2.5 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
                  <h3 className="text-sm font-bold text-foreground">Integrations</h3>
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <span className="grid size-8 place-items-center rounded-lg bg-white/[0.06]">
                        <DiscordIcon size={15} className="text-foreground" />
                      </span>
                      <div className="flex flex-col">
                        <span className="text-xs font-semibold text-foreground">
                          @{discordTag.replace(/^@+/, "")}
                        </span>
                        <span className="text-[10px] text-muted-foreground">Connected</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Footer buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="rounded-xl border border-white/10 bg-white/[0.06] py-2.5 text-xs font-semibold text-foreground hover:bg-white/[0.1] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-primary py-2.5 text-xs font-semibold text-primary-foreground hover:opacity-90 transition cursor-pointer"
                >
                  Save
                </button>
              </div>
            </motion.form>
          ) : (
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#141416] text-foreground shadow-2xl"
            >
              {copiedShare && (
                <div className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#1b1b1f] px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-lg">
                  <CheckIcon size={13} className="text-emerald-400" />
                  <span>Copied</span>
                </div>
              )}

              {isPickingPinned && (
                <div
                  className="absolute inset-0 z-50 flex flex-col bg-[#141416]/98 backdrop-blur-md p-6"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
                    <div className="flex flex-col">
                      <h3 className="text-base font-bold text-foreground">Pin playlists</h3>
                      <span className="text-xs text-muted-foreground">
                        Select up to {MAX_PINNED_PLAYLISTS} playlists to feature on your profile ({pinnedIds.length}/{MAX_PINNED_PLAYLISTS})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsPickingPinned(false)}
                      className="rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 transition cursor-pointer"
                    >
                      Done
                    </button>
                  </div>

                  {pinError && (
                    <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      {pinError}
                    </div>
                  )}

                  <div className="mt-4 flex-1 overflow-y-auto space-y-1.5 pr-1">
                    {availablePlaylists.length === 0 ? (
                      <div className="py-12 text-center text-xs text-muted-foreground">
                        Create or save a playlist first to pin it here.
                      </div>
                    ) : (
                      availablePlaylists.map((pl) => {
                        const norm = pl.id.replace(/^VL/, "");
                        const isPinned = pinnedIds.some((id) => id.replace(/^VL/, "") === norm);
                        const atLimit = pinnedIds.length >= MAX_PINNED_PLAYLISTS && !isPinned;
                        return (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => {
                              const res = togglePinPlaylist(pl.id);
                              if (res.limitReached) {
                                setPinError(`You can only pin up to ${MAX_PINNED_PLAYLISTS} playlists. Unpin one first.`);
                              } else {
                                setPinError(null);
                              }
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition cursor-pointer",
                              isPinned
                                ? "border-primary/40 bg-primary/10"
                                : atLimit
                                  ? "border-white/[0.05] bg-white/[0.02] opacity-60 hover:opacity-90"
                                  : "border-white/[0.06] bg-white/[0.03] hover:bg-white/[0.07]",
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <PlaylistArtwork
                                playlist={pl}
                                size={40}
                                className="size-10 rounded-lg shrink-0"
                                iconSize={16}
                              />
                              <div className="flex min-w-0 flex-col">
                                <span className="truncate text-sm font-semibold text-foreground">
                                  {pl.title}
                                </span>
                                <span className="truncate text-xs text-muted-foreground">
                                  {pl.owner || "Playlist"}
                                </span>
                              </div>
                            </div>
                            <span
                              className={cn(
                                "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold",
                                isPinned
                                  ? "bg-primary text-primary-foreground"
                                  : "border border-white/10 bg-white/[0.06] text-zinc-200",
                              )}
                            >
                              {isPinned && <CheckIcon size={12} />}
                              <span>{isPinned ? "Pinned" : "Pin"}</span>
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Header */}
              <div className="relative flex flex-wrap items-start justify-between gap-3 md:gap-4 border-b border-white/[0.06] bg-white/[0.02] px-4 py-4 md:px-6 md:py-5">
                <div className="flex items-center gap-3.5 md:gap-4 min-w-0 pr-8 md:pr-0">
                  <div ref={statusPickerRef} className="relative shrink-0">
                    {isOwnProfile ? (
                      <button
                        type="button"
                        onClick={() => setIsStatusMenuOpen((open) => !open)}
                        title="Change online status"
                        aria-label="Change online status"
                        className="relative block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer group/avatar"
                      >
                        {avatarUrl && !avatarFailed ? (
                          <img
                            src={avatarUrl}
                            alt={displayName}
                            referrerPolicy="no-referrer"
                            onError={() => setAvatarFailed(true)}
                            className="size-16 rounded-2xl object-cover ring-1 ring-white/10 transition group-hover/avatar:brightness-90"
                          />
                        ) : (
                          <div className="grid size-16 place-items-center rounded-2xl bg-white/[0.08] text-2xl font-bold text-foreground ring-1 ring-white/10">
                            {initialLetter}
                          </div>
                        )}
                        <UserStatusBadge
                          status={userStatus}
                          size={18}
                          cutoutColor="#141416"
                          className="absolute -bottom-1 -right-1 shadow-md"
                        />
                      </button>
                    ) : (
                      <>
                        {avatarUrl && !avatarFailed ? (
                          <img
                            src={avatarUrl}
                            alt={displayName}
                            referrerPolicy="no-referrer"
                            onError={() => setAvatarFailed(true)}
                            className="size-16 rounded-2xl object-cover ring-1 ring-white/10"
                          />
                        ) : (
                          <div className="grid size-16 place-items-center rounded-2xl bg-white/[0.08] text-2xl font-bold text-foreground ring-1 ring-white/10">
                            {initialLetter}
                          </div>
                        )}
                        <UserStatusBadge
                          status={livePeerMatch?.isOnline ? (livePeerMatch.status ?? "online") : "invisible"}
                          size={18}
                          cutoutColor="#141416"
                          className="absolute -bottom-1 -right-1 shadow-md"
                        />
                      </>
                    )}

                    {isOwnProfile && isStatusMenuOpen && (
                      <div className="absolute left-0 top-full z-40 mt-2">
                        <UserStatusMenu
                          value={userStatus}
                          onChange={(next) => setUserStatus(next)}
                          onClose={() => setIsStatusMenuOpen(false)}
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="truncate text-2xl font-bold tracking-tight text-foreground">
                        {displayName}
                      </h2>
                      {isOwnProfile && (
                        <button
                          type="button"
                          onClick={() => setIsStatusMenuOpen((open) => !open)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.1] hover:text-white transition cursor-pointer"
                          title="Change online status"
                        >
                          <UserStatusBadge status={userStatus} size={11} cutoutColor="#1b1b1f" />
                          <span>
                            {(USER_STATUS_OPTIONS.find((item) => item.value === userStatus) ?? USER_STATUS_OPTIONS[0]).label}
                          </span>
                        </button>
                      )}
                    </div>
                    <span className="truncate text-xs text-muted-foreground">@{handle}</span>
                    {profileBio && (
                      <span className="mt-1 line-clamp-1 text-xs text-zinc-400">{profileBio}</span>
                    )}
                  </div>
                </div>

                <div className="flex w-full flex-wrap items-center gap-2 md:w-auto md:flex-col md:items-end">
                  <div className="flex flex-wrap items-center gap-2">
                    {discordTag && (
                      <button
                        type="button"
                        onClick={handleCopyDiscordHandle}
                        title="Click to copy Discord handle"
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-white/[0.12] transition cursor-pointer"
                      >
                        <DiscordIcon size={13} className="text-foreground" />
                        <span>@{discordTag.replace(/^@+/, "")}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleShareProfile}
                      title="Copy OpenTune profile link"
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.1] transition cursor-pointer"
                    >
                      <ShareIcon size={13} />
                      <span>Share</span>
                    </button>

                    <button
                      type="button"
                      onClick={onClose}
                      aria-label="Close profile"
                      className="absolute right-3 top-3 md:static grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-white/10 hover:text-foreground transition cursor-pointer"
                    >
                      <CloseIcon size={16} />
                    </button>
                  </div>

                  {isOwnProfile ? (
                    <button
                      type="button"
                      onClick={handleOpenEdit}
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.1] transition cursor-pointer"
                    >
                      <PencilIcon size={13} />
                      <span>Edit profile</span>
                    </button>
                  ) : !isTargetFriend ? (
                    <button
                      type="button"
                      onClick={() => {
                        addFriend(displayName, avatarUrl || undefined, {
                          id: targetUserId,
                          handle,
                          discordHandle: discordTag || undefined,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 transition cursor-pointer"
                    >
                      <UserPlusIcon size={13} />
                      <span>Add friend</span>
                    </button>
                  ) : confirmRemoveFriend ? (
                    <div className="flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs">
                      <span className="text-red-200 font-medium pl-1">Remove @{handle}?</span>
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveFriend(false)}
                        className="rounded-full px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/10 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          removeFriendByTarget({
                            id: targetUserId,
                            handle,
                            username: displayName,
                          });
                          setConfirmRemoveFriend(false);
                        }}
                        className="rounded-full bg-red-500/85 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-red-500 cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveFriend(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-3.5 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 transition cursor-pointer"
                    >
                      <span>Remove friend</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Modules Body */}
              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {!isOwnProfile ? (
                  <div className="flex flex-col gap-4">
                    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
                      <div className="flex items-center justify-between gap-2 mb-3">
                        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          {livePeerMatch?.isPlaying ? "Listening right now" : livePeerMatch?.isOnline ? "Online on OpenTune" : "OpenTune Profile"}
                        </span>
                        {livePeerMatch?.isOnline && (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                            <span className="size-2 rounded-full bg-emerald-400" />
                            Live
                          </span>
                        )}
                      </div>

                      {livePeerMatch?.track ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (livePeerMatch.track?.id) {
                              void playerController.playTrackById(livePeerMatch.track.id);
                              onClose();
                            }
                          }}
                          className="group flex w-full items-center gap-3.5 rounded-xl bg-white/[0.04] p-3 text-left transition hover:bg-white/[0.08] cursor-pointer"
                        >
                          <TrackArtwork
                            artworkUrl={livePeerMatch.track.artworkUrl}
                            size={52}
                            className="size-13 rounded-xl object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-foreground group-hover:text-primary transition-colors">
                              {livePeerMatch.track.title}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {livePeerMatch.track.artist}
                            </p>
                          </div>
                          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                            <PlayIcon size={14} />
                          </span>
                        </button>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {isTargetFriend
                            ? `@${handle} is in your friends list. Live listening activity appears here when they play music on OpenTune.`
                            : `Add @${handle} as a friend to see what they're listening to on OpenTune.`}
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                {/* Visible Profile Drop Zone */}
                <div
                  ref={visibleZoneRef}
                  className={cn(
                    "min-h-24 rounded-2xl transition-colors",
                    layout.visible.length === 0
                      ? "flex items-center justify-center border border-dashed border-white/10 px-4 py-8 text-center"
                      : "grid grid-cols-1 gap-3 md:grid-cols-2 p-2 -m-2",
                    dropZone === "visible" && "border border-dashed border-primary/70 bg-primary/10",
                  )}
                >
                  {layout.visible.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Drag a module up from Hidden to show it on your profile
                    </p>
                  ) : (
                    layout.visible.map((id, idx) => renderModuleCard(id, "visible", idx))
                  )}
                </div>

                {/* Hidden Section */}
                <div
                  ref={hiddenZoneRef}
                  className={cn(
                    "flex flex-col gap-3 rounded-2xl pt-2 transition-colors",
                    dropZone === "hidden" && "bg-white/[0.03] ring-1 ring-white/15",
                  )}
                >
                  <div className="flex items-center justify-between px-1 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-muted-foreground">
                      <MonochromeEyeIcon size={14} />
                      <span>Hidden</span>
                    </span>
                    <span className="text-[11px] text-muted-foreground">Only you can see these</span>
                  </div>

                  {layout.hidden.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-white/10 py-6 text-center text-xs text-muted-foreground">
                      All modules are currently shown on your profile.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {layout.hidden.map((id, idx) => renderModuleCard(id, "hidden", idx))}
                    </div>
                  )}
                </div>
                  </>
                )}
              </div>
            </motion.div>
          )}
        </motion.div>
      )}
      {dragState?.active && (
        <div
          className="pointer-events-none fixed z-[200] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-primary/50 bg-[#1a1a1e]/95 px-4 py-2 text-xs font-semibold text-foreground shadow-2xl backdrop-blur-md"
          style={{ left: dragState.curX, top: dragState.curY }}
        >
          {MODULE_LABELS[dragState.id]}
        </div>
      )}
    </AnimatePresence>
  );
}
