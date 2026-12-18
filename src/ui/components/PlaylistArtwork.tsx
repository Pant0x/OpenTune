import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import playlistPlaceholder from "../../../assets/img/playlistplaceholder.svg";
import type { Playlist, Track } from "../../datasource/types";
import {
  getLocalPlaylist,
  getLocalPlaylistTrackPage,
  getLocalTracksForPlaylist,
  isLocalPlaylist,
  localPlaylistToPlaylist,
  subscribeToLocalPlaylists,
} from "../../player/localPlaylists";
import {
  getCustomPlaylistArtwork,
  PLAYLIST_ARTWORK_CHANGED_EVENT,
  type PlaylistArtworkChangeDetail,
} from "../../player/playlistArtwork";
import { HeartActiveIcon } from "@/ui/icons";
import { TrackArtwork } from "./TrackArtwork";

// Red (Liked), Grey (History), and Teal/Green (On this device) quadrant fills for <4-track grids.
const EMPTY_QUADRANT_STYLES = [
  "bg-[radial-gradient(circle_at_25%_20%,#ef4444_0%,#991b1b_52%,#450a0a_100%)]",
  "bg-[radial-gradient(circle_at_30%_25%,#52525b_0%,#27272a_55%,#141417_100%)]",
  "bg-[radial-gradient(circle_at_75%_25%,#147872_0%,#123f49_52%,#0c1f29_100%)]",
];

function isCustomPlaylistArtworkUrl(url?: string | null): url is string {
  if (!url?.trim()) return false;
  if (url === playlistPlaceholder) return false;
  if (url.endsWith("playlistplaceholder.svg") || url.includes("playlistplaceholder")) return false;
  if (url.startsWith("data:image/svg+xml")) return false;
  if (url.startsWith("dynamic:")) return false;
  return true;
}

interface PlaylistArtworkProps {
  playlist: Playlist;
  /** Optional loaded tracks (e.g. from PlaylistView) to avoid re-scanning local folders. */
  tracks?: Track[];
  size?: number;
  iconSize?: number;
  preferProxy?: boolean;
  className?: string;
}

/**
 * Renders playlist artwork:
 * 1. Custom cover art if set.
 * 2. Empty vinyl disc icon (`playlistplaceholder.svg`) if empty and no custom cover.
 * 3. 2x2 collage grid of the first 4 tracks; when fewer than 4 tracks exist, fills the
 *    remaining quadrants with the sidebar Liked (red), History (grey), and On this device
 *    (green) gradients.
 */
export function PlaylistArtwork({
  playlist,
  tracks: externalTracks,
  size = 176,
  iconSize = 20,
  preferProxy = false,
  className,
}: PlaylistArtworkProps) {
  const localRev = useSyncExternalStore(
    (cb) => subscribeToLocalPlaylists(cb),
    () => {
      const stored = getLocalTracksForPlaylist(playlist);
      const localRecord = isLocalPlaylist(playlist) ? getLocalPlaylist(playlist.id) : null;
      return `${stored.length}:${stored.slice(0, 4).map((t) => `${t.id}:${t.artworkUrl ?? ""}`).join("|")}:${localRecord?.artworkPath ?? ""}:${localRecord?.paths.join("|") ?? ""}:${localRecord?.excludedPaths?.length ?? 0}`;
    },
    () => "",
  );

  const [customOverride, setCustomOverride] = useState<string | null>(() =>
    getCustomPlaylistArtwork(playlist.id),
  );
  const [scannedTracks, setScannedTracks] = useState<Track[]>([]);

  useEffect(() => {
    setCustomOverride(getCustomPlaylistArtwork(playlist.id));
  }, [playlist.id, localRev]);

  useEffect(() => {
    const handleArtworkChanged = (event: Event) => {
      const customEvent = event as CustomEvent<PlaylistArtworkChangeDetail>;
      if (customEvent.detail?.playlistId === playlist.id) {
        setCustomOverride(customEvent.detail.artworkUrl);
      }
    };
    window.addEventListener(PLAYLIST_ARTWORK_CHANGED_EVENT, handleArtworkChanged);
    return () => window.removeEventListener(PLAYLIST_ARTWORK_CHANGED_EVENT, handleArtworkChanged);
  }, [playlist.id]);

  const isLocal = isLocalPlaylist(playlist);

  useEffect(() => {
    if (externalTracks !== undefined || !isLocal) {
      setScannedTracks([]);
      return;
    }
    const localRecord = getLocalPlaylist(playlist.id);
    if (!localRecord || localRecord.paths.length === 0) {
      setScannedTracks([]);
      return;
    }
    let active = true;
    void getLocalPlaylistTrackPage(localPlaylistToPlaylist(localRecord))
      .then((page) => {
        if (active) setScannedTracks(page.tracks.slice(0, 4));
      })
      .catch(() => {
        if (active) setScannedTracks([]);
      });
    return () => {
      active = false;
    };
  }, [externalTracks, isLocal, playlist.id, localRev]);

  const customCoverUrl = useMemo(() => {
    if (isCustomPlaylistArtworkUrl(customOverride)) return customOverride;
    if (isCustomPlaylistArtworkUrl(playlist.artworkUrl)) return playlist.artworkUrl;
    return null;
  }, [customOverride, playlist.artworkUrl]);

  const gridTracks = useMemo(() => {
    if (externalTracks !== undefined) return externalTracks.slice(0, 4);
    if (isLocal) {
      const stored = getLocalTracksForPlaylist(playlist);
      if (scannedTracks.length > 0 || stored.length > 0) {
        const seen = new Set<string>();
        const combined: Track[] = [];
        for (const t of [...stored, ...scannedTracks]) {
          const key = t.localPath ?? t.id;
          if (seen.has(key)) continue;
          seen.add(key);
          combined.push(t);
          if (combined.length === 4) break;
        }
        return combined;
      }
    }
    return [];
  }, [externalTracks, isLocal, playlist, scannedTracks, localRev]);

  // 0. Liked Songs always uses the red heart badge (matching the sidebar)
  if (playlist.id === "LM" || playlist.id === "VLLM" || playlist.kind === "liked-songs") {
    return (
      <div
        className={cn(
          "flex size-full items-center justify-center bg-[radial-gradient(circle_at_25%_20%,#ef4444_0%,#991b1b_55%,#450a0a_100%)] text-white select-none",
          className,
        )}
      >
        <HeartActiveIcon size={Math.max(14, Math.round(iconSize * 0.95))} />
      </div>
    );
  }

  // 1. Custom cover art takes priority
  if (customCoverUrl) {
    return (
      <TrackArtwork
        artworkUrl={customCoverUrl}
        size={size}
        variant="playlist"
        preferProxy={preferProxy}
        className={cn("size-full object-cover", className)}
        iconSize={iconSize}
      />
    );
  }

  // 2. Empty playlist -> exact vinyl disc placeholder icon
  if (gridTracks.length === 0) {
    return (
      <img
        src={playlistPlaceholder}
        alt=""
        loading="lazy"
        decoding="async"
        className={cn("size-full object-cover select-none", className)}
      />
    );
  }

  // 3. Populated playlist (1..4+ tracks) -> 2x2 collage grid with Red/Grey/Green fallback fills
  const tileSize = Math.max(40, Math.ceil(size / 2));
  const smallIconSize = Math.max(10, Math.round(iconSize * 0.5));

  return (
    <div
      className={cn(
        "grid size-full grid-cols-2 grid-rows-2 overflow-hidden bg-neutral-900 select-none",
        className,
      )}
    >
      {[0, 1, 2, 3].map((slotIndex) => {
        const track = gridTracks[slotIndex];
        if (track) {
          return (
            <TrackArtwork
              key={track.playlistItemId ?? `${track.id}:${slotIndex}`}
              artworkUrl={track.artworkUrl}
              resolveReleaseFor={track}
              size={tileSize}
              variant="album"
              preferProxy={preferProxy}
              loading="eager"
              className={cn("size-full object-cover", EMPTY_QUADRANT_STYLES[slotIndex % 3])}
              iconSize={smallIconSize}
            />
          );
        }
        const emptyIdx = slotIndex - gridTracks.length;
        const fillClass = EMPTY_QUADRANT_STYLES[emptyIdx % EMPTY_QUADRANT_STYLES.length];
        return <span key={`empty-${slotIndex}`} className={cn("block size-full", fillClass)} />;
      })}
    </div>
  );
}
