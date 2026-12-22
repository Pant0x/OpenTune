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

/**
 * Imports a Spotify playlist or album by public URL without requiring login.
 * Parses the public embed widget metadata and tracks directly.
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
  const embedUrl = `https://open.spotify.com/embed/${type}/${id}`;

  let html: string;
  try {
    const response = await tauriFetch(embedUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      },
    });
    if (!response.ok) {
      throw new Error(`Spotify embed returned ${response.status}`);
    }
    html = await response.text();
  } catch (error) {
    logInternalWarn("importSpotifyPlaylist fetch error", { error: String(error), embedUrl });
    throw new Error("Unable to connect to Spotify. Please check the playlist URL or your connection.");
  }

  let title = "Spotify Playlist";
  let artworkUrl: string | undefined;
  const tracks: Track[] = [];

  // Try extracting from __NEXT_DATA__ if available
  const nextDataMatch = html.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i);
  if (nextDataMatch && nextDataMatch[1]) {
    try {
      const nextData = JSON.parse(nextDataMatch[1]);
      const entity = nextData.props?.pageProps?.state?.data?.entity;
      if (entity) {
        title = entity.name || entity.title || title;

        // Choose the highest-resolution image from visualIdentity or coverArt
        const visualImages: Array<{ url?: string; maxWidth?: number; maxHeight?: number }> =
          Array.isArray(entity.visualIdentity?.image) ? entity.visualIdentity.image : [];
        if (visualImages.length > 0) {
          const sorted = [...visualImages].sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0));
          if (sorted[0]?.url) artworkUrl = sorted[0].url;
        }
        if (!artworkUrl) {
          artworkUrl = entity.coverArt?.sources?.[0]?.url || entity.images?.[0]?.url;
        }

        const rawList = entity.trackList || entity.tracks;
        const trackList = Array.isArray(rawList)
          ? rawList
          : type === "track" && (entity.title || entity.name)
            ? [entity]
            : [];

        for (let i = 0; i < trackList.length; i++) {
          const t = trackList[i];
          const trackTitle = t.title || t.name;
          if (!trackTitle) continue;

          const trackArtists =
            (Array.isArray(t.artists) ? t.artists : [])
              .map((a: any) => (typeof a === "string" ? a : a?.name))
              .filter(Boolean)
              .join(", ") ||
            t.subtitle ||
            "Unknown artist";

          const durationSec =
            typeof t.duration === "number"
              ? Math.round(t.duration / 1000)
              : typeof t.durationMs === "number"
                ? Math.round(t.durationMs / 1000)
                : undefined;

          const rawTrackUri = t.uri || t.id || `${id}_${i}`;
          const cleanTrackId = String(rawTrackUri).replace(/^spotify:track:/, "").replace(/^spotify:/, "");

          const parsedArtists = Array.isArray(t.artists) && t.artists.length > 0
            ? t.artists.map((a: any) => ({
                id: typeof a === "object" ? a.id ?? "" : "",
                name: typeof a === "string" ? a : a?.name ?? "",
              }))
            : trackArtists
                .split(/,\s*|\s*&\s*|\s+feat\.?\s+|\s+ft\.?\s+/i)
                .map((name: string) => name.trim())
                .filter(Boolean)
                .map((name: string) => ({ id: "", name }));

          tracks.push({
            id: `spotify:track:${cleanTrackId}`,
            source: "spotify",
            title: trackTitle,
            artist: trackArtists,
            album: title,
            durationSec,
            artworkUrl,
            artists: parsedArtists,
          });
        }
      }
    } catch {
      // Fallback to HTML DOM parsing
    }
  }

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

  return { title, tracks, artworkUrl };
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
