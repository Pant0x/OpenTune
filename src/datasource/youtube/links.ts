import type { ResolvedLink, Track } from "../types";

/**
 * Reads a YouTube or YouTube Music link without touching the network.
 *
 * Almost every link a user pastes already names its target in the URL, so resolving it through
 * Innertube would be a round-trip to learn something the string already says. This handles those
 * locally and returns null for the rest — vanity channel URLs, `@handles` and `youtu.be`-style
 * redirects — which the caller then resolves through the API.
 *
 * Ordering matters: a watch URL can carry both `v` and `list`, and the video is what the user
 * clicked, so `v` wins. Album links are the exception — `OLAK5uy_` playlists *are* albums and
 * open far better as one.
 */
export function parseYouTubeLink(input: string): ResolvedLink | null {
  const url = toUrl(input);
  if (!url) return null;
  if (!isYouTubeHost(url.hostname)) return null;

  const path = url.pathname.replace(/\/+$/, "");
  const videoId = url.searchParams.get("v");
  const listId = url.searchParams.get("list");

  // youtu.be/<id> puts the video id in the path and nothing else.
  if (url.hostname.endsWith("youtu.be")) {
    const shortId = path.slice(1);
    return isVideoId(shortId) ? { kind: "track", id: shortId } : null;
  }

  if (videoId && isVideoId(videoId)) return { kind: "track", id: videoId };

  const embedded = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(path)?.[1];
  if (embedded && isVideoId(embedded)) return { kind: "track", id: embedded };

  if (listId) return playlistOrAlbum(listId);

  // music.youtube.com/playlist and /browse/<id> both address collections by browse id.
  const browseId = /^\/browse\/([^/?#]+)/.exec(path)?.[1];
  if (browseId) {
    if (browseId.startsWith("MPRE")) return { kind: "album", id: browseId };
    if (browseId.startsWith("UC")) return { kind: "artist", id: browseId };
    if (browseId.startsWith("VL")) return playlistOrAlbum(browseId.slice(2));
    return null;
  }

  const channelId = /^\/channel\/([^/?#]+)/.exec(path)?.[1];
  if (channelId?.startsWith("UC")) return { kind: "artist", id: channelId };

  return null;
}

/**
 * An `OLAK5uy_` playlist is the auto-generated one behind an album release. Opening it as a
 * playlist works but loses the album header, the year and the artist link, so it is classified
 * as an album and let the album view resolve it.
 */
function playlistOrAlbum(listId: string): ResolvedLink {
  if (listId.startsWith("OLAK5uy_")) return { kind: "album", id: listId };
  return { kind: "playlist", id: listId };
}

function toUrl(input: string): URL | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    // Bare "music.youtube.com/..." is a normal thing to paste and is not a valid URL without
    // a scheme, so one is assumed rather than rejecting the input.
    return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
}

function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  return host === "youtube.com"
    || host === "music.youtube.com"
    || host === "m.youtube.com"
    || host === "youtu.be";
}

/**
 * Video ids are 11 characters of the URL-safe base64 alphabet.
 *
 * Exported because it is also what decides whether a shelf row may become a *track*. An artist
 * page mixes songs with shows, and a show's `id` is a browse id — `MPSP` wrapped around a `PL…`
 * playlist id, 34 characters. Those were turned into tracks, and every Innertube client answered
 * "This video is unavailable" when one was clicked, because the id had never named a video.
 *
 * Widened to accept a missing value so callers do not each repeat the same null check.
 */
export function isVideoId(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[\w-]{11}$/.test(value);
}

/**
 * Whether a string is worth trying to resolve at all.
 *
 * Used to decide between "open this link" and "search for this text", so it errs toward false:
 * a query that merely mentions youtube should still be searched.
 */
export const OPENTUNE_WEB_ORIGIN = "https://music.youtube.com";
export const OPENTUNE_WEB_APP_URL = "https://opentunex.vercel.app";
export const OPENTUNE_RELEASES_URL = "https://github.com/Pant0x/OpenTune/releases/latest";

export function getOpenTuneWebOrigin(): string {
  if (
    typeof window !== "undefined" &&
    window.location &&
    /^https?:$/i.test(window.location.protocol) &&
    !window.location.hostname.endsWith(".localhost") &&
    window.location.hostname !== "tauri.localhost"
  ) {
    return window.location.origin;
  }
  return OPENTUNE_WEB_APP_URL;
}

export interface OpenTuneProfileLink {
  id?: string;
  handle: string;
  username?: string;
  discordHandle?: string;
  avatarUrl?: string;
}

export function buildOpenTuneTrackWebUrl(videoId: string, startSec?: number): string {
  const params = new URLSearchParams({ v: videoId });
  if (startSec && startSec > 0) {
    params.set("t", String(Math.floor(startSec)));
  }
  return `${getOpenTuneWebOrigin()}/?${params.toString()}`;
}

export function buildOpenTuneTrackDeepLink(videoId: string, startSec?: number): string {
  const base = `opentune://watch?v=${encodeURIComponent(videoId)}`;
  if (startSec && startSec > 0) {
    return `${base}&t=${Math.floor(startSec)}`;
  }
  return base;
}

export function buildOpenTuneAlbumDeepLink(albumId: string): string {
  return `opentune://album?id=${encodeURIComponent(albumId)}`;
}

export function buildOpenTuneArtistDeepLink(artistId: string): string {
  return `opentune://artist?id=${encodeURIComponent(artistId)}`;
}

function buildProfileParams(profile: OpenTuneProfileLink): URLSearchParams {
  const params = new URLSearchParams();
  const cleanHandle = profile.handle.replace(/^@+/, "").trim().toLowerCase();
  if (cleanHandle) params.set("handle", cleanHandle);
  if (profile.username?.trim()) params.set("name", profile.username.trim());
  if (profile.id?.trim()) params.set("id", profile.id.trim());
  if (profile.discordHandle?.trim()) {
    params.set("discord", profile.discordHandle.replace(/^@+/, "").replace(/#0+$/g, "").trim());
  }
  if (profile.avatarUrl && /^https?:\/\//i.test(profile.avatarUrl) && profile.avatarUrl.length < 300) {
    params.set("avatar", profile.avatarUrl);
  }
  return params;
}

export function buildOpenTuneProfileDeepLink(profile: OpenTuneProfileLink): string {
  return `opentune://profile?${buildProfileParams(profile).toString()}`;
}

export function buildOpenTuneProfileLink(profile: OpenTuneProfileLink): string {
  const params = buildProfileParams(profile);
  params.set("profile", "1");
  return `${getOpenTuneWebOrigin()}/?${params.toString()}`;
}

export function parseOpenTuneProfileLink(input: string): OpenTuneProfileLink | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^@[a-z0-9_.-]{2,32}$/i.test(trimmed)) {
    const clean = trimmed.slice(1).toLowerCase();
    return { handle: clean, username: clean };
  }

  let url: URL;
  try {
    if (/^opentune:\/\//i.test(trimmed)) {
      url = new URL(trimmed.replace(/^opentune:\/\//i, "https://opentune.local/"));
      const hostAndPath = `${url.hostname}${url.pathname}`.replace(/\/+$/, "").toLowerCase();
      if (!hostAndPath.endsWith("/profile") && url.hostname.toLowerCase() !== "profile") {
        return null;
      }
    } else {
      const parsed = toUrl(trimmed);
      if (!parsed) return null;
      const host = parsed.hostname.toLowerCase();
      const isOpenTuneWeb =
        host === "opentunex.vercel.app" ||
        host === "opentune.app" ||
        host === "opentune.local" ||
        (typeof window !== "undefined" && host === window.location.hostname.toLowerCase());
      if (!isOpenTuneWeb) return null;
      const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
      const hasProfileHint =
        path === "/profile" ||
        parsed.searchParams.has("profile") ||
        parsed.searchParams.has("handle");
      if (!hasProfileHint) return null;
      url = parsed;
    }
    const handle = (url.searchParams.get("handle") || url.searchParams.get("u") || "")
      .replace(/^@+/, "")
      .trim()
      .toLowerCase();
    const username = (url.searchParams.get("name") || "").trim();
    if (!handle && !username) return null;
    return {
      handle: handle || username.toLowerCase().replace(/[^a-z0-9_.-]/g, "") || "user",
      username: username || handle,
      id: url.searchParams.get("id") || undefined,
      discordHandle: url.searchParams.get("discord") || undefined,
      avatarUrl: url.searchParams.get("avatar") || undefined,
    };
  } catch {
    return null;
  }
}

export function buildOpenTuneAlbumWebUrl(albumId: string): string {
  return `${getOpenTuneWebOrigin()}/?album=${encodeURIComponent(albumId)}`;
}

export function buildOpenTuneArtistWebUrl(artistId: string): string {
  return `${getOpenTuneWebOrigin()}/?artist=${encodeURIComponent(artistId)}`;
}

export function buildOpenTunePlaylistWebUrl(playlistId: string): string {
  const clean = playlistId.replace(/^VL/, "");
  return `${getOpenTuneWebOrigin()}/?list=${encodeURIComponent(clean)}`;
}

/**
 * Builds the best universal share link for any track source:
 * - YouTube -> https://music.youtube.com/watch?v=...
 * - SoundCloud -> canonical permalink (or SoundCloud search fallback)
 * - Spotify -> https://open.spotify.com/track/... (or Spotify search fallback)
 * - Local -> YouTube Music search by title & artist
 */
export function buildSmartTrackShareUrl(track: Track): string {
  const cleanQuery = `${track.title || ""} ${track.artist || ""}`.trim();
  if (track.source === "youtube" && track.id && isVideoId(track.id)) {
    return buildOpenTuneTrackWebUrl(track.id);
  }
  if (track.source === "soundcloud") {
    if (track.externalUrl && /^https?:\/\//i.test(track.externalUrl)) {
      return track.externalUrl;
    }
    return cleanQuery
      ? `https://soundcloud.com/search/sounds?q=${encodeURIComponent(cleanQuery)}`
      : "https://soundcloud.com";
  }
  if (track.source === "spotify" || track.spotifyId) {
    if (track.externalUrl && /^https?:\/\//i.test(track.externalUrl)) {
      return track.externalUrl;
    }
    const rawSp = (track.spotifyId || track.id || "").replace(/^spotify:(?:track:)?/i, "");
    if (/^[A-Za-z0-9]{22}$/.test(rawSp)) {
      return `https://open.spotify.com/track/${rawSp}`;
    }
    return cleanQuery
      ? `https://open.spotify.com/search/${encodeURIComponent(cleanQuery)}`
      : "https://open.spotify.com";
  }
  if (track.externalUrl && /^https?:\/\//i.test(track.externalUrl)) {
    return track.externalUrl;
  }
  return cleanQuery
    ? `${OPENTUNE_WEB_ORIGIN}/search?q=${encodeURIComponent(cleanQuery)}`
    : OPENTUNE_WEB_ORIGIN;
}

export function looksLikeOpenTuneLink(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return (
    /^opentune:\/\//i.test(trimmed) ||
    /^@[a-z0-9_.-]{2,32}$/i.test(trimmed) ||
    /(^|\/\/)opentunex\.vercel\.app\b/i.test(trimmed) ||
    /(^|\/\/)opentune\.app\b/i.test(trimmed) ||
    /(^|\/\/)github\.com\/Pant0x\/OpenTune\b/i.test(trimmed)
  );
}

export function parseOpenTuneLink(input: string): ResolvedLink | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let url: URL | null = null;
  try {
    if (/^opentune:\/\//i.test(trimmed)) {
      url = new URL(trimmed.replace(/^opentune:\/\//i, "https://opentune.local/"));
    } else {
      url = toUrl(trimmed);
      if (!url) return null;
      const host = url.hostname.toLowerCase();
      const isMusicYt = host === "music.youtube.com";
      const isOpenTuneWeb =
        host === "opentunex.vercel.app" ||
        host === "opentune.app" ||
        (typeof window !== "undefined" && host === window.location.hostname.toLowerCase());
      const isRepo = host === "github.com" && url.pathname.toLowerCase().startsWith("/pant0x/opentune");
      if (!isMusicYt && !isOpenTuneWeb && !isRepo) {
        return null;
      }
    }
  } catch {
    return null;
  }

  if (!url) return null;
  const path = url.pathname.replace(/\/+$/, "");
  const v = url.searchParams.get("v") || url.searchParams.get("id");
  const album = url.searchParams.get("album");
  const artist = url.searchParams.get("artist");
  const list = url.searchParams.get("list") || url.searchParams.get("yt");

  if (
    (path === "/watch" ||
      path === "/track" ||
      path === "" ||
      path === "/" ||
      path.toLowerCase() === "/pant0x/opentune") &&
    v &&
    isVideoId(v)
  ) {
    return { kind: "track", id: v };
  }
  if (path.startsWith("/browse/")) {
    const browseId = decodeURIComponent(path.slice("/browse/".length));
    if (browseId.startsWith("MPRE")) return { kind: "album", id: browseId };
    if (browseId.startsWith("UC")) return { kind: "artist", id: browseId };
    if (browseId.startsWith("VL")) return playlistOrAlbum(browseId.slice(2));
    if (browseId) return { kind: "album", id: browseId };
  }
  if (path.startsWith("/channel/")) {
    const channelId = decodeURIComponent(path.slice("/channel/".length));
    if (channelId) return { kind: "artist", id: channelId };
  }
  if (album) return { kind: "album", id: album };
  if (path === "/album" && url.searchParams.get("id")) {
    return { kind: "album", id: url.searchParams.get("id")! };
  }
  if (artist) return { kind: "artist", id: artist };
  if (path === "/artist" && url.searchParams.get("id")) {
    return { kind: "artist", id: url.searchParams.get("id")! };
  }
  if (list) return playlistOrAlbum(list);

  return null;
}

export function looksLikeYouTubeLink(input: string): boolean {
  const trimmed = input.trim();
  if (/\s/.test(trimmed)) return false;
  return /(^|\/\/|\.)(youtube\.com|youtu\.be)\//i.test(trimmed);
}
