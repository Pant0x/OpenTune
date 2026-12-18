import { tauriFetch } from "../datasource/youtube/tauriFetch";
import {
  isLyricsArtistMatch,
  isLyricsTitleMatch,
  isSectionHeaderLine,
  stripSectionHeaderPrefix,
  unmaskProfanity,
} from "../internal/lyricsCensor";
import { logInternalWarn } from "../internal/logging";
import { getGeniusAccessToken } from "../ui/settings/externalApis";
import { searchGeniusOfficialApi } from "./ExternalMusicApis";

export interface GeniusAnnotation {
  id: number;
  fragment: string;
  explanation: string;
  votes: number;
  verified: boolean;
}

export interface GeniusSongInsights {
  songId: number;
  title: string;
  artist: string;
  url: string;
  headerImageUrl?: string;
  album?: string;
  releaseDate?: string;
  about?: string;
  producers: string[];
  writers: string[];
  annotations: GeniusAnnotation[];
  lyricsLines?: string[];
}

interface GeniusSearchHit {
  result?: {
    id?: number;
    title?: string;
    full_title?: string;
    url?: string;
    header_image_url?: string;
    song_art_image_url?: string;
    primary_artist?: { name?: string };
    release_date_for_display?: string;
  };
}

const GENIUS_HEADERS: Record<string, string> = {
  Accept: "application/json, text/html",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
};

const insightsCache = new Map<string, GeniusSongInsights | null>();
const lyricsCache = new Map<string, string[] | null>();

export function buildGeniusSearchUrl(artist: string, title: string): string {
  const cleanedTitle = cleanLookup(title);
  const splitMatch = cleanedTitle.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const parts = splitMatch
    ? [splitMatch[1].trim(), splitMatch[2].trim()]
    : [artist, cleanedTitle || title]
        .map((part) => part?.trim())
        .filter((part): part is string => Boolean(part));
  const query = `!ducky site:genius.com ${parts.join(" ")}`.trim();
  return `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
}

function cleanLookup(text: string): string {
  return text
    .replace(/\s*[\[(](?:official\s*)?(?:music\s*)?(?:video|visualizer|audio|lyrics?|remaster(?:ed)?|explicit|feat\.?[^\])]*|ft\.?[^\])]*|prod\.?[^\])]*|slowed[^\])]*|sped\s*up[^\])]*|unreleased|leak(?:ed)?)[^\])]*[\])]/gi, " ")
    .replace(/\s+-\s+(?:official\s*)?(?:music\s*)?(?:video|visualizer|audio|lyrics?).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeHtmlEntities(text: string): string {
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(text, "text/html");
    return doc.documentElement.textContent ?? text;
  }
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");
}

function extractLyricsFromGeniusHtml(html: string): string[] {
  if (!html) return [];
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const containers = [...doc.querySelectorAll('[data-lyrics-container="true"]')];
    if (containers.length > 0) {
      const lines: string[] = [];
      for (const container of containers) {
        // Remove Genius non-lyric header/annotation chrome inside containers
        for (const el of container.querySelectorAll('[data-exclude-from-selection="true"]')) {
          el.remove();
        }
        const cloneHtml = container.innerHTML
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(/<\/(?:p|div|li)>/gi, "\n");
        const stripped = decodeHtmlEntities(cloneHtml.replace(/<[^>]+>/g, ""));
        for (const rawLine of stripped.split(/\r?\n/)) {
          const trimmed = rawLine.trim();
          if (!trimmed) continue;
          if (isSectionHeaderLine(trimmed)) continue;
          const clean = unmaskProfanity(stripSectionHeaderPrefix(trimmed));
          if (clean && !/^\[.*?\]$/.test(clean)) {
            lines.push(clean);
          }
        }
      }
      return lines;
    }
  }
  return [];
}

export class GeniusService {
  static async searchSong(title: string, artist: string): Promise<GeniusSearchHit["result"] | null> {
    const cleanTitle = cleanLookup(title);
    const primaryArtist = cleanLookup(artist.split(/,|&|feat\.|ft\./i)[0] || artist);
    const query = [cleanTitle, primaryArtist].filter(Boolean).join(" ").trim();
    if (!query) return null;

    const expectedArtists = [artist, primaryArtist].filter(Boolean);
    const officialToken = getGeniusAccessToken();
    if (officialToken) {
      const officialHits = await searchGeniusOfficialApi(query, officialToken);
      const officialMatch = officialHits.find((song) => {
        if (!song?.id || !song.title) return false;
        const titleOk = isLyricsTitleMatch(title, song.title) || isLyricsTitleMatch(cleanTitle, song.title);
        const artistName = song.primary_artist?.name ?? "";
        const artistOk = !artistName || expectedArtists.length === 0 || isLyricsArtistMatch(expectedArtists, artistName);
        return titleOk && artistOk;
      });
      if (officialMatch) return officialMatch;
      if (officialHits[0]) return officialHits[0];
    }

    try {
      const url = `https://genius.com/api/search/multi?per_page=5&q=${encodeURIComponent(query)}`;
      const res = await tauriFetch(url, { headers: GENIUS_HEADERS, timeoutMs: 4500 });
      if (!res.ok) return null;

      const json = (await res.json()) as {
        response?: {
          sections?: Array<{ type?: string; hits?: GeniusSearchHit[] }>;
        };
      };

      const sections = json.response?.sections ?? [];
      const hits: GeniusSearchHit[] = [];
      for (const sec of sections) {
        if (sec.type === "song" || sec.type === "top_hit") {
          hits.push(...(sec.hits ?? []));
        }
      }

      const matched = hits.find((hit) => {
        const song = hit.result;
        if (!song?.id || !song.title) return false;
        const titleOk = isLyricsTitleMatch(title, song.title) || isLyricsTitleMatch(cleanTitle, song.title);
        const artistName = song.primary_artist?.name ?? "";
        const artistOk = !artistName || expectedArtists.length === 0 || isLyricsArtistMatch(expectedArtists, artistName);
        return titleOk && artistOk;
      });

      return matched?.result ?? hits[0]?.result ?? null;
    } catch (err) {
      logInternalWarn("GeniusService.searchSong failed", {
        query,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  static async getSongInsights(title: string, artist: string): Promise<GeniusSongInsights | null> {
    const cacheKey = `${cleanLookup(title).toLowerCase()}::${cleanLookup(artist).toLowerCase()}`;
    if (insightsCache.has(cacheKey)) {
      return insightsCache.get(cacheKey) ?? null;
    }

    const hit = await this.searchSong(title, artist);
    if (!hit?.id || !hit.url) {
      insightsCache.set(cacheKey, null);
      return null;
    }

    try {
      const [songRes, refRes] = await Promise.all([
        tauriFetch(`https://genius.com/api/songs/${hit.id}?text_format=plain`, {
          headers: GENIUS_HEADERS,
          timeoutMs: 4500,
        }).catch(() => null),
        tauriFetch(`https://genius.com/api/referents?song_id=${hit.id}&per_page=8&text_format=plain`, {
          headers: GENIUS_HEADERS,
          timeoutMs: 4500,
        }).catch(() => null),
      ]);

      let about: string | undefined;
      let album: string | undefined;
      let releaseDate = hit.release_date_for_display;
      let headerImageUrl = hit.song_art_image_url || hit.header_image_url;
      let producers: string[] = [];
      let writers: string[] = [];

      if (songRes?.ok) {
        const songJson = (await songRes.json()) as {
          response?: {
            song?: {
              description?: { plain?: string };
              album?: { name?: string };
              release_date_for_display?: string;
              song_art_image_url?: string;
              header_image_url?: string;
              producer_artists?: Array<{ name?: string }>;
              writer_artists?: Array<{ name?: string }>;
            };
          };
        };
        const song = songJson.response?.song;
        if (song) {
          const rawAbout = song.description?.plain?.trim();
          if (rawAbout && rawAbout !== "?" && rawAbout.length > 2) {
            about = rawAbout;
          }
          album = song.album?.name ?? album;
          releaseDate = song.release_date_for_display ?? releaseDate;
          headerImageUrl = song.song_art_image_url || song.header_image_url || headerImageUrl;
          producers = (song.producer_artists ?? []).map((p) => p.name).filter((n): n is string => Boolean(n));
          writers = (song.writer_artists ?? []).map((w) => w.name).filter((n): n is string => Boolean(n));
        }
      }

      const annotations: GeniusAnnotation[] = [];
      if (refRes?.ok) {
        const refJson = (await refRes.json()) as {
          response?: {
            referents?: Array<{
              id?: number;
              fragment?: string;
              annotations?: Array<{
                body?: { plain?: string };
                votes_total?: number;
                verified?: boolean;
              }>;
            }>;
          };
        };
        for (const ref of refJson.response?.referents ?? []) {
          const fragment = ref.fragment?.trim();
          const topAnn = ref.annotations?.[0];
          const explanation = topAnn?.body?.plain?.trim();
          if (!fragment || !explanation) continue;
          annotations.push({
            id: ref.id ?? annotations.length,
            fragment,
            explanation,
            votes: topAnn?.votes_total ?? 0,
            verified: Boolean(topAnn?.verified),
          });
        }
      }

      const insights: GeniusSongInsights = {
        songId: hit.id,
        title: hit.title || title,
        artist: hit.primary_artist?.name || artist,
        url: hit.url,
        headerImageUrl,
        album,
        releaseDate,
        about,
        producers,
        writers,
        annotations: annotations.slice(0, 6),
      };
      insightsCache.set(cacheKey, insights);
      return insights;
    } catch (err) {
      logInternalWarn("GeniusService.getSongInsights failed", {
        songId: hit.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  static async fetchLyricsLines(title: string, artist: string): Promise<string[] | null> {
    const cacheKey = `${cleanLookup(title).toLowerCase()}::${cleanLookup(artist).toLowerCase()}`;
    if (lyricsCache.has(cacheKey)) {
      return lyricsCache.get(cacheKey) ?? null;
    }

    const hit = await this.searchSong(title, artist);
    if (!hit?.url) {
      lyricsCache.set(cacheKey, null);
      return null;
    }

    try {
      const pageRes = await tauriFetch(hit.url, {
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "User-Agent": GENIUS_HEADERS["User-Agent"]!,
        },
        timeoutMs: 5000,
      });
      if (!pageRes.ok) {
        lyricsCache.set(cacheKey, null);
        return null;
      }
      const html = await pageRes.text();
      const lines = extractLyricsFromGeniusHtml(html);
      const result = lines.length > 0 ? lines : null;
      lyricsCache.set(cacheKey, result);
      return result;
    } catch (err) {
      logInternalWarn("GeniusService.fetchLyricsLines failed", {
        url: hit.url,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }
}
