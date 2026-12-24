import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { Playlist, Track } from "../datasource/types";
import { logInternalInfo, logInternalWarn } from "../internal/logging";
import { tauriFetch } from "../datasource/youtube/tauriFetch";

/** Bumped only on a breaking shape change; import accepts anything it still understands. */
const FORMAT_VERSION = 1;

interface ExportedTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  /** Present for local files, so a re-import on the same machine keeps working. */
  localPath?: string;
}

interface ExportedPlaylist {
  format: "amber-playlist";
  version: number;
  title: string;
  owner?: string;
  exportedAt: string;
  tracks: ExportedTrack[];
}

function sanitizeFileName(name: string): string {
  /*
   * Replaces only what a filesystem actually rejects.
   *
   * The class is written out member by member on purpose. The obvious `[<>:"/\\|?* -]` reads
   * as "...asterisk, space, dash", but a regex parses `* -` as the *range* 0x2A-0x2D: it
   * quietly matched `+` and `,` and never matched a space at all. Accidental ranges inside a
   * character class are easy to write and invisible once written.
   *
   * Spaces are legal in filenames and kept, since mangling them only makes the suggested name
   * harder to recognise. Trailing dots and spaces go because Windows drops them silently,
   * which would mean the file saved under a different name than the one shown.
   */
  return name
    .replace(/[<>:"?*|\\/\\\\]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    || "playlist";
}

/**
 * Writes a playlist to disk as JSON, or as M3U when that extension is chosen.
 *
 * JSON is the lossless option and the one that round-trips back into Amber, because it keeps
 * the YouTube video ids. M3U is offered because everything else on the machine can read it,
 * but it only carries file paths — so it is useful for local playlists and near-useless for
 * YouTube ones, which is why the caller is told what was actually written.
 */
export async function exportPlaylist(
  playlist: Playlist,
  tracks: Track[],
): Promise<{ path: string; format: "json" | "m3u"; written: number } | null> {
  const path = await saveDialog({
    title: `Export ${playlist.title}`,
    defaultPath: `${sanitizeFileName(playlist.title)}.amber.json`,
    filters: [
      { name: "Amber playlist", extensions: ["json"] },
      { name: "M3U playlist", extensions: ["m3u", "m3u8"] },
    ],
  });
  if (!path) return null;

  const isM3u = /\.m3u8?$/i.test(path);

  if (isM3u) {
    const lines = ["#EXTM3U"];
    let written = 0;
    for (const track of tracks) {
      const target = track.localPath;
      // A YouTube track has no path an external player could open, so it is skipped rather
      // than written as a line that silently fails everywhere else.
      if (!target) continue;
      lines.push(`#EXTINF:${Math.round(track.durationSec ?? -1)},${track.artist} - ${track.title}`);
      lines.push(target);
      written += 1;
    }
    await invoke("write_text_file", { path, contents: `${lines.join("\n")}\n` });
    logInternalInfo("playlistTransfer.export m3u", { written, total: tracks.length });
    return { path, format: "m3u", written };
  }

  const payload: ExportedPlaylist = {
    format: "amber-playlist",
    version: FORMAT_VERSION,
    title: playlist.title,
    owner: playlist.owner,
    exportedAt: new Date().toISOString(),
    tracks: tracks.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      durationSec: track.durationSec,
      localPath: track.localPath,
    })),
  };

  await invoke("write_text_file", { path, contents: JSON.stringify(payload, null, 2) });
  logInternalInfo("playlistTransfer.export json", { written: tracks.length });
  return { path, format: "json", written: tracks.length };
}

export interface ImportedPlaylist {
  title: string;
  tracks: Track[];
  artworkUrl?: string;
}

function parseAmberJson(contents: string): ImportedPlaylist | null {
  const parsed: unknown = JSON.parse(contents);
  if (!parsed || typeof parsed !== "object") return null;

  const candidate = parsed as Partial<ExportedPlaylist>;
  if (candidate.format !== "amber-playlist" || !Array.isArray(candidate.tracks)) return null;

  const tracks: Track[] = candidate.tracks
    .filter((entry): entry is ExportedTrack => Boolean(entry?.id))
    .map((entry) => ({
      id: entry.id,
      source: entry.localPath ? "local" : "youtube",
      title: entry.title || entry.id,
      artist: entry.artist || "",
      album: entry.album,
      durationSec: entry.durationSec,
      localPath: entry.localPath,
    }) as Track);

  return { title: candidate.title?.trim() || "Imported playlist", tracks };
}

function parseM3u(contents: string, fallbackTitle: string): ImportedPlaylist {
  const tracks: Track[] = [];
  let pendingTitle: string | undefined;
  let pendingArtist: string | undefined;
  let pendingDuration: number | undefined;

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      // "#EXTINF:<seconds>,<artist> - <title>"
      const [durationPart, ...rest] = line.slice("#EXTINF:".length).split(",");
      const seconds = Number(durationPart);
      pendingDuration = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
      const label = rest.join(",").trim();
      const dash = label.indexOf(" - ");
      if (dash > 0) {
        pendingArtist = label.slice(0, dash).trim();
        pendingTitle = label.slice(dash + 3).trim();
      } else {
        pendingTitle = label || undefined;
      }
      continue;
    }
    if (line.startsWith("#")) continue;

    tracks.push({
      // M3U carries no ids, so the path is the identity — which is exactly what local
      // playback already uses.
      id: `local:${line}`,
      source: "local",
      title: pendingTitle ?? line.split(/[\\/]/).pop() ?? line,
      artist: pendingArtist ?? "Local files",
      durationSec: pendingDuration,
      localPath: line,
    } as Track);
    pendingTitle = undefined;
    pendingArtist = undefined;
    pendingDuration = undefined;
  }

  return { title: fallbackTitle, tracks };
}

/** Reads a playlist file chosen by the user. Returns null when the dialog is dismissed. */
export async function importPlaylistFile(): Promise<ImportedPlaylist | null> {
  const selected = await openDialog({
    title: "Import playlist",
    multiple: false,
    filters: [
      { name: "Playlists", extensions: ["json", "m3u", "m3u8"] },
    ],
  });
  const path = Array.isArray(selected) ? selected[0] : selected;
  if (!path) return null;

  const contents = await invoke<string>("read_text_file", { path });
  const fileName = path.split(/[\\/]/).pop() ?? "Imported playlist";
  const baseTitle = fileName.replace(/\.(amber\.)?(json|m3u8?)$/i, "");

  if (/\.m3u8?$/i.test(path)) {
    return parseM3u(contents, baseTitle);
  }

  try {
    const parsed = parseAmberJson(contents);
    if (!parsed) throw new Error("unrecognised");
    return parsed;
  } catch {
    throw new Error("That file is not an Amber playlist export.");
  }
}

async function fetchSpotifyPage(url: string): Promise<string | null> {
  try {
    const response = await tauriFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

function extractSpotifyAccessToken(html: string): string | null {
  const patterns = [
    /"accessToken":"([^"]+)"/,
    /"access_token":"([^"]+)"/,
    /accessToken&quot;:&quot;([^&"]+)/,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m?.[1]) return m[1];
  }
  return null;
}

function parseSpotifyDurationMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1000 ? Math.round(value / 1000) : Math.round(value);
  }
  return undefined;
}

function spotifyTrackFromRaw(t: any, fallbackId: string): Track | null {
  const trackTitle = t?.title || t?.name;
  if (!trackTitle) return null;
  const trackArtists =
    (Array.isArray(t?.artists) ? t.artists : [])
      .map((a: any) => (typeof a === "string" ? a : a?.name))
      .filter(Boolean)
      .join(", ") || t?.subtitle || t?.artists?.[0]?.name || "Unknown artist";
  const durationSec =
    parseSpotifyDurationMs(t?.duration) ??
    parseSpotifyDurationMs(t?.duration_ms) ??
    parseSpotifyDurationMs(t?.durationMs) ??
    parseSpotifyDurationMs(t?.track?.duration_ms);
  const rawTrackUri = t?.uri || t?.id || t?.track?.uri || t?.track?.id || fallbackId;
  const cleanTrackId = String(rawTrackUri).replace(/^spotify:track:/, "").replace(/^spotify:/, "");
  const parsedArtists = Array.isArray(t?.artists) && t.artists.length > 0
    ? t.artists.map((a: any) => ({ id: typeof a === "object" ? (a.id ?? "") : "", name: typeof a === "string" ? a : (a?.name ?? "") }))
    : trackArtists.split(/,\s*|\s*&\s*|\s+feat\.?\s+|\s+ft\.?\s+/i).map((name: string) => name.trim()).filter(Boolean).map((name: string) => ({ id: "", name }));
  return {
    id: `spotify:track:${cleanTrackId}`,
    source: "spotify",
    title: String(trackTitle),
    artist: String(trackArtists),
    album: t?.album?.name || undefined,
    durationSec,
    // Never fall back to the playlist artwork here: stamping it on every track is what made
    // whole playlists show one identical cover instead of each song's own artwork.
    artworkUrl: t?.album?.images?.[0]?.url || t?.coverArt?.sources?.[0]?.url,
    artists: parsedArtists,
  };
}

const SPOTIFY_PATHFINDER_URL = "https://api-partner.spotify.com/pathfinder/v1/query";
const SPOTIFY_FETCH_PLAYLIST_HASH = "5c94045b048151be305a86df3e5c339309cbe07082e2f7975dbf14b055b06e6b";

/**
 * Reads a public Spotify playlist through the web player's GraphQL endpoint.
 * Unlike the anonymous Web API (shared quota, often 429), this returns every
 * track, paginated 100 at a time. Private playlists answer NotFound and fall
 * back to the embed / Web API paths.
 */
async function fetchSpotifyPlaylistViaPathfinder(
  id: string,
  accessToken: string,
): Promise<{ rawTracks: any[]; total?: number; title?: string; artworkUrl?: string } | null> {
  const collected: any[] = [];
  let offset = 0;
  let total: number | undefined;
  let title: string | undefined;
  let artworkUrl: string | undefined;

  while (offset < 10000) {
    const url = new URL(SPOTIFY_PATHFINDER_URL);
    url.searchParams.set("operationName", "fetchPlaylist");
    url.searchParams.set(
      "variables",
      JSON.stringify({
        uri: `spotify:playlist:${id}`,
        offset,
        limit: 100,
        enableWatchFeedEntrypoint: false,
        includeEpisodeContentRatingsV2: false,
      }),
    );
    url.searchParams.set(
      "extensions",
      JSON.stringify({ persistedQuery: { version: 1, sha256Hash: SPOTIFY_FETCH_PLAYLIST_HASH } }),
    );
    const res = await tauriFetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "app-platform": "WebPlayer",
      },
    });
    if (!res.ok) break;
    const json = await res.json() as any;
    const playlist = json?.data?.playlistV2;
    if (playlist?.__typename !== "Playlist") break;
    title = title ?? playlist.name;
    if (!artworkUrl) {
      const coverSources: any[] = playlist.images?.items?.[0]?.sources ?? [];
      artworkUrl = [...coverSources].sort((a, b) => (b?.width ?? 0) - (a?.width ?? 0))[0]?.url;
    }
    if (typeof playlist.content?.totalCount === "number") total = playlist.content.totalCount;
    const items: any[] = Array.isArray(playlist.content?.items) ? playlist.content.items : [];
    if (items.length === 0) break;
    for (const entry of items) {
      const item = entry?.itemV2?.data;
      if (!item) continue;
      const artists = (item.artists?.items ?? [])
        .map((a: any) => ({ id: "", name: a?.profile?.name ?? a?.name ?? "" }))
        .filter((a: any) => a.name);
      const coverSources: any[] = item.albumOfTrack?.coverArt?.sources ?? [];
      const sortedCovers = [...coverSources].sort((a, b) => (b?.width ?? 0) - (a?.width ?? 0));
      collected.push({
        name: item.name,
        uri: item.uri,
        duration_ms: item.trackDuration?.totalMilliseconds ?? item.duration?.totalMilliseconds,
        artists,
        album: {
          name: item.albumOfTrack?.name,
          images: sortedCovers.map((s) => ({ url: s?.url })),
        },
      });
    }
    offset += items.length;
    if (total !== undefined && offset >= total) break;
  }

  return collected.length > 0 ? { rawTracks: collected, total, title, artworkUrl } : null;
}

/**
 * Imports a Spotify playlist or album by public URL without requiring login.
 * Uses full page + embed parsing and, when available, the anonymous web API token
 * exposed by Spotify's public page to fetch all tracks.
 */
export async function importSpotifyPlaylist(spotifyUrl: string): Promise<ImportedPlaylist | null> {
  const cleanUrl = spotifyUrl.trim();
  const playlistMatch =
    cleanUrl.match(/spotify\.com(?:\/intl-[^/]+)?\/playlist\/([a-zA-Z0-9]+)/) ||
    cleanUrl.match(/spotify:playlist:([a-zA-Z0-9]+)/);
  const albumMatch =
    cleanUrl.match(/spotify\.com(?:\/intl-[^/]+)?\/album\/([a-zA-Z0-9]+)/) ||
    cleanUrl.match(/spotify:album:([a-zA-Z0-9]+)/);
  const trackMatch =
    cleanUrl.match(/spotify\.com(?:\/intl-[^/]+)?\/track\/([a-zA-Z0-9]+)/) ||
    cleanUrl.match(/spotify:track:([a-zA-Z0-9]+)/);

  if (!playlistMatch && !albumMatch && !trackMatch) {
    throw new Error(
      "Invalid Spotify URL. Expected format: https://open.spotify.com/playlist/..., /album/..., or /track/...",
    );
  }

  const type = playlistMatch ? "playlist" : albumMatch ? "album" : "track";
  const id = (playlistMatch ? playlistMatch[1] : albumMatch ? albumMatch[1] : trackMatch![1]).split("?")[0];
  const pageUrl = `https://open.spotify.com/${type}/${id}`;
  const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;

  const [pageHtml, embedHtml] = await Promise.all([fetchSpotifyPage(pageUrl), fetchSpotifyPage(embedUrl)]);
  const html = embedHtml || pageHtml || "";
  if (!html) {
    throw new Error("Unable to connect to Spotify. Please check the playlist URL or your connection.");
  }

  let title = "Spotify Playlist";
  let artworkUrl: string | undefined;
  const tracks: Track[] = [];
  let totalTracks: number | undefined;
  // The playlist page's meta description carries the true total ("173 songs")
  // even when Spotify only exposes the first 100 tracks publicly.
  if (pageHtml) {
    const desc = extractMeta(pageHtml, "og:description") || extractMeta(pageHtml, "description");
    const countMatch = desc?.match(/([\d,]+)\s+songs?/i);
    if (countMatch) totalTracks = Number(countMatch[1].replace(/,/g, ""));
  }

  // Best-effort: use the anonymous web token exposed by Spotify's track embed page
  // (playlist pages are client-rendered and no longer include it). The Web API can
  // return the full playlist; when Spotify rate-limits anonymous tokens we keep the
  // embed tracklist and report exactly what was exposed.
  let accessToken = extractSpotifyAccessToken(pageHtml || "") || extractSpotifyAccessToken(embedHtml || "");
  if (!accessToken) {
    const tokenHtml = await fetchSpotifyPage("https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC");
    if (tokenHtml) accessToken = extractSpotifyAccessToken(tokenHtml);
  }

  // Public playlists: web player GraphQL returns every track (no shared quota).
  if (accessToken && type === "playlist") {
    try {
      const viaPathfinder = await fetchSpotifyPlaylistViaPathfinder(id, accessToken);
      if (viaPathfinder) {
        if (viaPathfinder.total) totalTracks = viaPathfinder.total;
        if (viaPathfinder.title) title = viaPathfinder.title;
        if (!artworkUrl && viaPathfinder.artworkUrl) artworkUrl = viaPathfinder.artworkUrl;
        for (let i = 0; i < viaPathfinder.rawTracks.length; i++) {
          const tr = spotifyTrackFromRaw(viaPathfinder.rawTracks[i], `${id}_${i}`);
          if (tr) tracks.push(tr);
        }
      }
    } catch (err) {
      logInternalWarn("importSpotifyPlaylist pathfinder fetch failed", { error: String(err), id });
    }
  }

  // Anonymous Web API: can read playlists the GraphQL endpoint refuses (e.g. private
  // ones), but shares a tiny quota - retry the same page on 429 instead of giving up
  // after the first 100 tracks.
  if (accessToken && (type === "playlist" || type === "album") && (type === "album" || tracks.length === 0)) {
    try {
      const collected: any[] = [];
      let offset = 0;
      const limit = 100;
      while (offset < 5000) {
        const apiUrl = type === "playlist"
          ? `https://api.spotify.com/v1/playlists/${id}/tracks?limit=${limit}&offset=${offset}&market=US`
          : `https://api.spotify.com/v1/albums/${id}/tracks?limit=${limit}&offset=${offset}&market=US`;
        const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
        let res = await tauriFetch(apiUrl, { headers });
        for (let attempt = 0; !res.ok && res.status === 429 && attempt < 3; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
          res = await tauriFetch(apiUrl, { headers });
        }
        if (!res.ok) break;
        const data = await res.json() as any;
        if (typeof data?.total === "number") totalTracks = data.total;
        const items = Array.isArray(data?.items) ? data.items : [];
        if (items.length === 0) break;
        for (const item of items) {
          const t = type === "playlist" ? (item?.track ?? item) : item;
          if (t && (t.name || t.title)) collected.push(t);
        }
        offset += items.length;
        if (items.length < limit) break;
        if (typeof data?.total === "number" && offset >= data.total) break;
      }
      if (collected.length > 0) {
        try {
          const metaUrl = type === "playlist"
            ? `https://api.spotify.com/v1/playlists/${id}?fields=name,images`
            : `https://api.spotify.com/v1/albums/${id}?fields=name,images,artists`;
          const metaRes = await tauriFetch(metaUrl, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
          if (metaRes.ok) {
            const meta = await metaRes.json() as any;
            title = meta?.name || title;
            artworkUrl = meta?.images?.[0]?.url || artworkUrl;
          }
        } catch {}
        for (let i = 0; i < collected.length; i++) {
          const raw = collected[i];
          const tr = spotifyTrackFromRaw(raw, `${id}_${i}`);
          if (tr) {
            if (!tr.artworkUrl) tr.artworkUrl = raw?.album?.images?.[0]?.url || artworkUrl;
            if (!tr.album && raw?.album?.name) tr.album = raw.album.name;
            tracks.push(tr);
          }
        }
      }
    } catch (err) {
      logInternalWarn("importSpotifyPlaylist web api fallback failed", { error: String(err), id, type });
    }
  }

  // Fallback: extract from __NEXT_DATA__ in full page, then embed page.
  const tryNextData = (sourceHtml: string | null) => {
    if (!sourceHtml) return;
    const nextDataMatch = sourceHtml.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i);
    if (!nextDataMatch?.[1]) return;
    try {
      const nextData = JSON.parse(nextDataMatch[1]);
      const entity = nextData.props?.pageProps?.state?.data?.entity;
      if (!entity) return;
      title = entity.name || entity.title || title;
      const visualImages: Array<{ url?: string; maxWidth?: number; maxHeight?: number }> =
        Array.isArray(entity.visualIdentity?.image) ? entity.visualIdentity.image : [];
      if (visualImages.length > 0) {
        const sorted = [...visualImages].sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0));
        if (sorted[0]?.url) artworkUrl = sorted[0].url;
      }
      if (!artworkUrl) {
        artworkUrl = entity.coverArt?.sources?.[0]?.url || entity.images?.[0]?.url;
      }
      if (typeof entity.totalTracks === "number") totalTracks = entity.totalTracks;
      if (typeof entity.trackCount === "number") totalTracks = totalTracks ?? entity.trackCount;
      const rawList = entity.trackList || entity.tracks;
      const trackList = Array.isArray(rawList)
        ? rawList
        : type === "track" && (entity.title || entity.name)
          ? [entity]
          : [];
      const parsedTracks: Track[] = [];
      for (let i = 0; i < trackList.length; i++) {
        const tr = spotifyTrackFromRaw(trackList[i], `${id}_${i}`);
        if (tr) parsedTracks.push(tr);
      }
      if (parsedTracks.length > tracks.length) {
        tracks.splice(0, tracks.length, ...parsedTracks);
      }
    } catch {}
  };

  // Always read metadata (title/artwork/total) from the page + embed JSON; tracks are only
  // replaced when the embed exposes more than we already have.
  tryNextData(pageHtml);
  tryNextData(embedHtml);
  // Fallback / standard HTML parsing
  if (tracks.length === 0) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");

    // Extract title
    const titleEl = doc.querySelector("[data-encore-id='text'].CondensedMetadata_title__FRgOV, .CondensedMetadata_condensedMetadataContainer__egWwQ, title");
    if (titleEl && titleEl.textContent) {
      const text = titleEl.textContent.trim().replace(/\s*·\s*Spotify\s*$/i, "").trim();
      if (text) title = text;
    }

    // Extract cover image
    const imgEl = doc.querySelector("img[alt*='cover'], img[data-encore-id='image']");
    if (imgEl) {
      const src = imgEl.getAttribute("src");
      if (src && src.startsWith("http")) artworkUrl = src;
    }

    // Extract tracklist rows
    const rows = doc.querySelectorAll("[data-testid^='tracklist-row-'], li.TracklistRow_trackListRow__vrAAd");
    if (rows.length > 0) {
      rows.forEach((row, index) => {
        const rowTitleEl = row.querySelector("[data-encore-id='text'].TracklistRow_title__1RtS6, h3, [dir='auto']");
        const rowArtistEl = row.querySelector("[data-encore-id='text'].TracklistRow_subtitle___DhJK, h4");
        const rowDurationEl = row.querySelector("[data-testid='duration-cell'], .TracklistRow_durationCell__CUhMO");

        const trackTitle = rowTitleEl?.textContent?.trim() || "";
        const trackArtist = rowArtistEl?.textContent?.trim().replace(/^E\s*/, "") || "Unknown artist";
        let durationSec: number | undefined;

        if (rowDurationEl?.textContent) {
          const parts = rowDurationEl.textContent.trim().split(":").map(Number);
          if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
            durationSec = parts[0] * 60 + parts[1];
          } else if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
            durationSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
          }
        }

        if (trackTitle) {
          tracks.push({
            id: `spotify:track:${id}_${index}`,
            source: "spotify",
            title: trackTitle,
            artist: trackArtist,
            album: title,
            durationSec,
            artworkUrl,
            artists: trackArtist
              .split(/,\s*|\s*&\s*|\s+feat\.?\s+|\s+ft\.?\s+/i)
              .map((name) => name.trim())
              .filter(Boolean)
              .map((name) => ({ id: "", name })),
          });
        }
      });
    }
  }

  if (tracks.length === 0) {
    throw new Error("No playable tracks found in this Spotify link. Please ensure the link is public.");
  }

  logInternalInfo("playlistTransfer.importSpotify success", {
    id,
    type,
    title,
    trackCount: tracks.length,
    hasArtwork: Boolean(artworkUrl),
  });

  return { title, tracks, artworkUrl, ...(totalTracks ? { totalTracks } : {}) } as ImportedPlaylist & { totalTracks?: number };
}

/**
 * Pure parsing internals, exposed for the self-check.
 *
 * Kept behind one deliberately awkward name so it reads as a test seam rather than as API —
 * the dialog and file I/O around these are Tauri calls that cannot run under node.
 */


export type ImportSource =
  | "spotify" | "youtube" | "soundcloud" | "deezer" | "apple-music"
  | "tidal" | "amazon-music" | "yandex-music" | "anghami" | "lastfm";

export interface ImportedPlaylistResult extends ImportedPlaylist {
  source: ImportSource;
  sourceUrl: string;
  unmatched?: string[];
}

function decodeHtml(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}

function extractMeta(html: string, prop: string): string | undefined {
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, "i"),
    new RegExp(`<meta[^>]+name=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"),
  ];
  for (const pat of patterns) {
    const m = html.match(pat);
    if (m?.[1]) return decodeHtml(m[1].trim());
  }
  return undefined;
}

function extractJsonLdTracks(html: string): Array<{ title: string; artist: string; durationSec?: number }> {
  const tracks: Array<{ title: string; artist: string; durationSec?: number }> = [];
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of scripts) {
    try {
      const parsed = JSON.parse(m[1]);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const list = item?.track ?? item?.tracks ?? item?.itemListElement ?? [];
        const arr = Array.isArray(list) ? list : [list];
        for (const entry of arr) {
          const t = entry?.item ?? entry;
          const title = t?.name ?? t?.title;
          if (!title) continue;
          const artist = t?.byArtist?.name ?? t?.creator?.name ?? t?.artist?.name ?? (typeof t?.byArtist === "string" ? t.byArtist : "") ?? "Unknown artist";
          let durationSec: number | undefined;
          const dur = t?.duration;
          if (typeof dur === "string") {
            const dm = dur.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
            if (dm) durationSec = (Number(dm[1] || 0) * 3600) + (Number(dm[2] || 0) * 60) + Number(dm[3] || 0);
          }
          tracks.push({ title: String(title), artist: String(artist || "Unknown artist"), durationSec });
        }
      }
    } catch {}
  }
  return tracks;
}

export function detectImportSource(url: string): ImportSource | null {
  const u = url.trim().toLowerCase();
  if (/open\.spotify\.com\/|spotify:/.test(u)) return "spotify";
  if (/music\.youtube\.com\/|youtube\.com\/|youtu\.be\/|youtube:/.test(u)) return "youtube";
  if (/soundcloud\.com\//.test(u)) return "soundcloud";
  if (/deezer\.com\//.test(u)) return "deezer";
  if (/music\.apple\.com\/|itunes\.apple\.com\//.test(u)) return "apple-music";
  if (/tidal\.com\//.test(u)) return "tidal";
  if (/music\.amazon\.|amazon\.com\/music/.test(u)) return "amazon-music";
  if (/music\.yandex\./.test(u)) return "yandex-music";
  if (/anghami\.com\//.test(u)) return "anghami";
  if (/last\.fm\//.test(u)) return "lastfm";
  return null;
}

async function fetchText(url: string): Promise<string> {
  const res = await tauriFetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (!res.ok) throw new Error(`Failed to fetch page (${res.status})`);
  return res.text();
}

async function importDeezerPlaylist(url: string): Promise<ImportedPlaylistResult> {
  const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(playlist|album|track)\/(\d+)/i);
  if (!m) throw new Error("Invalid Deezer URL. Use a playlist, album, or track link.");
  const kind = m[1].toLowerCase();
  const id = m[2];
  const endpoint = kind === "playlist" ? `https://api.deezer.com/playlist/${id}`
    : kind === "album" ? `https://api.deezer.com/album/${id}`
    : `https://api.deezer.com/track/${id}`;
  const res = await tauriFetch(endpoint, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Deezer API error (${res.status})`);
  const data = await res.json() as any;
  const title = data?.title ?? "Deezer Playlist";
  const artworkUrl = data?.picture_xl || data?.picture_big || data?.cover_xl || data?.cover_big || data?.album?.cover_xl || undefined;
  const rawTracks = kind === "track" ? [data] : (Array.isArray(data?.tracks?.data) ? data.tracks.data : []);
  const tracks: Track[] = rawTracks.map((t: any, i: number) => ({
    id: `deezer:track:${t?.id ?? i}`,
    source: "youtube" as const,
    title: String(t?.title ?? "Unknown track"),
    artist: String(t?.artist?.name ?? data?.artist?.name ?? "Unknown artist"),
    album: String(t?.album?.title ?? data?.title ?? ""),
    durationSec: typeof t?.duration === "number" ? t.duration : undefined,
    artworkUrl: t?.album?.cover_xl || t?.album?.cover_big || artworkUrl,
  }));
  if (tracks.length === 0) throw new Error("No tracks found in this Deezer link.");
  return { title, tracks, artworkUrl, source: "deezer", sourceUrl: url };
}

async function importSoundCloudLink(url: string): Promise<ImportedPlaylistResult> {
  const oembed = await tauriFetch(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`);
  if (!oembed.ok) throw new Error("Could not read this SoundCloud page. Make sure the link is public.");
  const data = await oembed.json() as any;
  const title = String(data?.title ?? "SoundCloud");
  const artworkUrl = typeof data?.thumbnail_url === "string" ? data.thumbnail_url : undefined;
  if (/\/sets\//i.test(url)) {
    const html = await fetchText(url);
    const ld = extractJsonLdTracks(html);
    if (ld.length === 0) throw new Error("Could not extract tracks from this SoundCloud set. Make sure it is public.");
    return {
      title,
      artworkUrl,
      source: "soundcloud",
      sourceUrl: url,
      tracks: ld.map((t, i) => ({ id: `soundcloud:import:${i}:${t.title}`, source: "youtube" as const, title: t.title, artist: t.artist, durationSec: t.durationSec, artworkUrl })),
    };
  }
  const author = String(data?.author_name ?? "SoundCloud");
  return {
    title,
    artworkUrl,
    source: "soundcloud",
    sourceUrl: url,
    tracks: [{ id: `soundcloud:import:0:${title}`, source: "youtube" as const, title, artist: author, artworkUrl }],
  };
}

async function importLastFmLink(url: string): Promise<ImportedPlaylistResult> {
  const loved = url.match(/last\.fm\/(?:[a-z]{2}\/)?user\/([^\/?#]+)\/loved/i);
  const top = url.match(/last\.fm\/(?:[a-z]{2}\/)?user\/([^\/?#]+)\/library\/tracks/i);
  const track = url.match(/last\.fm\/(?:[a-z]{2}\/)?music\/([^\/?#]+)\/_\/([^\/?#]+)/i);
  const album = url.match(/last\.fm\/(?:[a-z]{2}\/)?music\/([^\/?#]+)\/([^\/?#]+)(?:$|[?#])/i);
  if (track) {
    const artist = decodeURIComponent(track[1]).replace(/\+/g, " ");
    const title = decodeURIComponent(track[2]).replace(/\+/g, " ");
    return { title: `${title} — ${artist}`, source: "lastfm", sourceUrl: url, tracks: [{ id: `lastfm:track:${artist}:${title}`, source: "youtube" as const, title, artist }] };
  }
  if (album && !/\/_\//.test(url)) {
    const artist = decodeURIComponent(album[1]).replace(/\+/g, " ");
    const albumName = decodeURIComponent(album[2]).replace(/\+/g, " ");
    const html = await fetchText(url);
    const ld = extractJsonLdTracks(html);
    const tracks = ld.map((t, i) => ({ id: `lastfm:album:${i}:${t.title}`, source: "youtube" as const, title: t.title, artist: t.artist || artist, album: albumName }));
    if (tracks.length === 0) throw new Error("Could not read tracks from this Last.fm album page.");
    return { title: albumName, source: "lastfm", sourceUrl: url, tracks };
  }
  if (loved || top) {
    const user = decodeURIComponent((loved || top)![1]);
    const html = await fetchText(url);
    const rows = [...html.matchAll(/data-track-name=["']([^"']+)["'][\s\S]*?data-track-artist-name=["']([^"']+)["']/gi)];
    const tracks: Track[] = rows.map((r, i) => ({ id: `lastfm:loved:${i}:${r[1]}`, source: "youtube" as const, title: decodeHtml(r[1]), artist: decodeHtml(r[2]) }));
    if (tracks.length === 0) {
      const links = [...html.matchAll(/\/music\/([^\/?#]+)\/_\/([^\/?#"']+)/gi)];
      const seen = new Set<string>();
      for (const l of links) {
        const artist = decodeURIComponent(l[1]).replace(/\+/g, " ");
        const t = decodeURIComponent(l[2]).replace(/\+/g, " ");
        const key = `${artist}::${t}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tracks.push({ id: `lastfm:loved:${tracks.length}:${t}`, source: "youtube" as const, title: t, artist });
      }
    }
    if (tracks.length === 0) throw new Error("Last.fm has no public playlists. Supported: loved tracks, top tracks, track links, and album links with readable track lists.");
    return { title: loved ? `${user}'s Loved Tracks` : `${user}'s Top Tracks`, source: "lastfm", sourceUrl: url, tracks: tracks.slice(0, 500) };
  }
  throw new Error("Last.fm has no public playlists. Supported: loved tracks, top tracks, track links, and album links.");
}

async function importGenericMusicLink(url: string, source: ImportSource): Promise<ImportedPlaylistResult> {
  if (source === "apple-music") {
    const m = url.match(/\/(?:playlist|album)\/[^/]+\/(?:pl\.)?([A-Za-z0-9.\-]+)/i) || url.match(/[?&]id=(\d+)/);
    const storefront = url.match(/music\.apple\.com\/([a-z]{2})\//i)?.[1] ?? "us";
    if (m) {
      const id = m[1];
      const kind = /\/album\//i.test(url) ? "album" : "playlist";
      const lookup = kind === "album"
        ? `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&entity=song&country=${storefront}`
        : `https://itunes.apple.com/lookup?id=${encodeURIComponent(id.replace(/^pl\./, ""))}&entity=song&country=${storefront}`;
      const res = await tauriFetch(lookup, { headers: { Accept: "application/json" } });
      if (res.ok) {
        const data = await res.json() as any;
        const results = Array.isArray(data?.results) ? data.results : [];
        const collection = results.find((r: any) => r.wrapperType === "collection") ?? results[0];
        const songs = results.filter((r: any) => r.wrapperType === "track" && r.kind === "song");
        if (songs.length > 0) {
          return {
            title: String(collection?.collectionName ?? "Apple Music Playlist"),
            artworkUrl: String(collection?.artworkUrl100 ?? "").replace("100x100bb", "600x600bb") || undefined,
            source,
            sourceUrl: url,
            tracks: songs.map((t: any, i: number) => ({
              id: `apple:track:${t.trackId ?? i}`,
              source: "youtube" as const,
              title: String(t.trackName ?? "Unknown track"),
              artist: String(t.artistName ?? "Unknown artist"),
              album: String(t.collectionName ?? ""),
              durationSec: typeof t.trackTimeMillis === "number" ? Math.round(t.trackTimeMillis / 1000) : undefined,
              artworkUrl: String(t.artworkUrl100 ?? "").replace("100x100bb", "600x600bb") || undefined,
            })),
          };
        }
      }
    }
  }
  const html = await fetchText(url);
  const title = extractMeta(html, "og:title") || extractMeta(html, "twitter:title") || "Imported Playlist";
  const artworkUrl = extractMeta(html, "og:image") || extractMeta(html, "twitter:image");
  const ldTracks = extractJsonLdTracks(html);
  if (ldTracks.length > 0) {
    return {
      title,
      artworkUrl,
      source,
      sourceUrl: url,
      tracks: ldTracks.map((t, i) => ({ id: `${source}:import:${i}:${t.title}`, source: "youtube" as const, title: t.title, artist: t.artist, durationSec: t.durationSec, artworkUrl })),
    };
  }
  const label = source === "tidal" ? "Tidal" : source === "amazon-music" ? "Amazon Music" : source === "yandex-music" ? "Yandex Music" : source === "anghami" ? "Anghami" : "this service";
  throw new Error(`Couldn't read tracks from this ${label} link. Make sure it's a public playlist/album/track link. If the service blocks public access, export the playlist and import it as a file instead.`);
}

export async function importPlaylistFromUrl(rawUrl: string): Promise<ImportedPlaylistResult> {
  const url = rawUrl.trim();
  const source = detectImportSource(url);
  if (!source) {
    throw new Error("Unsupported link. Use Spotify, YouTube/YouTube Music, SoundCloud, Deezer, Apple Music, Tidal, Amazon Music, Yandex Music, Anghami, or Last.fm.");
  }
  if (source === "spotify") {
    const imported = await importSpotifyPlaylist(url);
    if (!imported) throw new Error("Could not import Spotify playlist.");
    return { ...imported, source, sourceUrl: url };
  }
  if (source === "deezer") return importDeezerPlaylist(url);
  if (source === "soundcloud") return importSoundCloudLink(url);
  if (source === "lastfm") return importLastFmLink(url);
  return importGenericMusicLink(url, source);
}

export const __parseForTest = { parseAmberJson, parseM3u, sanitizeFileName, detectImportSource, extractMeta, extractJsonLdTracks };
