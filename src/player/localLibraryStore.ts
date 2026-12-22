/**
 * Durable 100% local user library store.
 *
 * Keeps liked songs, saved albums, saved playlists, and followed artists strictly on this
 * machine (backed by both `localStorage` and durable `appSettings`) so nothing is uploaded to
 * the cloud and nothing disappears when the user signs out, switches accounts, or deletes an
 * account. Auth (Sign in / Sign up) remains purely authentication.
 */

import type { Album, Artist, LibrarySnapshot, Playlist, Track } from "../datasource/types";
import { getAppSetting, setAppSetting } from "../internal/appSettings";

const STORAGE_KEY = "opentune:local-library:v1";

export interface LocalLibraryData {
  likedSongs: Track[];
  albums: Album[];
  playlists: Playlist[];
  artists: Artist[];
}

const DEFAULT_LOCAL_LIBRARY: LocalLibraryData = {
  likedSongs: [],
  albums: [],
  playlists: [],
  artists: [],
};

let inMemoryData: LocalLibraryData | null = null;

function sanitizeTrack(item: unknown): Track | null {
  if (!item || typeof item !== "object") return null;
  const candidate = item as Partial<Track>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return null;
  return {
    ...candidate,
    id: candidate.id,
    title: candidate.title,
    artist: typeof candidate.artist === "string" && candidate.artist.trim() ? candidate.artist : "Unknown artist",
    source: candidate.source ?? "youtube",
  };
}

function sanitizeAlbum(item: unknown): Album | null {
  if (!item || typeof item !== "object") return null;
  const candidate = item as Partial<Album>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return null;
  return {
    ...candidate,
    id: candidate.id,
    title: candidate.title,
    artist: typeof candidate.artist === "string" ? candidate.artist : "",
  };
}

function sanitizePlaylist(item: unknown): Playlist | null {
  if (!item || typeof item !== "object") return null;
  const candidate = item as Partial<Playlist>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return null;
  if (typeof candidate.title !== "string" || !candidate.title.trim()) return null;
  return {
    ...candidate,
    id: candidate.id,
    title: candidate.title,
    owner: typeof candidate.owner === "string" ? candidate.owner : "",
  };
}

function sanitizeArtist(item: unknown): Artist | null {
  if (!item || typeof item !== "object") return null;
  const candidate = item as Partial<Artist>;
  if (typeof candidate.name !== "string" || !candidate.name.trim()) return null;
  return {
    ...candidate,
    id: typeof candidate.id === "string" ? candidate.id : candidate.name,
    name: candidate.name,
  };
}

function normalizeLocalLibrary(raw: unknown): LocalLibraryData {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { likedSongs: [], albums: [], playlists: [], artists: [] };
  }
  const obj = raw as Partial<LocalLibraryData>;
  return {
    likedSongs: Array.isArray(obj.likedSongs)
      ? obj.likedSongs.map(sanitizeTrack).filter((v): v is Track => Boolean(v))
      : [],
    albums: Array.isArray(obj.albums)
      ? obj.albums.map(sanitizeAlbum).filter((v): v is Album => Boolean(v))
      : [],
    playlists: Array.isArray(obj.playlists)
      ? obj.playlists.map(sanitizePlaylist).filter((v): v is Playlist => Boolean(v))
      : [],
    artists: Array.isArray(obj.artists)
      ? obj.artists.map(sanitizeArtist).filter((v): v is Artist => Boolean(v))
      : [],
  };
}

function readFromLocalStorage(): LocalLibraryData {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_LOCAL_LIBRARY, likedSongs: [], albums: [], playlists: [], artists: [] };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { likedSongs: [], albums: [], playlists: [], artists: [] };
    return normalizeLocalLibrary(JSON.parse(raw));
  } catch {
    return { likedSongs: [], albums: [], playlists: [], artists: [] };
  }
}

function persistLocalLibrary(data: LocalLibraryData): void {
  inMemoryData = data;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Durable app settings below still preserve the data.
    }
  }
  void setAppSetting(STORAGE_KEY, data);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("opentune:cloud-dirty", { detail: { kind: "library" } }));
  }
}

export function getLocalLibraryData(): LocalLibraryData {
  if (!inMemoryData) {
    inMemoryData = readFromLocalStorage();
  }
  return inMemoryData;
}

export async function hydrateLocalLibraryStore(): Promise<LocalLibraryData> {
  const localCopy = readFromLocalStorage();
  try {
    const durableRaw = await getAppSetting<unknown>(STORAGE_KEY);
    if (durableRaw && typeof durableRaw === "object") {
      const durable = normalizeLocalLibrary(durableRaw);
      const merged = mergeUniqueLocalLibrary(localCopy, durable);
      persistLocalLibrary(merged);
      return merged;
    }
  } catch {
    // Non-Tauri / storage unavailable
  }
  inMemoryData = localCopy;
  return localCopy;
}

function mergeUniqueLocalLibrary(primary: LocalLibraryData, secondary: LocalLibraryData): LocalLibraryData {
  const dedupe = <T>(items: T[], getKey: (item: T) => string): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const item of items) {
      const key = getKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };
  return {
    likedSongs: dedupe([...primary.likedSongs, ...secondary.likedSongs], (t) => t.id),
    albums: dedupe([...primary.albums, ...secondary.albums], (a) => a.id),
    playlists: dedupe([...primary.playlists, ...secondary.playlists], (p) => p.id.replace(/^VL/, "")),
    artists: dedupe([...primary.artists, ...secondary.artists], (a) => (a.id || a.name).toLowerCase()),
  };
}

export function buildLocalLibrarySnapshot(
  account?: LibrarySnapshot["account"],
  existingLibrary?: LibrarySnapshot | null,
): LibrarySnapshot {
  const data = getLocalLibraryData();
  return {
    account: account ?? existingLibrary?.account ?? { name: "Local" },
    playlists: [...data.playlists],
    albums: [...data.albums],
    artists: [...data.artists],
    likedSongsPlaylist: {
      id: "LM",
      title: "Liked Songs",
      owner: "You",
      kind: "liked-songs",
    },
    likedSongs: [...data.likedSongs],
    recentlyPlayed: [],
  };
}

export function setLocalTrackLiked(track: Track, liked: boolean): LocalLibraryData {
  const current = getLocalLibraryData();
  const likedSongs = liked
    ? [track, ...current.likedSongs.filter((item) => item.id !== track.id)]
    : current.likedSongs.filter((item) => item.id !== track.id);
  const next: LocalLibraryData = { ...current, likedSongs };
  persistLocalLibrary(next);
  return next;
}

export function setLocalAlbumSaved(album: Album, saved: boolean): LocalLibraryData {
  const current = getLocalLibraryData();
  const normalize = (str?: string) => str?.trim().toLowerCase().replace(/\s+/g, " ") || "";
  const targetTitle = normalize(album.title);
  const targetArtist = normalize(album.artist);
  const sameAlbum = (item: Album) =>
    item.id === album.id
    || Boolean(album.playlistId && item.playlistId === album.playlistId)
    || Boolean(album.playlistId && item.id === album.playlistId)
    || Boolean(item.playlistId && item.playlistId === album.id)
    || (Boolean(targetTitle && normalize(item.title) === targetTitle) && (!targetArtist || !item.artist || normalize(item.artist) === targetArtist));

  const albums = saved
    ? [album, ...current.albums.filter((item) => !sameAlbum(item))]
    : current.albums.filter((item) => !sameAlbum(item));
  const next: LocalLibraryData = { ...current, albums };
  persistLocalLibrary(next);
  return next;
}

export function setLocalPlaylistSaved(playlist: Playlist, saved: boolean): LocalLibraryData {
  const current = getLocalLibraryData();
  const normalizedId = playlist.id.replace(/^VL/, "");
  const playlists = saved
    ? [
        { ...playlist, isSaved: true, isEditable: playlist.isEditable ?? false },
        ...current.playlists.filter((item) => item.id.replace(/^VL/, "") !== normalizedId),
      ]
    : current.playlists.filter((item) => item.id.replace(/^VL/, "") !== normalizedId);
  const next: LocalLibraryData = { ...current, playlists };
  persistLocalLibrary(next);
  return next;
}

export function setLocalArtistSubscribed(artist: Artist, subscribed: boolean): LocalLibraryData {
  const current = getLocalLibraryData();
  const artistNameLower = artist.name.trim().toLowerCase();
  const matches = (item: Artist) =>
    (artist.id && item.id === artist.id) || item.name.trim().toLowerCase() === artistNameLower;
  const artists = subscribed
    ? [artist, ...current.artists.filter((item) => !matches(item))]
    : current.artists.filter((item) => !matches(item));
  const next: LocalLibraryData = { ...current, artists };
  persistLocalLibrary(next);
  return next;
}
