import type { Album, Playlist, Track } from "./types";
import { normSimp, normTranslit } from "./searchNormalize";

const NOISE_MODIFIER_PATTERNS: Array<{ queryTerm: RegExp; titleTerm: RegExp }> = [
  { queryTerm: /\bslowed\b/i, titleTerm: /\bslowed\b/i },
  { queryTerm: /\breverb\b/i, titleTerm: /\breverb\b/i },
  { queryTerm: /\bsped\s*up\b/i, titleTerm: /\bsped\s*up\b/i },
  { queryTerm: /\bnightcore\b/i, titleTerm: /\bnightcore\b/i },
  { queryTerm: /\b8d\b/i, titleTerm: /\b8d(?:\s*audio)?\b/i },
  { queryTerm: /\bkaraoke\b/i, titleTerm: /\bkaraoke\b/i },
  { queryTerm: /\binstrumental\b/i, titleTerm: /\binstrumental\b/i },
  { queryTerm: /\bacapella\b/i, titleTerm: /\bacapella\b/i },
  { queryTerm: /\btype\s*beat\b/i, titleTerm: /\btype\s*beat\b/i },
  { queryTerm: /\bremix\b/i, titleTerm: /\bremix\b/i },
  { queryTerm: /\blive\b/i, titleTerm: /\blive(?:\s+(?:at|from|in|session|performance|version))?\b/i },
  { queryTerm: /\bcover\b/i, titleTerm: /\bcover\b/i },
  { queryTerm: /\bbass\s*boosted\b/i, titleTerm: /\bbass\s*boost(?:ed)?\b/i },
];

const UNOFFICIAL_VIDEO_PENALTY_RE =
  /\b(?:lyric\s*video|lyrics?\s*on\s*screen|audio\s*only|unofficial|fan\s*made|snippet|leak(?:ed)?|tiktok\s*version)\b/i;

function stripDecorators(value: string): string {
  return value
    .replace(/\s*[\[(](?:official\s*)?(?:music\s*)?(?:video|visualizer|audio|hd|4k|hq|remaster(?:ed)?|explicit)[\])]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeSearchText(text: string): string[] {
  if (!text) return [];
  const rawTokens = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9\u0600-\u06FF]+/i)
    .map((t) => t.trim())
    .filter(Boolean);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
    const translit = normTranslit(tok);
    if (translit && !seen.has(translit)) {
      seen.add(translit);
      out.push(translit);
    }
  }
  return out;
}

function getRawQueryWords(query: string): string[] {
  return query
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9\u0600-\u06FF]+/i)
    .map((t) => t.trim())
    .filter(Boolean);
}

function computeTokenCoverage(queryWords: string[], haystackTokens: Set<string>, haystackSimp: string): number {
  if (queryWords.length === 0) return 0;
  let matched = 0;
  for (const word of queryWords) {
    const wSimp = normSimp(word);
    const wTrans = normTranslit(word);
    if (
      haystackTokens.has(word) ||
      (wSimp && haystackTokens.has(wSimp)) ||
      (wTrans && haystackTokens.has(wTrans)) ||
      (wSimp.length >= 3 && haystackSimp.includes(wSimp))
    ) {
      matched += 1;
    }
  }
  return matched / queryWords.length;
}

function getVariantSignature(title: string): string {
  const flags: string[] = [];
  if (/\bslowed\b/i.test(title)) flags.push("slowed");
  if (/\breverb\b/i.test(title)) flags.push("reverb");
  if (/\bsped\s*up\b/i.test(title)) flags.push("spedup");
  if (/\bremix\b/i.test(title)) flags.push("remix");
  if (/\binstrumental\b/i.test(title)) flags.push("inst");
  if (/\blive\b/i.test(title)) flags.push("live");
  if (/\bacoustic\b/i.test(title)) flags.push("acoustic");
  return flags.join("+");
}

export interface SearchRankOptions {
  preferredArtistSimp?: string;
  followedArtists?: Set<string>;
  playedArtistCounts?: Map<string, number>;
}

export function scoreTrackRelevance(
  track: Track,
  query: string,
  originalIndex: number,
  options?: SearchRankOptions,
): number {
  const qSimp = normSimp(query);
  const qTrans = normTranslit(query);
  const queryWords = getRawQueryWords(query);

  const cleanTitle = stripDecorators(track.title || "");
  const tSimp = normSimp(cleanTitle);
  const tTrans = normTranslit(cleanTitle);
  const aSimp = normSimp(track.artist || "");
  const aTrans = normTranslit(track.artist || "");
  const combinedSimp = `${tSimp}${aSimp}`;

  let score = Math.max(0, 400 - originalIndex * 18);

  // 1. Direct Title / Title+Artist Matches
  if (qSimp && tSimp === qSimp) {
    score += 4500;
  } else if (qTrans && tTrans === qTrans) {
    score += 4200;
  } else if (qSimp && combinedSimp === qSimp) {
    score += 4100;
  } else if (qSimp && tSimp.startsWith(qSimp)) {
    score += 2600;
  } else if (qTrans && tTrans.startsWith(qTrans)) {
    score += 2300;
  } else if (qSimp && tSimp.includes(qSimp)) {
    score += 1500;
  }

  // 2. Multi-word token matching (e.g. "yeat silk face" -> title "Silk Facë" + artist "Yeat")
  const haystackTokens = new Set([
    ...tokenizeSearchText(cleanTitle),
    ...tokenizeSearchText(track.artist || ""),
    ...tokenizeSearchText(track.album || ""),
  ]);
  const coverage = computeTokenCoverage(queryWords, haystackTokens, `${tSimp} ${aSimp} ${normSimp(track.album || "")}`);
  if (coverage === 1) {
    score += 2200;
  } else if (coverage >= 0.5) {
    score += Math.round(coverage * 1400);
  } else if (queryWords.length > 0 && coverage === 0) {
    score -= 900;
  }

  // 3. Directly playable Official Releases > SoundCloud > Unresolved Spotify catalog > Videos
  if (track.source === "spotify") {
    score += 200;
  } else if (!track.isVideo) {
    score += track.source === "soundcloud" ? 680 : 1200;
  } else {
    score -= coverage === 1 ? 150 : 550;
  }
  if (track.albumId) {
    score += 260;
  }

  const rawTitle = track.title || "";
  for (const mod of NOISE_MODIFIER_PATTERNS) {
    if (mod.titleTerm.test(rawTitle) && !mod.queryTerm.test(query)) {
      score -= 1300;
    }
  }
  if (UNOFFICIAL_VIDEO_PENALTY_RE.test(rawTitle) && !UNOFFICIAL_VIDEO_PENALTY_RE.test(query)) {
    score -= 1100;
  }

  // 4. Artist Affinity & Personalization
  if (options?.preferredArtistSimp) {
    if (aSimp === options.preferredArtistSimp) score += 650;
    else if (aSimp.includes(options.preferredArtistSimp)) score += 350;
  }
  if (options?.followedArtists?.has(aSimp) || (aTrans && options?.followedArtists?.has(aTrans))) {
    score += 320;
  }
  const playedCount = options?.playedArtistCounts?.get(aSimp) || 0;
  if (playedCount > 0) {
    score += Math.min(playedCount * 35, 280);
  }

  return score;
}

export function dedupeAndRankTracks(
  tracks: Track[],
  query: string,
  options?: SearchRankOptions,
): Track[] {
  if (!tracks || tracks.length === 0) return [];
  const scored = tracks.map((track, idx) => ({
    track,
    score: scoreTrackRelevance(track, query, idx, options),
  }));

  scored.sort((a, b) => b.score - a.score);

  const seenKeys = new Set<string>();
  const deduped: Track[] = [];
  for (const item of scored) {
    const t = item.track;
    const baseTitle = normSimp(stripDecorators(t.title || ""));
    const primaryArtist = normSimp((t.artist || "").split(/,|&|feat\.|ft\./i)[0] || "");
    const variant = getVariantSignature(t.title || "");
    const key = baseTitle && primaryArtist ? `${baseTitle}::${primaryArtist}::${variant}` : t.id;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(t);
  }
  return deduped;
}

export function scoreAlbumRelevance(
  album: Album,
  query: string,
  originalIndex: number,
  options?: SearchRankOptions,
): number {
  const qSimp = normSimp(query);
  const qTrans = normTranslit(query);
  const queryWords = getRawQueryWords(query);

  const tSimp = normSimp(album.title || "");
  const tTrans = normTranslit(album.title || "");
  const aSimp = normSimp(album.artist || "");
  const aTrans = normTranslit(album.artist || "");

  let score = Math.max(0, 360 - originalIndex * 16);

  if (qSimp && tSimp === qSimp) score += 4200;
  else if (qTrans && tTrans === qTrans) score += 3900;
  else if (qSimp && tSimp.startsWith(qSimp)) score += 2400;
  else if (qTrans && tTrans.startsWith(qTrans)) score += 2100;
  else if (qSimp && tSimp.includes(qSimp)) score += 1300;

  if (qSimp && aSimp === qSimp) score += 1100;
  else if (qTrans && aTrans === qTrans) score += 950;

  const haystackTokens = new Set([
    ...tokenizeSearchText(album.title || ""),
    ...tokenizeSearchText(album.artist || ""),
  ]);
  const coverage = computeTokenCoverage(queryWords, haystackTokens, `${tSimp} ${aSimp}`);
  if (coverage === 1) score += 2000;
  else if (coverage >= 0.5) score += Math.round(coverage * 1200);

  if (!album.releaseType || album.releaseType === "album") score += 220;

  if (options?.preferredArtistSimp && aSimp === options.preferredArtistSimp) score += 600;
  if (options?.followedArtists?.has(aSimp)) score += 260;

  return score;
}

export function dedupeAndRankAlbums(
  albums: Album[],
  query: string,
  options?: SearchRankOptions,
): Album[] {
  if (!albums || albums.length === 0) return [];
  const scored = albums.map((album, idx) => ({
    album,
    score: scoreAlbumRelevance(album, query, idx, options),
  }));
  scored.sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const out: Album[] = [];
  for (const item of scored) {
    const a = item.album;
    const key = `${normSimp(a.title || "")}::${normSimp(a.artist || "")}` || a.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

export function rankPlaylists(playlists: Playlist[], query: string): Playlist[] {
  if (!playlists || playlists.length === 0) return [];
  const qSimp = normSimp(query);
  const queryWords = getRawQueryWords(query);

  return [...playlists]
    .map((playlist, idx) => {
      const tSimp = normSimp(playlist.title || "");
      let score = Math.max(0, 300 - idx * 14);
      if (qSimp && tSimp === qSimp) score += 3000;
      else if (qSimp && tSimp.startsWith(qSimp)) score += 1800;
      else if (qSimp && tSimp.includes(qSimp)) score += 900;

      const tokens = new Set([
        ...tokenizeSearchText(playlist.title || ""),
        ...tokenizeSearchText(playlist.owner || ""),
      ]);
      const cov = computeTokenCoverage(queryWords, tokens, tSimp);
      score += Math.round(cov * 1500);
      if (playlist.isSaved) score += 400;
      return { playlist, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((item) => item.playlist);
}
