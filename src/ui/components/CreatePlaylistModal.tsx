import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { cn } from "@/lib/utils";
import {
  CheckIcon,
  CloseIcon,
  FolderOpenIcon,
  ImageIcon,
  LinkIcon,
  MusicNoteIcon,
  PlusIcon,
  SearchIcon,
} from "@/ui/icons";
import type { Album, Playlist, Track } from "../../datasource/types";
import { libraryController, searchController, useLibraryState } from "../../player/playerStore";
import { useOfflineState } from "../../player/offlineStore";
import { usePlayHistory } from "../../player/playHistory";
import {
  addLocalPlaylistPath,
  addTracksToLocalPlaylist,
  createLocalPlaylist,
  LOCAL_IMAGE_PREFIX,
  localPlaylistToPlaylist,
  writeLocalPlaylists,
  getLocalPlaylists,
  readLocalPlaylistTracks,
  writeLocalPlaylistTracks,
} from "../../player/localPlaylists";
import { setCustomPlaylistArtwork } from "../../player/playlistArtwork";
import { isGuestRestricted, promptAccountSignIn } from "../../lib/guestMode";
import { TrackArtwork } from "./TrackArtwork";
import { detectImportSource, importPlaylistFromUrl } from "../../player/playlistTransfer";
import { matchSpotifyTracksToYouTube } from "../../services/SpotifyToYouTubeMatcher";

const AUDIO_EXTENSIONS = ["mp3", "flac", "m4a", "ogg", "opus", "wav", "aac", "wma"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/**
 * Spotify-style auto cover: a 2x2 mosaic of the first four track artworks,
 * returned as a data URL. Falls back to null when images cannot be drawn
 * (e.g. CORS-blocked hosts) so the caller can keep the playlist artwork.
 */
async function buildMosaicCover(urls: Array<string | undefined>): Promise<string | null> {
  const usable = urls.filter((u): u is string => Boolean(u && /^https?:/i.test(u))).slice(0, 4);
  if (usable.length === 0) return null;
  try {
    const size = 512;
    const half = size / 2;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const images = await Promise.all(
      usable.map(
        (url) =>
          new Promise<HTMLImageElement | null>((resolve) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = url;
            window.setTimeout(() => resolve(null), 8000);
          }),
      ),
    );
    if (images.every((img) => !img)) return null;
    // Dark base, then each tile: the artwork when it loaded, a subtle gradient when not.
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, 0, size, size);
    images.forEach((img, index) => {
      const x = (index % 2) * half;
      const y = Math.floor(index / 2) * half;
      if (img) {
        ctx.drawImage(img, x, y, half, half);
        return;
      }
      const grad = ctx.createLinearGradient(x, y, x + half, y + half);
      grad.addColorStop(0, "#27272a");
      grad.addColorStop(1, "#0f0f10");
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, half, half);
    });
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

type CreatorMode = "local" | "existing" | "link";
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
  const [coverRemoteUrl, setCoverRemoteUrl] = useState<string | null>(null);
  const [applyCoverToTracks, setApplyCoverToTracks] = useState(false);
  const [localPaths, setLocalPaths] = useState<string[]>([]);

  const [existingFilter, setExistingFilter] = useState<ExistingFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [onlineResults, setOnlineResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedTracks, setSelectedTracks] = useState<Record<string, Track>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [linkUrl, setLinkUrl] = useState("");
  const [linkStatus, setLinkStatus] = useState<string | null>(null);
  const [linkProgress, setLinkProgress] = useState<{ current: number; total: number; matched: number } | null>(null);
  const [linkResult, setLinkResult] = useState<{ title: string; artworkUrl?: string; tracks: Track[]; source: string; sourceUrl: string; unmatched?: string[] } | null>(null);
  const cancelImportRef = useRef(false);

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
    setCoverRemoteUrl(null);
    setApplyCoverToTracks(false);
    setLocalPaths([]);
    setExistingFilter("all");
    setSearchQuery("");
    setOnlineResults([]);
    setSelectedTracks({});
    setIsSaving(false);
    setError(null);
    setLinkUrl("");
    setLinkStatus(null);
    setLinkProgress(null);
    setLinkResult(null);
    cancelImportRef.current = false;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (isSaving) {
          cancelImportRef.current = true;
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose, isSaving]);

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

  const coverCandidates = useMemo(() => {
    const urls: string[] = [];
    const push = (v?: string | null) => {
      const u = String(v ?? "").trim();
      if (!u) return;
      if (!urls.includes(u)) urls.push(u);
    };
    // The auto mosaic (or chosen cover) first.
    if (coverRemoteUrl && /^data:/i.test(coverRemoteUrl)) push(coverRemoteUrl);
    // Playlist/import cover first.
    push(linkResult?.artworkUrl);
    // Then a few preset covers (not song thumbnails).
    const presets = [
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7c3aed"/><stop offset="100%" stop-color="#2563eb"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><circle cx="350" cy="160" r="90" fill="rgba(255,255,255,.12)"/><circle cx="140" cy="380" r="140" fill="rgba(255,255,255,.08)"/></svg>'),
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f766e"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><path d="M0 340 C120 280 180 420 300 360 C390 315 430 360 512 320 L512 512 L0 512 Z" fill="rgba(255,255,255,.12)"/></svg>'),
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#dc2626"/><stop offset="100%" stop-color="#f97316"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><circle cx="256" cy="256" r="150" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="28"/></svg>'),
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#111827"/><stop offset="100%" stop-color="#374151"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><text x="256" y="285" font-size="180" text-anchor="middle" fill="rgba(255,255,255,.9)" font-family="Arial, Helvetica, sans-serif">♪</text></svg>'),
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#a855f7"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><rect x="96" y="96" width="320" height="320" rx="48" fill="rgba(255,255,255,.10)"/></svg>'),
      "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#059669"/><stop offset="100%" stop-color="#84cc16"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><path d="M128 320 L208 220 L272 290 L340 180 L404 320 Z" fill="rgba(255,255,255,.16)"/></svg>'),
    ];
    for (const p of presets) push(p);
    // Also add the first 4 track artworks from the link result as preview options.
    if (linkResult?.tracks) {
      for (let i = 0; i < Math.min(4, linkResult.tracks.length); i++) {
        const artwork = linkResult.tracks[i]?.artworkUrl;
        if (artwork && /^https?:/i.test(artwork)) {
          // Avoid duplicates.
          if (!urls.includes(artwork)) urls.push(artwork);
        }
      }
    }
    return urls.slice(0, 12);
  }, [linkResult, coverRemoteUrl]);

  if (!isOpen) return null;

  const coverPreviewUrl = coverPath
    ? `${LOCAL_IMAGE_PREFIX}${coverPath}`
    : (coverRemoteUrl ?? linkResult?.artworkUrl ?? undefined);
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
        setCoverRemoteUrl(null);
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

  const handleImportLink = async () => {
    const url = linkUrl.trim();
    if (!url) {
      setError("Paste a playlist or track link first.");
      return;
    }
    const source = detectImportSource(url);
    if (!source) {
      setError("Unsupported link. Use Spotify, YouTube/YouTube Music, SoundCloud, Deezer, Apple Music, Tidal, Amazon Music, Yandex Music, Anghami, or Last.fm.");
      return;
    }
    setError(null);
    setIsSaving(true);
    setLinkResult(null);
    setLinkProgress(null);
    cancelImportRef.current = false;
    try {
      let importedTitle = "Imported Playlist";
      let importedArtwork: string | undefined;
      let importedTracks: Track[] = [];
      let unmatched: string[] = [];
      let sourceTotal: number | undefined;

      if (source === "youtube") {
        setLinkStatus("Reading YouTube playlist...");
        const resolved = await libraryController.resolveLink(url);
        if (cancelImportRef.current) throw new Error("Import cancelled.");
        if (!resolved) throw new Error("Could not understand that YouTube link.");
        if (resolved.kind === "track") {
          const t = await (libraryController as any).dataSource?.getTrackById?.(resolved.id).catch(() => null);
          importedTracks = t ? [t] : [{ id: resolved.id, source: "youtube", title: "YouTube track", artist: "" } as Track];
          importedTitle = importedTracks[0]?.title || "YouTube track";
          importedArtwork = importedTracks[0]?.artworkUrl;
        } else if (resolved.kind === "playlist") {
          const playlist = { id: resolved.id, title: "YouTube Playlist", owner: "" } as Playlist;
          const tracks = await libraryController.getPlaylistTracks(playlist);
          if (cancelImportRef.current) throw new Error("Import cancelled.");
          importedTracks = tracks;
          importedTitle = tracks[0]?.album || playlist.title || "YouTube Playlist";
          importedArtwork = tracks[0]?.artworkUrl;
        } else if (resolved.kind === "album") {
          const stub: Album = { id: resolved.id, title: "Album", artist: "" };
          const tracks = await libraryController.getAlbumTracks(stub);
          if (cancelImportRef.current) throw new Error("Import cancelled.");
          importedTracks = tracks;
          importedTitle = tracks[0]?.album || "Album";
          importedArtwork = tracks[0]?.artworkUrl;
        } else {
          throw new Error("That YouTube link is not a track, album, or playlist.");
        }
      } else {
        setLinkStatus(`Reading ${source} link...`);
        const imported = await importPlaylistFromUrl(url);
        if (cancelImportRef.current) throw new Error("Import cancelled.");
        importedTitle = imported.title;
        importedArtwork = imported.artworkUrl;
        sourceTotal = (imported as any).totalTracks;
        const rawTracks = imported.tracks;

        // If tracks already look like YouTube ids, keep them. Otherwise match by title/artist.
        const needsMatch = rawTracks.some((t) => !t.id || !/^[A-Za-z0-9_-]{11}$/.test(t.id));
        if (needsMatch) {
          setLinkStatus(`Found ${rawTracks.length} tracks. Matching to OpenTune...`);
          const { matchedTracks, failedTracks } = await matchSpotifyTracksToYouTube(
            rawTracks.map((t) => ({ title: t.title, artist: t.artist, album: t.album, durationSec: t.durationSec, artworkUrl: t.artworkUrl, id: t.id })),
            libraryController,
            (current, total, matchedCount, currentTrackTitle) => {
              if (cancelImportRef.current) return;
              setLinkProgress({ current, total, matched: matchedCount });
              const exposedNote = sourceTotal && sourceTotal > total ? ` (Spotify exposed ${total} of ${sourceTotal})` : "";
              setLinkStatus(`Matching ${current}/${total}${exposedNote}: ${currentTrackTitle}`);
            },
          );
          if (cancelImportRef.current) throw new Error("Import cancelled.");
          importedTracks = matchedTracks;
          unmatched = failedTracks.map((t) => `${t.title} — ${t.artist}`.trim());
        } else {
          importedTracks = rawTracks;
        }
      }

      if (importedTracks.length === 0) {
        throw new Error("No playable tracks were found for this link.");
      }

      setLinkResult({
        title: importedTitle,
        artworkUrl: importedArtwork,
        tracks: importedTracks,
        source,
        sourceUrl: url,
        unmatched,
      });
      if (!coverPath && !coverRemoteUrl) {
        // Prefer the Spotify-style 2x2 mosaic of the first four songs.
        const mosaic = await buildMosaicCover(importedTracks.map((t) => t.artworkUrl));
        setCoverRemoteUrl(mosaic ?? importedArtwork ?? null);
      }
      if (!name.trim()) setName(importedTitle);
      const sourceCount = importedTracks.length + unmatched.length;
      const totalNote = sourceTotal && sourceTotal > sourceCount
        ? ` Spotify exposed ${sourceCount} of ${sourceTotal} tracks publicly.`
        : "";
      setLinkStatus(
        unmatched.length > 0
          ? `Imported ${importedTracks.length}/${sourceCount} tracks. ${unmatched.length} could not be matched.${totalNote}`
          : `Imported ${importedTracks.length} track${importedTracks.length === 1 ? "" : "s"}.${totalNote}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import this link.");
      setLinkStatus(null);
    } finally {
      setIsSaving(false);
      setLinkProgress(null);
    }
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a playlist name.");
      return;
    }

    if (mode === "link" && !linkResult) {
      await handleImportLink();
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const created = createLocalPlaylist(trimmed);

      for (const path of localPaths) {
        addLocalPlaylistPath(created.id, path);
      }

      const customCoverUrl = coverPath
        ? `${LOCAL_IMAGE_PREFIX}${coverPath}`
        : (coverRemoteUrl ?? (mode === "link" ? linkResult?.artworkUrl : undefined));
      const tracksToAdd = mode === "existing" ? selectedTrackList : mode === "link" ? (linkResult?.tracks ?? []) : [];
      if (tracksToAdd.length > 0) {
        const tracksToStore =
          applyCoverToTracks && customCoverUrl
            ? tracksToAdd.map((t) => ({ ...t, artworkUrl: t.artworkUrl || customCoverUrl }))
            : tracksToAdd;
        addTracksToLocalPlaylist(tracksToStore, created);
      }

      if (coverPath) {
        await setCustomPlaylistArtwork(created.id, coverPath, {
          applyToTracks: applyCoverToTracks,
        });
      } else if (coverRemoteUrl && /^(https?:|data:)/i.test(coverRemoteUrl)) {
        const playlists = getLocalPlaylists().map((p) => p.id === created.id ? { ...p, artworkPath: coverRemoteUrl, updatedAt: Date.now() } : p);
        writeLocalPlaylists(playlists as any, created.id);
        if (applyCoverToTracks) {
          const trackMap = readLocalPlaylistTracks();
          const existing = trackMap[created.id] ?? [];
          if (existing.length > 0) {
            trackMap[created.id] = existing.map((t: any) => ({ ...t, artworkUrl: t.artworkUrl || coverRemoteUrl }));
            writeLocalPlaylistTracks(trackMap);
          }
        }
      }

      // Store import metadata
      if (mode === "link" && linkResult) {
        const playlists = getLocalPlaylists().map((p) => p.id === created.id ? {
          ...p,
          description: p.description,
          sourceKind: "imported" as const,
          sourceUrl: linkResult.sourceUrl,
          sourceProvider: linkResult.source,
          origin: "imported" as const,
          artworkPath: p.artworkPath ?? (linkResult.artworkUrl && !linkResult.artworkUrl.startsWith("local-") ? undefined : p.artworkPath),
          updatedAt: Date.now(),
        } : p);
        // also set artwork url when remote
        const effectiveRemoteCover = coverRemoteUrl ?? linkResult.artworkUrl;
        if (!coverPath && effectiveRemoteCover && /^(https?:|data:)/i.test(effectiveRemoteCover)) {
          const withArt = playlists.map((p) => p.id === created.id ? { ...p, artworkPath: effectiveRemoteCover } : p);
          writeLocalPlaylists(withArt as any, created.id);
        } else {
          writeLocalPlaylists(playlists as any, created.id);
        }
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
      onClick={() => { if (!isSaving) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create playlist"
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[88vh] w-full max-w-2xl flex-col gap-4 overflow-hidden rounded-2xl bg-card p-6 text-foreground shadow-2xl border border-white/10"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">Create Playlist</h2>
          <button
            type="button"
            onClick={() => { if (isSaving) { cancelImportRef.current = true; } else { onClose(); } }}
            aria-label="Close modal"
            className="rounded-full p-1.5 text-muted-foreground transition hover:bg-white/10 hover:text-foreground cursor-pointer"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="flex items-start gap-4">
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
                {coverPath ? "Change cover" : "Upload cover"}
              </button>
              {(coverPath || coverRemoteUrl) && (
                <button
                  type="button"
                  onClick={() => { setCoverPath(null); setCoverRemoteUrl(null); }}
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
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-muted-foreground">Cover art</span>
              <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
                <button
                  type="button"
                  onClick={() => void handlePickCover()}
                  className="flex aspect-square items-center justify-center rounded-lg border border-dashed border-white/15 bg-white/[0.04] text-muted-foreground hover:bg-white/[0.08] hover:text-foreground cursor-pointer"
                  title="Upload custom cover"
                >
                  <PlusIcon size={14} />
                </button>
                {coverCandidates.map((url) => {
                  const selected = !coverPath && (coverRemoteUrl ?? linkResult?.artworkUrl ?? null) === url;
                  return (
                    <button
                      key={url}
                      type="button"
                      onClick={() => { setCoverPath(null); setCoverRemoteUrl(url); }}
                      className={cn(
                        "relative aspect-square overflow-hidden rounded-lg border transition cursor-pointer",
                        selected ? "border-primary ring-2 ring-primary/30" : "border-white/10 hover:border-white/25"
                      )}
                      title="Use this cover"
                    >
                      <TrackArtwork artworkUrl={url} size={64} variant="playlist" className="size-full object-cover" />
                      {selected && (
                        <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
                          <CheckIcon size={14} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/[0.05] p-1">
          <button type="button" onClick={() => setMode("local")} className={cn("rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer", mode === "local" ? "bg-white/[0.14] text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            Local files ({localPaths.length})
          </button>
          <button type="button" onClick={() => setMode("existing")} className={cn("rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer", mode === "existing" ? "bg-white/[0.14] text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            Existing songs ({selectedTrackList.length})
          </button>
          <button type="button" onClick={() => setMode("link")} className={cn("rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer", mode === "link" ? "bg-white/[0.14] text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            From link
          </button>
        </div>

        {mode === "local" ? (
          <div className="flex min-h-[210px] max-h-[280px] flex-col gap-3 overflow-y-auto rounded-xl bg-white/[0.03] p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void handlePickLocalFiles()} className="flex items-center gap-1.5 rounded-lg bg-white/[0.1] px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.16] transition-colors cursor-pointer">
                <PlusIcon size={14} />
                <span>Add audio files</span>
              </button>
              <button type="button" onClick={() => void handlePickLocalFolder()} className="flex items-center gap-1.5 rounded-lg bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-white/[0.12] hover:text-foreground transition-colors cursor-pointer">
                <FolderOpenIcon size={14} />
                <span>Add folder</span>
              </button>
            </div>

            {localPaths.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 py-8 text-center">
                <MusicNoteIcon size={24} className="text-muted-foreground/50" />
                <p className="text-xs text-muted-foreground">Upload tracks or folders from your device. Your cover art applies cleanly to all uploaded songs.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                {localPaths.map((p) => {
                  const base = p.split(/[\\/]/).pop() || p;
                  return (
                    <div key={p} className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs">
                      <span className="truncate font-medium text-foreground" title={p}>{base}</span>
                      <button type="button" onClick={() => setLocalPaths((prev) => prev.filter((item) => item !== p))} className="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer" aria-label={`Remove ${base}`}>
                        <CloseIcon size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : mode === "existing" ? (
          <div className="flex min-h-[240px] max-h-[300px] flex-col gap-2.5 overflow-hidden rounded-xl bg-white/[0.03] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex flex-1 items-center min-w-[160px]">
                <SearchIcon size={13} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
                <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search saved or catalog songs..." className="w-full rounded-lg bg-white/[0.06] pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none" />
              </div>
              <div className="flex items-center gap-1">
                {([{ id: "all", label: "All" }, { id: "liked", label: "Liked" }, { id: "downloaded", label: "Downloaded" }, { id: "history", label: "History" }] as const).map((f) => (
                  <button key={f.id} type="button" onClick={() => setExistingFilter(f.id)} className={cn("rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer", existingFilter === f.id ? "bg-white/[0.15] text-foreground" : "text-muted-foreground hover:text-foreground")}>{f.label}</button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-1 pr-1">
              {isSearching && savedPool.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">Searching...</p>
              ) : savedPool.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">{searchQuery.trim() ? "No matching songs found." : "No liked, downloaded, or history songs yet. Type above to search songs."}</p>
              ) : (
                savedPool.map((track) => {
                  const selected = Boolean(selectedTracks[track.id]);
                  return (
                    <button key={track.id} type="button" onClick={() => toggleTrackSelection(track)} className={cn("flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer", selected ? "bg-primary/15" : "hover:bg-white/[0.06]")}>
                      <TrackArtwork artworkUrl={track.artworkUrl} size={36} className="size-9 shrink-0 rounded-md object-cover" iconSize={16} />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-semibold text-foreground">{track.title}</span>
                        <span className="truncate text-[11px] text-muted-foreground">{track.artist}</span>
                      </div>
                      <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border transition-colors", selected ? "border-primary bg-primary text-primary-foreground" : "border-white/20 text-transparent")}>
                        <CheckIcon size={12} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-h-[240px] max-h-[300px] flex-col gap-3 overflow-y-auto rounded-xl bg-white/[0.03] p-3.5">
            <div className="flex flex-col gap-2">
              <label className="text-xs font-medium text-muted-foreground">Paste a playlist or track link</label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <LinkIcon size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://open.spotify.com/playlist/..."
                    className="w-full rounded-lg bg-white/[0.06] border border-white/10 pl-9 pr-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-white/25"
                  />
                </div>
                <button
                  type="button"
                  disabled={isSaving || !linkUrl.trim()}
                  onClick={() => void handleImportLink()}
                  className="rounded-lg bg-white/[0.1] px-3 py-2 text-xs font-semibold text-foreground hover:bg-white/[0.16] disabled:opacity-45 cursor-pointer"
                >
                  {isSaving ? "Importing..." : "Import"}
                </button>
              </div>
              <p className="text-[11px] text-muted-foreground/80">
                Supports Spotify, YouTube/YouTube Music, SoundCloud, Deezer, Apple Music, Tidal, Amazon Music, Yandex Music, Anghami, and Last.fm (loved/top tracks or track/album links).
              </p>
            </div>

            {linkStatus && (
              <div className="rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-muted-foreground">
                <div>{linkStatus}</div>
                {linkProgress && (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full bg-primary transition-all" style={{ width: `${Math.max(4, (linkProgress.current / Math.max(1, linkProgress.total)) * 100)}%` }} />
                  </div>
                )}
              </div>
            )}

            {linkResult && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">{linkResult.tracks.length} tracks ready to import</span>
                  <span className="text-muted-foreground capitalize">{linkResult.source}</span>
                </div>
                <div className="max-h-40 overflow-y-auto flex flex-col gap-1 pr-1">
                  {linkResult.tracks.slice(0, 50).map((track, index) => (
                    <div key={`${track.id}-${index}`} className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2 py-1.5">
                      <TrackArtwork artworkUrl={track.artworkUrl} size={28} className="size-7 shrink-0 rounded object-cover" iconSize={12} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-medium text-foreground">{track.title}</div>
                        <div className="truncate text-[10px] text-muted-foreground">{track.artist}</div>
                      </div>
                    </div>
                  ))}
                  {linkResult.tracks.length > 50 && <div className="px-2 py-1 text-[11px] text-muted-foreground">and {linkResult.tracks.length - 50} more…</div>}
                </div>
                {linkResult.unmatched && linkResult.unmatched.length > 0 && (
                  <details className="text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer">{linkResult.unmatched.length} tracks could not be matched</summary>
                    <div className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap">{linkResult.unmatched.slice(0, 50).join("\n")}</div>
                  </details>
                )}
              </div>
            )}
          </div>
        )}

        {error && <p className="text-xs font-medium text-destructive">{error}</p>}

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs text-muted-foreground">
            {mode === "link" ? "Imported playlists sync to your OpenTune account when signed in." : "Saved locally on this device"}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => { if (isSaving) { cancelImportRef.current = true; } else { onClose(); } }} className="rounded-lg px-3.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer">
              {isSaving ? "Cancel" : "Close"}
            </button>
            <button type="button" disabled={isSaving || !name.trim() || (mode === "link" && !linkResult && !linkUrl.trim())} onClick={() => void handleCreate()} className="rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-45 cursor-pointer">
              {isSaving ? "Working..." : mode === "link" && !linkResult ? "Fetch link" : "Create playlist"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
