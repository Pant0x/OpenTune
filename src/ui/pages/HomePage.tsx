import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import type { Album, Artist, BrowseShelf, Playlist, Track } from "../../datasource/types";
import type { LibraryController, LibraryState } from "../../player/LibraryController";
import { type PlayerControllerActions, shallowEqual, usePlayerSelector } from "../../player/playerStore";
import type { SearchController } from "../../player/SearchController";
import type { HomeDestinationHandlers } from "../components/HomeDestinations";
import { PlaylistArtwork } from "../components/PlaylistArtwork";
import { TrackArtwork } from "../components/TrackArtwork";
import { usePlaylistContextMenu } from "../components/PlaylistContextMenu";
import { useTrackContextMenu } from "../components/TrackContextMenu";
import { AlbumGridSkeleton } from "../components/Skeleton";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  HeartActiveIcon,
  HeartIcon,
  MenuDotsIcon,
  PauseActiveIcon,
  PlayActiveIcon,
} from "@/ui/icons";
import { getVideoArtworkFallback, isVideoThumbnailUrl } from "../../datasource/youtube/artwork";
import { useSpotifyTrackCover } from "../../services/SpotifyService";
import {
  buildLocalWaveTracks,
  buildPersonalizedWave,
  getCachedWaveTracks,
} from "../../player/myWaveEngine";
import { getLocalPlaylistItems, subscribeToLocalPlaylists } from "../../player/localPlaylists";
import { type PlayHistoryEntry, usePlayHistory } from "../../player/playHistory";
import { friendsListeningService } from "../../lib/friendsListeningService";
import { useT } from "../settings/i18n";

interface PinnedSectionSpec {
  id: string;
  title: string;
  matchPatterns: RegExp[];
  browseTarget?: { browseId: string; title: string };
  fallbackQuery: string;
  fallbackType: "song" | "album" | "playlist";
}

/**
 * Clean music-only Home Page sections.
 * Powers Top Albums, Listening right now / Quick picks, Jump back in, Albums for you,
 * and curated music shelves underneath (no videos, podcasts, recaps, or community spam).
 */
function isCleanMusicTrack(track: Track | null | undefined): boolean {
  if (!track?.id || !track.title) return false;
  if (typeof track.durationSec === "number" && track.durationSec > 540) return false;
  if (/\b(top hits|playlist|compilation|full album|\d+\s*hours?|best .* songs|trending songs|new single|free download|type beat|karaoke|instrumental cover)\b/i.test(track.title)) {
    return false;
  }
  if (/\*\*/.test(track.title)) return false;
  return true;
}

const PINNED_SECTIONS: PinnedSectionSpec[] = [
  {
    id: "trending-songs-for-you",
    title: "Top picks",
    matchPatterns: [/trending songs/i, /trending/i, /charts/i, /top songs/i, /today's hits/i, /top picks/i],
    browseTarget: { browseId: "FEmusic_charts", title: "Charts" },
    fallbackQuery: "billboard hot 100 official audio",
    fallbackType: "song",
  },
  {
    id: "for-you",
    title: "For you",
    matchPatterns: [/^for you$/i, /made for you/i, /recommended for you/i],
    fallbackQuery: "new popular singles official audio",
    fallbackType: "song",
  },
  {
    id: "albums-for-you",
    title: "Albums for you",
    matchPatterns: [/albums for you/i, /recommended albums/i, /popular albums/i, /albums & singles/i, /singles & eps/i, /^albums$/i],
    fallbackQuery: "popular music albums",
    fallbackType: "album",
  },
  {
    id: "quick-picks",
    title: "Quick picks",
    matchPatterns: [/^quick picks/i, /start radio/i, /اختيارات سريعة/i],
    fallbackQuery: "popular songs hits official audio",
    fallbackType: "song",
  },
  {
    id: "from-your-library",
    title: "From your library",
    matchPatterns: [/from your library/i, /your library/i, /^library$/i],
    browseTarget: { browseId: "FEmusic_library", title: "From your library" },
    fallbackQuery: "",
    fallbackType: "playlist",
  },
];

const HOME_SHELVES_STORAGE_KEY = "opentune_home_shelves_v5";

interface PersistedHomeShelves {
  shelves: BrowseShelf[];
  tasteSeedKey?: string;
}

function loadPersistedHomeShelves(): PersistedHomeShelves | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(HOME_SHELVES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.shelves) && parsed.shelves.length > 0) {
      return {
        shelves: parsed.shelves as BrowseShelf[],
        tasteSeedKey: typeof parsed?.tasteSeedKey === "string" ? parsed.tasteSeedKey : undefined,
      };
    }
  } catch {}
  return null;
}

function persistHomeShelves(shelves: BrowseShelf[], tasteSeedKey: string): void {
  if (typeof localStorage === "undefined" || shelves.length === 0) return;
  try {
    localStorage.setItem(
      HOME_SHELVES_STORAGE_KEY,
      JSON.stringify({ shelves, tasteSeedKey, updatedAt: Date.now() }),
    );
  } catch {}
}

const persistedHomeCache = loadPersistedHomeShelves();
let cachedRealHomeShelves: BrowseShelf[] | null = persistedHomeCache?.shelves ?? null;
let cachedHomeTasteKey: string | undefined = persistedHomeCache?.tasteSeedKey;
const cachedFallbackShelves = new Map<string, BrowseShelf>();

interface ListeningTasteProfile {
  topArtists: string[];
  topArtistScores: Map<string, number>;
  recentNonLocalTracks: Track[];
  knownTrackIds: Set<string>;
  knownTrackKeys: Set<string>;
  albumListenCounts: Map<string, number>;
  tasteSeedKey: string;
  artistSignature: string;
}

function artistMatchesTarget(returnedArtist: string | undefined, targetArtist: string): boolean {
  const retNorm = normalizeTextKey(returnedArtist);
  const tgtNorm = normalizeTextKey(targetArtist);
  if (!retNorm || !tgtNorm) return false;
  if (retNorm === tgtNorm) return true;
  const retPrimary = normalizeTextKey(extractPrimaryArtist(returnedArtist ?? ""));
  return retPrimary === tgtNorm || retPrimary.includes(tgtNorm) || tgtNorm.includes(retPrimary);
}

function isValidRecommendedArtistName(artist: string | undefined): boolean {
  const clean = (artist ?? "").trim();
  if (!clean) return false;
  if (/^(unknown artist|various artists|topic|auto-generated|soundcloud)$/i.test(clean)) return false;
  if (/\.(com|net|org|ru|tv|gg)|♪|♫/i.test(clean)) return false;
  return true;
}

function extractPrimaryArtist(artist: string): string {
  return artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]?.trim() ?? "";
}

function normalizeTextKey(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();
}

function trackIdentityKey(track: { title?: string; artist?: string }): string {
  return `${normalizeTextKey(track.title)}::${normalizeTextKey(extractPrimaryArtist(track.artist ?? ""))}`;
}

function computeListeningProfile(
  historyEntries: PlayHistoryEntry[],
  libraryState: LibraryState,
): ListeningTasteProfile {
  const artistScores = new Map<string, { displayName: string; score: number }>();
  const bumpArtist = (rawArtist: string | undefined, weight: number) => {
    if (!rawArtist) return;
    const clean = extractPrimaryArtist(rawArtist);
    if (!clean || /^unknown artist$/i.test(clean) || /^various artists$/i.test(clean)) return;
    const key = clean.toLowerCase();
    const existing = artistScores.get(key);
    if (existing) {
      existing.score += weight;
    } else {
      artistScores.set(key, { displayName: clean, score: weight });
    }
  };

  const historyTracks = historyEntries.map((entry) => entry.track);
  const likedSongs = libraryState.library?.likedSongs ?? [];
  const ytRecent = libraryState.library?.recentlyPlayed ?? [];
  const followedArtists = libraryState.library?.artists ?? [];

  historyTracks.slice(0, 60).forEach((t, idx) => bumpArtist(t.artist, Math.max(1.2, 4.2 - idx * 0.07)));
  likedSongs.slice(0, 60).forEach((t, idx) => bumpArtist(t.artist, Math.max(1.0, 3.0 - idx * 0.04)));
  ytRecent.slice(0, 40).forEach((t, idx) => bumpArtist(t.artist, Math.max(0.8, 2.4 - idx * 0.05)));
  followedArtists.slice(0, 20).forEach((a) => bumpArtist(a.name, 3.6));

  const rankedArtists = Array.from(artistScores.entries()).sort((a, b) => b[1].score - a[1].score);
  const topArtists = rankedArtists.slice(0, 6).map(([, value]) => value.displayName);
  const topArtistScores = new Map(rankedArtists.map(([key, value]) => [key, value.score]));

  const knownTrackIds = new Set<string>();
  const knownTrackKeys = new Set<string>();
  const albumSongSets = new Map<string, Set<string>>();

  for (const t of [...historyTracks, ...likedSongs, ...ytRecent]) {
    if (!t?.id) continue;
    knownTrackIds.add(t.id);
    const tKey = trackIdentityKey(t);
    if (tKey !== "::") knownTrackKeys.add(tKey);
    const albKey = normalizeTextKey(t.album);
    if (albKey && albKey.length >= 2) {
      let songSet = albumSongSets.get(albKey);
      if (!songSet) {
        songSet = new Set<string>();
        albumSongSets.set(albKey, songSet);
      }
      songSet.add(tKey !== "::" ? tKey : t.id);
    }
  }

  const albumListenCounts = new Map<string, number>();
  for (const [albKey, songSet] of albumSongSets.entries()) {
    albumListenCounts.set(albKey, songSet.size);
  }

  const recentNonLocalTracks: Track[] = [];
  const seenTrackIds = new Set<string>();
  for (const t of [...historyTracks, ...likedSongs, ...ytRecent]) {
    if (!t?.id || t.source === "local" || seenTrackIds.has(t.id)) continue;
    seenTrackIds.add(t.id);
    recentNonLocalTracks.push(t);
    if (recentNonLocalTracks.length >= 20) break;
  }

  const artistSeed = topArtists.slice(0, 5).map((a) => a.toLowerCase()).sort().join(",");
  const artistSignature = `${artistSeed}|${followedArtists.length}`;
  const trackSeed = recentNonLocalTracks.slice(0, 4).map((t) => t.id).join(",");
  const tasteSeedKey = `${artistSeed}|${trackSeed}|${likedSongs.length}|${followedArtists.length}`;

  return {
    topArtists,
    topArtistScores,
    recentNonLocalTracks,
    knownTrackIds,
    knownTrackKeys,
    albumListenCounts,
    tasteSeedKey,
    artistSignature,
  };
}

interface HomePageProps {
  tabId: string;
  playerController: PlayerControllerActions;
  libraryController: LibraryController;
  libraryState: LibraryState;
  searchController: SearchController;
  onSignIn: () => Promise<void>;
  destinations?: HomeDestinationHandlers;
  onOpenAlbum?: (album: Album) => void;
  onOpenArtist?: (artist: Artist) => void;
  onOpenPlaylist?: (playlist: Playlist) => void;
  onOpenReleases?: () => void;
}

function splitMixedShelves(rawShelves: BrowseShelf[]): BrowseShelf[] {
  const result: BrowseShelf[] = [];
  for (const s of rawShelves) {
    if (s.tracks.length > 0 && (s.albums.length > 0 || s.playlists.length > 0 || s.artists.length > 0)) {
      result.push({
        title: s.title,
        tracks: s.tracks,
        albums: [],
        playlists: [],
        artists: [],
        links: s.links,
      });
      if (s.albums.length > 0) {
        result.push({
          title: `${s.title} — Albums`,
          tracks: [],
          albums: s.albums,
          playlists: [],
          artists: [],
          links: [],
        });
      }
      if (s.playlists.length > 0) {
        result.push({
          title: `${s.title} — Playlists`,
          tracks: [],
          albums: [],
          playlists: s.playlists,
          artists: [],
          links: [],
        });
      }
      if (s.artists.length > 0) {
        result.push({
          title: `${s.title} — Artists`,
          tracks: [],
          albums: [],
          playlists: [],
          artists: s.artists,
          links: [],
        });
      }
    } else {
      result.push(s);
    }
  }
  return result;
}

const PERSONALIZED_SECTION_IDS = new Set([
  "for-you",
  "albums-for-you",
  "quick-picks",
]);

function buildPinnedShelves(
  ytShelves: BrowseShelf[],
  libraryState: LibraryState,
  fallbackMap: Map<string, BrowseShelf>,
  localPlaylists: Playlist[] = [],
  preferPersonalized = false,
): { shelves: BrowseShelf[]; matchedIds: Set<string> } {
  const result: BrowseShelf[] = [];
  const matchedIds = new Set<string>();
  const usedYtIndices = new Set<number>();

  for (const section of PINNED_SECTIONS) {
    // 1. Account Library (include Liked Music, local custom playlists & remote playlists)
    if (section.id === "from-your-library") {
      const likedSongs = libraryState.library?.likedSongs ?? [];
      const userPlaylists = (libraryState.library?.playlists ?? []).filter(
        (p) => p.id !== "SE" && !p.id.startsWith("MPSP") && !/^episodes for later$/i.test(p.title.trim()),
      );
      const userAlbums = libraryState.library?.albums ?? [];

      const likedPlaylist: Playlist | null = likedSongs.length > 0 ? {
        id: "LM",
        title: "Liked Music",
        owner: "Auto playlist",
        artworkUrl: likedSongs[0]?.artworkUrl,
        kind: "liked-songs",
      } : null;

      const combinedPlaylists: Playlist[] = [];
      const seenPlaylistIds = new Set<string>();
      for (const pl of [
        ...(likedPlaylist ? [likedPlaylist] : []),
        ...localPlaylists,
        ...userPlaylists,
      ]) {
        if (!pl?.id || seenPlaylistIds.has(pl.id)) continue;
        seenPlaylistIds.add(pl.id);
        combinedPlaylists.push(pl);
      }

      if (combinedPlaylists.length > 0 || userAlbums.length > 0 || likedSongs.length > 0) {
        result.push({
          title: section.title,
          tracks: likedSongs.slice(0, 10),
          albums: userAlbums.slice(0, 10),
          playlists: combinedPlaylists.slice(0, 16),
          artists: [],
          links: [],
        });
        matchedIds.add(section.id);
      }
      continue;
    }

    // 1b. Prefer personalized listening-based shelves when user has listening history
    if (preferPersonalized && PERSONALIZED_SECTION_IDS.has(section.id)) {
      const personalizedShelf = fallbackMap.get(section.id);
      if (personalizedShelf) {
        result.push({ ...personalizedShelf, title: section.title });
        matchedIds.add(section.id);
        continue;
      }
    }

    // 2. Match from YouTube Music Home browse feed (from Innertube continuations)
    let matchedFromYt: BrowseShelf | null = null;
    for (let i = 0; i < ytShelves.length; i++) {
      if (usedYtIndices.has(i)) continue;
      const candidate = ytShelves[i];
      if (section.matchPatterns.some((p) => p.test(candidate.title))) {
        if (section.id === "trending-songs-for-you" && (!candidate.tracks || candidate.tracks.length === 0)) {
          continue;
        }
        matchedFromYt = { ...candidate, title: section.title };
        usedYtIndices.add(i);
        break;
      }
    }

    if (matchedFromYt) {
      if (section.id === "new-releases") {
        const subscribedArtistNames = new Set(
          (libraryState.library?.artists ?? []).map((a) => a.name.trim().toLowerCase())
        );
        if (subscribedArtistNames.size > 0 && matchedFromYt.albums.length > 0) {
          const sortedAlbums = [...matchedFromYt.albums].sort((a, b) => {
            const aSub = subscribedArtistNames.has((a.artist || "").trim().toLowerCase()) ? 1 : 0;
            const bSub = subscribedArtistNames.has((b.artist || "").trim().toLowerCase()) ? 1 : 0;
            return bSub - aSub;
          });
          matchedFromYt = { ...matchedFromYt, albums: sortedAlbums };
        }
      }
      result.push(matchedFromYt);
      matchedIds.add(section.id);
      continue;
    }

    // 2b. Secondary match: if section is "albums-for-you" and no name matched, check for any unused shelf that contains primarily albums
    if (section.id === "albums-for-you") {
      for (let i = 0; i < ytShelves.length; i++) {
        if (usedYtIndices.has(i)) continue;
        const candidate = ytShelves[i];
        if (candidate.albums.length > 0 && candidate.tracks.length === 0) {
          result.push({ ...candidate, title: section.title });
          usedYtIndices.add(i);
          matchedIds.add(section.id);
          matchedFromYt = candidate;
          break;
        }
      }
      if (matchedFromYt) continue;

      if (libraryState.library?.albums && libraryState.library.albums.length > 0) {
        result.push({
          title: section.title,
          tracks: [],
          albums: libraryState.library.albums.slice(0, 16),
          playlists: [],
          artists: [],
          links: [],
        });
        matchedIds.add(section.id);
        continue;
      }
    }

    // 3. Cached or dynamically fetched fallback shelf
    const fallbackShelf = fallbackMap.get(section.id);
    if (fallbackShelf) {
      result.push({ ...fallbackShelf, title: section.title });
      matchedIds.add(section.id);
    }
  }

  return { shelves: result, matchedIds };
}

export function HomePage({
  tabId: _tabId,
  playerController,
  libraryController,
  libraryState,
  searchController,
  onSignIn: _onSignIn,
  destinations,
  onOpenAlbum,
  onOpenArtist,
  onOpenPlaylist,
  onOpenReleases,
}: HomePageProps) {
  useTrackContextMenu();
  const t = useT();
  const historyEntries = usePlayHistory();
  const localPlaylists = useSyncExternalStore(
    subscribeToLocalPlaylists,
    getLocalPlaylistItems,
    getLocalPlaylistItems,
  );
  const tasteProfile = useMemo(
    () => computeListeningProfile(historyEntries, libraryState),
    [historyEntries, libraryState],
  );
  const [homeShelves, setHomeShelves] = useState<BrowseShelf[]>(() => cachedRealHomeShelves ?? []);
  const [isLoadingHomeShelves, setIsLoadingHomeShelves] = useState(
    () => !cachedRealHomeShelves || cachedRealHomeShelves.length === 0,
  );

  const lastAccountRef = useRef<string | undefined>(libraryState.library?.account?.name);
  const tasteProfileRef = useRef(tasteProfile);
  tasteProfileRef.current = tasteProfile;
  const localPlaylistsRef = useRef(localPlaylists);
  localPlaylistsRef.current = localPlaylists;
  const libraryStateRef = useRef(libraryState);
  libraryStateRef.current = libraryState;

  // Invalidate cached home shelves ONLY on account change or sign out
  if (lastAccountRef.current !== libraryState.library?.account?.name) {
    cachedRealHomeShelves = null;
    cachedHomeTasteKey = undefined;
    cachedFallbackShelves.clear();
    lastAccountRef.current = libraryState.library?.account?.name;
  }

  useEffect(() => {
    let active = true;

    async function loadHomeFeed() {
      const currentProfile = tasteProfileRef.current;
      const currentLibState = libraryStateRef.current;
      const currentLocalPlaylists = localPlaylistsRef.current;
      const hasPersonalTaste =
        currentProfile.topArtists.length > 0 || currentProfile.recentNonLocalTracks.length > 0;
      const artistTasteChanged =
        cachedHomeTasteKey !== undefined && cachedHomeTasteKey !== currentProfile.artistSignature;

      if (!cachedRealHomeShelves || cachedRealHomeShelves.length === 0) {
        setIsLoadingHomeShelves(true);
      }

      try {
        const homePage = await libraryController.getBrowsePage("home").catch(() => null);
        if (!active) return;

        const ytShelves = homePage ? splitMixedShelves(homePage.shelves) : [];

        // Keep existing personalized shelves rendered — never flash generic anonymous YT shelves
        // when we already have cached shelves or when artistSignature changed.
        if (!cachedRealHomeShelves || cachedRealHomeShelves.length === 0) {
          const { shelves: initialPinned } = buildPinnedShelves(
            ytShelves,
            currentLibState,
            cachedFallbackShelves,
            currentLocalPlaylists,
            hasPersonalTaste,
          );
          if (initialPinned.length > 0 && !hasPersonalTaste) {
            cachedRealHomeShelves = initialPinned;
            setHomeShelves(initialPinned);
          }
        }

        const missingSections = PINNED_SECTIONS.filter((sec) => {
          if (sec.id === "from-your-library") return false;
          if (artistTasteChanged && PERSONALIZED_SECTION_IDS.has(sec.id)) return true;
          if (hasPersonalTaste && PERSONALIZED_SECTION_IDS.has(sec.id) && !cachedFallbackShelves.has(sec.id)) {
            return true;
          }
          if (!cachedFallbackShelves.has(sec.id)) return true;
          return false;
        });

        if (missingSections.length > 0) {
          const topArtist =
            currentProfile.topArtists[0] ||
            currentLibState.library?.likedSongs?.[0]?.artist ||
            currentLibState.library?.recentlyPlayed?.[0]?.artist;

          // Fetch related tracks ONCE and share across For you + Albums for you + Quick picks
          const seedTracks = currentProfile.recentNonLocalTracks.slice(0, 3);
          const sharedRelatedLists = hasPersonalTaste
            ? await Promise.all(
                seedTracks.map((seed) =>
                  libraryController.getRelated(seed).catch(() => [] as BrowseShelf[]),
                ),
              )
            : [];
          if (!active) return;

          const relatedTracksPool = sharedRelatedLists
            .flat()
            .flatMap((shelf) => shelf.tracks ?? [])
            .filter(isCleanMusicTrack);

          // Discover outside/similar artists strictly from verified YouTube related tracks
          const topArtistLowerSet = new Set(currentProfile.topArtists.map((a) => a.toLowerCase()));
          const outsideArtists: string[] = [];
          const seenOutside = new Set<string>();
          for (const tr of relatedTracksPool) {
            if (!isValidRecommendedArtistName(tr.artist)) continue;
            const pa = extractPrimaryArtist(tr.artist || "");
            const key = pa.toLowerCase();
            if (!pa || !key || pa.length < 2 || topArtistLowerSet.has(key) || seenOutside.has(key)) continue;
            seenOutside.add(key);
            outsideArtists.push(pa);
            if (outsideArtists.length >= 4) break;
          }

          void Promise.all(
            missingSections.map(async (sec) => {
              try {
                // 1. Top picks — what OpenTune app users listen to the most (live peer activity + most-played tracks & albums)
                if (sec.id === "trending-songs-for-you") {
                  const friendTracks: Track[] = friendsListeningService
                    .getFriendsList()
                    .flatMap((friend) =>
                      friend.track?.id
                        ? [
                            {
                              id: friend.track.id,
                              source: "youtube" as const,
                              title: friend.track.title,
                              artist: friend.track.artist,
                              album: friend.track.album,
                              artworkUrl: friend.track.artworkUrl,
                            },
                          ]
                        : [],
                    );

                  const historyTracks = historyEntries.map((e) => e.track);
                  const ytRecent = currentLibState.library?.recentlyPlayed ?? [];
                  const liked = currentLibState.library?.likedSongs ?? [];

                  // Rank tracks & albums by listening count across app users + local library
                  const trackFreq = new Map<string, { track: Track; score: number }>();
                  const bumpTrack = (t: Track, weight: number) => {
                    if (!isCleanMusicTrack(t)) return;
                    const existing = trackFreq.get(t.id);
                    if (existing) existing.score += weight;
                    else trackFreq.set(t.id, { track: t, score: weight });
                  };
                  friendTracks.forEach((t) => bumpTrack(t, 5));
                  historyTracks.forEach((t) => bumpTrack(t, 2));
                  ytRecent.forEach((t) => bumpTrack(t, 1.5));
                  liked.slice(0, 30).forEach((t) => bumpTrack(t, 1));

                  const topUserTracks = Array.from(trackFreq.values())
                    .sort((a, b) => b.score - a.score)
                    .map((entry) => entry.track)
                    .slice(0, 16);

                  // Also rank saved/most-listened albums from the user's library
                  const albumFreq = new Map<string, { album: Album; score: number }>();
                  for (const alb of currentLibState.library?.albums ?? []) {
                    if (!alb?.id) continue;
                    const normTitle = normalizeTextKey(alb.title);
                    const plays = currentProfile.albumListenCounts.get(normTitle) ?? 0;
                    albumFreq.set(alb.id, { album: alb, score: plays + 1 });
                  }
                  const topUserAlbums = Array.from(albumFreq.values())
                    .sort((a, b) => b.score - a.score)
                    .map((entry) => entry.album)
                    .slice(0, 12);

                  if (topUserTracks.length > 0 || topUserAlbums.length > 0) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: topUserTracks,
                        albums: topUserAlbums,
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                }

                // 2. For you — Queue-style clean tracks from listened artists AND verified similar artists (no junk / no history)
                if (sec.id === "for-you") {
                  const discoveryArtists = Array.from(
                    new Set([...currentProfile.topArtists.slice(0, 3), ...outsideArtists.slice(0, 2)]),
                  ).slice(0, 4);

                  const searchResults = discoveryArtists.length > 0
                    ? await Promise.all(
                        discoveryArtists.map(async (artistName) => {
                          const res = await searchController.searchCategory(artistName, "song").catch(() => null);
                          // Strictly verify the returned artist matches the queried artist (no random uploads!)
                          return (res?.tracks ?? []).filter(
                            (t) => isValidRecommendedArtistName(t.artist) && artistMatchesTarget(t.artist, artistName),
                          );
                        }),
                      )
                    : [];

                  const verifiedRelated = relatedTracksPool.filter(
                    (t) => isValidRecommendedArtistName(t.artist) && Boolean(t.artworkUrl),
                  );

                  // Interleave verified artist tracks + verified related tracks (Queue-style diversity)
                  const buckets: Track[][] = [...searchResults, verifiedRelated];
                  const candidateTracks: Track[] = [];
                  for (let round = 0; round < 10; round++) {
                    for (const bucket of buckets) {
                      if (bucket[round]) candidateTracks.push(bucket[round]);
                    }
                  }

                  const freshTracks: Track[] = [];
                  const seenIds = new Set<string>();
                  const seenKeys = new Set<string>();
                  const perArtist = new Map<string, number>();
                  for (const t of candidateTracks) {
                    if (!isCleanMusicTrack(t) || !t.artworkUrl) continue;
                    // Exclude ALL old / history / liked tracks!
                    if (currentProfile.knownTrackIds.has(t.id)) continue;
                    const tKey = trackIdentityKey(t);
                    if (tKey !== "::" && currentProfile.knownTrackKeys.has(tKey)) continue;
                    if (seenIds.has(t.id) || (tKey !== "::" && seenKeys.has(tKey))) continue;
                    const artistKey = extractPrimaryArtist(t.artist || "").toLowerCase();
                    if ((perArtist.get(artistKey) ?? 0) >= 3 && freshTracks.length < 12) continue;
                    perArtist.set(artistKey, (perArtist.get(artistKey) ?? 0) + 1);
                    seenIds.add(t.id);
                    if (tKey !== "::") seenKeys.add(tKey);
                    freshTracks.push(t);
                    if (freshTracks.length >= 24) break;
                  }

                  if (freshTracks.length > 0) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: freshTracks,
                        albums: [],
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                }

                // 3. Albums for you — strictly verified albums/EPs from listened artists (<= 3 songs heard) + verified outside artists
                if (sec.id === "albums-for-you" && (currentProfile.topArtists.length > 0 || outsideArtists.length > 0)) {
                  const ownArtists = currentProfile.topArtists.slice(0, 3);
                  const recOutside = outsideArtists.slice(0, 3);
                  const [ownAlbumResults, outsideAlbumResults] = await Promise.all([
                    Promise.all(
                      ownArtists.map(async (artistName) => {
                        const res = await searchController.searchCategory(artistName, "album").catch(() => null);
                        return (res?.albums ?? []).filter(
                          (alb) => isValidRecommendedArtistName(alb.artist) && artistMatchesTarget(alb.artist, artistName),
                        );
                      }),
                    ),
                    Promise.all(
                      recOutside.map(async (artistName) => {
                        const res = await searchController.searchCategory(artistName, "album").catch(() => null);
                        return (res?.albums ?? []).filter(
                          (alb) => isValidRecommendedArtistName(alb.artist) && artistMatchesTarget(alb.artist, artistName),
                        );
                      }),
                    ),
                  ]);

                  const ownFiltered: Album[] = [];
                  const seenAlbIds = new Set<string>();
                  for (const list of ownAlbumResults) {
                    for (const alb of list) {
                      if (!alb?.id || seenAlbIds.has(alb.id)) continue;
                      const normTitle = normalizeTextKey(alb.title);
                      const listenedCount = currentProfile.albumListenCounts.get(normTitle) ?? 0;
                      // Exclude albums where user has listened to more than 3 songs
                      if (listenedCount > 3) continue;
                      seenAlbIds.add(alb.id);
                      ownFiltered.push(alb);
                    }
                  }

                  const outsideAlbums: Album[] = [];
                  for (const list of outsideAlbumResults) {
                    for (const alb of list) {
                      if (!alb?.id || seenAlbIds.has(alb.id)) continue;
                      seenAlbIds.add(alb.id);
                      outsideAlbums.push(alb);
                    }
                  }

                  // Interleave own unheard albums (<=3 songs) + outside recommended albums
                  const combined: Album[] = [];
                  const maxLen = Math.max(ownFiltered.length, outsideAlbums.length);
                  for (let i = 0; i < maxLen && combined.length < 18; i++) {
                    if (ownFiltered[i]) combined.push(ownFiltered[i]);
                    if (outsideAlbums[i] && combined.length < 18) combined.push(outsideAlbums[i]);
                  }

                  if (combined.length > 0) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: [],
                        albums: combined,
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                }

                // 4. Quick picks — mix of fresh related recs + artist songs (HomeFeaturedLayout mixes in For you, Top picks & History)
                if (sec.id === "quick-picks") {
                  const pool: Track[] = [
                    ...relatedTracksPool,
                    ...currentProfile.recentNonLocalTracks,
                  ];
                  const seen = new Set<string>();
                  const personalizedPicks: Track[] = [];
                  for (const t of pool) {
                    if (!isCleanMusicTrack(t) || seen.has(t.id)) continue;
                    seen.add(t.id);
                    personalizedPicks.push(t);
                    if (personalizedPicks.length >= 27) break;
                  }
                  if (personalizedPicks.length >= 6) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: personalizedPicks,
                        albums: [],
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                }

                if (!sec.fallbackQuery) return null;

                let query = sec.fallbackQuery;
                if (topArtist) {
                  if (sec.id === "albums-for-you") query = `${topArtist} album`;
                  else if (sec.id === "quick-picks") query = `${topArtist} songs`;
                  else if (sec.id === "for-you") query = `${topArtist} new songs`;
                }

                const searchRes = await searchController
                  .searchCategory(query, sec.fallbackType)
                  .catch(() => null);

                if (!searchRes) return null;

                const fallbackShelf: BrowseShelf = {
                  title: sec.title,
                  tracks: sec.fallbackType === "song" ? searchRes.tracks.filter(isCleanMusicTrack).slice(0, 24) : [],
                  albums: sec.fallbackType === "album" ? searchRes.albums.slice(0, 16) : [],
                  playlists: sec.fallbackType === "playlist" ? searchRes.playlists.slice(0, 16) : [],
                  artists: [],
                  links: [],
                };

                if (
                  fallbackShelf.tracks.length > 0 ||
                  fallbackShelf.albums.length > 0 ||
                  fallbackShelf.playlists.length > 0
                ) {
                  return { sec, shelf: fallbackShelf };
                }
              } catch {
                return null;
              }
              return null;
            }),
          ).then((results) => {
            if (!active) return;
            let updatedAny = false;
            for (const item of results) {
              if (item) {
                cachedFallbackShelves.set(item.sec.id, item.shelf);
                updatedAny = true;
              }
            }
            if (updatedAny) {
              const { shelves: completePinned } = buildPinnedShelves(
                ytShelves,
                libraryStateRef.current,
                cachedFallbackShelves,
                localPlaylistsRef.current,
                hasPersonalTaste,
              );
              if (completePinned.length > 0) {
                cachedRealHomeShelves = completePinned;
                cachedHomeTasteKey = currentProfile.artistSignature;
                persistHomeShelves(completePinned, currentProfile.artistSignature);
                setHomeShelves(completePinned);
              }
            }
          });
        }
      } catch {
        // Retain existing cached shelves
      } finally {
        if (active) setIsLoadingHomeShelves(false);
      }
    }

    void loadHomeFeed();

    // Listen for live background updates from YouTubeMusicDataSource.refreshBrowsePage
    const unsubscribe = libraryController.onBrowsePageUpdated((surface, page) => {
      const isHome =
        surface === "home" ||
        (typeof surface === "object" && surface.browseId === "FEmusic_home" && !surface.params);
      if (!isHome || !active || !page?.shelves?.length) return;

      const currentProfile = tasteProfileRef.current;
      const hasPersonal =
        currentProfile.topArtists.length > 0 || currentProfile.recentNonLocalTracks.length > 0;
      // Do not overwrite personalized home feed with raw anonymous YT updates
      if (hasPersonal && cachedFallbackShelves.size > 0) return;

      const updatedYtShelves = splitMixedShelves(page.shelves);
      const { shelves: completePinned } = buildPinnedShelves(
        updatedYtShelves,
        libraryStateRef.current,
        cachedFallbackShelves,
        localPlaylistsRef.current,
        hasPersonal,
      );

      if (completePinned.length > 0) {
        cachedRealHomeShelves = completePinned;
        cachedHomeTasteKey = currentProfile.artistSignature;
        persistHomeShelves(completePinned, currentProfile.artistSignature);
        setHomeShelves(completePinned);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [
    libraryController,
    searchController,
    libraryState.status,
    libraryState.library?.account?.name,
    tasteProfile.artistSignature,
  ]);

  return (
    <div className="relative flex flex-col gap-8">
      {homeShelves.length > 0 ? (
        <HomeFeaturedLayout
          shelves={homeShelves}
          libraryState={libraryState}
          historyEntries={historyEntries}
          libraryController={libraryController}
          searchController={searchController}
          playerController={playerController}
          onOpenAlbum={onOpenAlbum ?? (() => {})}
          onOpenArtist={onOpenArtist ?? (() => {})}
          onOpenPlaylist={onOpenPlaylist ?? (() => {})}
          onOpenReleases={onOpenReleases}
          onOpenBrowse={destinations?.onOpenBrowse}
          onOpenHistory={destinations?.onOpenHistory}
        />
      ) : (
        <div className="relative flex flex-col gap-9 pb-6">
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-96 opacity-90 transition-all duration-500"
            style={{
              background:
                "radial-gradient(ellipse 78% 65% at 50% -10%, color-mix(in srgb, var(--color-primary) 20%, transparent), transparent 72%)",
            }}
          />
          <section className="flex flex-col gap-3.5 pt-1">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              Top <span className="text-primary">picks</span>
            </h2>
            <AlbumGridSkeleton count={6} label="Loading top picks" />
          </section>
          <section className="flex flex-col gap-3.5">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              For <span className="text-primary">you</span>
            </h2>
            <AlbumGridSkeleton count={6} label="Loading for you" />
          </section>
          <section className="flex flex-col gap-3.5">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              <AccentHeading text={t("home.albumsForYou")} />
            </h2>
            <AlbumGridSkeleton count={6} label="Loading albums for you" />
          </section>
          {isLoadingHomeShelves && (
            <section className="flex flex-col gap-3.5">
              <h2 className="text-[22px] font-bold tracking-tight text-foreground">
                <AccentHeading text={t("home.quickPicks")} />
              </h2>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 9 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-3 rounded-xl bg-white/[0.03] px-2.5 py-2 animate-pulse"
                  >
                    <div className="size-11 shrink-0 rounded-lg bg-white/[0.06]" />
                    <div className="flex flex-1 flex-col gap-1.5">
                      <div className="h-3 w-3/5 rounded bg-white/[0.08]" />
                      <div className="h-2.5 w-2/5 rounded bg-white/[0.05]" />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function PremiumSquareCard({
  playlist,
  artworkUrl,
  title,
  subtitle,
  albumName,
  resolveReleaseCover = false,
  isPlaying,
  isCurrent,
  onClick,
  onContextMenu,
  sizeClass = "w-36 sm:w-40",
}: {
  playlist?: Playlist;
  artworkUrl?: string;
  title: string;
  subtitle?: string;
  albumName?: string;
  resolveReleaseCover?: boolean;
  isPlaying?: boolean;
  isCurrent?: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
  sizeClass?: string;
}) {
  const needsRelease = !playlist && resolveReleaseCover && (!artworkUrl || isVideoThumbnailUrl(artworkUrl));
  const releaseCover = useSpotifyTrackCover(
    needsRelease ? title : undefined,
    needsRelease ? subtitle : undefined,
    artworkUrl,
    albumName,
  );
  const displayArtwork = (needsRelease ? releaseCover : artworkUrl) || artworkUrl;

  return (
    <div
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn("group flex shrink-0 flex-col cursor-pointer select-none", sizeClass)}
    >
      <div className="relative aspect-square w-full overflow-hidden rounded-[14px] bg-white/[0.04] shadow-md transition-all duration-300 group-hover:shadow-xl">
        {playlist ? (
          <PlaylistArtwork
            playlist={playlist}
            size={220}
            className="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <TrackArtwork
            artworkUrl={displayArtwork}
            size={220}
            preferProxy
            className="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
            iconSize={40}
          />
        )}
        <div
          className={cn(
            "absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent transition-opacity duration-200",
            isCurrent ? "opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
        />
        <div
          className={cn(
            "absolute bottom-2.5 right-2.5 flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all duration-200",
            isCurrent
              ? "opacity-100 translate-y-0"
              : "opacity-0 translate-y-1.5 group-hover:opacity-100 group-hover:translate-y-0",
          )}
        >
          {isPlaying ? (
            <PauseActiveIcon size={15} />
          ) : (
            <PlayActiveIcon size={15} className="ml-0.5" />
          )}
        </div>
      </div>
      <span
        className={cn(
          "mt-2 truncate text-[13px] font-semibold leading-snug transition-colors",
          isCurrent ? "text-primary" : "text-foreground group-hover:text-white",
        )}
      >
        {title}
      </span>
      {subtitle && (
        <span className="truncate text-xs text-muted-foreground/80">
          {subtitle}
        </span>
      )}
    </div>
  );
}

function AccentHeading({ text }: { text: string }) {
  const spaceIdx = text.indexOf(" ");
  if (spaceIdx === -1) return <>{text}</>;
  const head = text.slice(0, spaceIdx);
  const tail = text.slice(spaceIdx + 1);
  return (
    <>
      {head} <span className="text-primary">{tail}</span>
    </>
  );
}

function HomeFeaturedLayout({
  shelves,
  libraryState,
  historyEntries,
  libraryController,
  searchController,
  playerController,
  onOpenAlbum,
  onOpenArtist: _onOpenArtist,
  onOpenPlaylist,
  onOpenReleases: _onOpenReleases,
  onOpenBrowse: _onOpenBrowse,
  onOpenHistory,
}: {
  shelves: BrowseShelf[];
  libraryState: LibraryState;
  historyEntries: PlayHistoryEntry[];
  libraryController: LibraryController;
  searchController: SearchController;
  playerController: PlayerControllerActions;
  onOpenAlbum: (album: Album) => void;
  onOpenArtist: (artist: Artist) => void;
  onOpenPlaylist: (playlist: Playlist) => void;
  onOpenReleases?: () => void;
  onOpenBrowse?: () => void;
  onOpenHistory?: () => void;
}) {
  const { openTrackMenu, toggleTrackLike } = useTrackContextMenu();
  const { openAlbumMenu, openPlaylistMenu } = usePlaylistContextMenu();
  const t = useT();
  const { currentTrackId, isPlaying } = usePlayerSelector(
    (p) => ({
      currentTrackId: p.currentTrack?.id,
      isPlaying: p.status === "playing",
    }),
    shallowEqual,
  );
  const topPicksScrollRef = useRef<HTMLDivElement>(null);
  const forYouScrollRef = useRef<HTMLDivElement>(null);
  const jumpBackInScrollRef = useRef<HTMLDivElement>(null);
  const albumsForYouScrollRef = useRef<HTMLDivElement>(null);
  const libraryScrollRef = useRef<HTMLDivElement>(null);
  const [quickPicksPage, setQuickPicksPage] = useState(0);
  const [waveTracks, setWaveTracks] = useState<Track[]>(() => {
    const cached = getCachedWaveTracks();
    if (cached.length > 0) return cached;
    return buildLocalWaveTracks(libraryState);
  });

  const likedTrackIds = useMemo(
    () => new Set((libraryState.library?.likedSongs ?? []).map((t) => t.id)),
    [libraryState.library?.likedSongs],
  );

  // Build My Wave & keep personalized recommendations warm in the background
  // Do NOT re-run on every single track played (prevents Home refreshing on song open)
  useEffect(() => {
    let active = true;
    const shelfTrackPool = shelves.flatMap((s) => s.tracks ?? []);
    const immediate = buildLocalWaveTracks(libraryState, shelfTrackPool);
    if (immediate.length > 0) {
      setWaveTracks(immediate);
    }
    void buildPersonalizedWave(
      libraryState,
      libraryController,
      searchController,
      shelfTrackPool,
    ).then((expanded) => {
      if (active && expanded.length > 0) {
        setWaveTracks(expanded);
      }
    });
    return () => {
      active = false;
    };
  }, [
    shelves,
    libraryController,
    searchController,
    libraryState.library?.likedSongs?.length,
    libraryState.library?.artists?.length,
  ]);

  // 1. Top picks: community mix of trending songs + trending/new release albums
  const topPicksItems = useMemo(() => {
    const tpShelf = shelves.find((s) => /^top picks$|^trending/i.test(s.title.trim()));
    const songs = (tpShelf?.tracks ?? []).filter(isCleanMusicTrack);
    const albums = tpShelf?.albums ?? [];
    const mixed: ({ kind: "track"; track: Track } | { kind: "album"; album: Album })[] = [];
    const maxLen = Math.max(songs.length, albums.length);
    for (let i = 0; i < maxLen && mixed.length < 20; i++) {
      if (songs[i]) mixed.push({ kind: "track", track: songs[i] });
      if (albums[i] && mixed.length < 20) mixed.push({ kind: "album", album: albums[i] });
    }
    return mixed;
  }, [shelves]);

  // 2. For you: fresh recommended singles/tracks ONLY (exclude all history/liked tracks)
  const forYouTracks = useMemo(() => {
    const fyShelf = shelves.find((s) => /^for you$/i.test(s.title.trim()));
    const knownIds = new Set<string>([
      ...historyEntries.map((e) => e.track.id),
      ...(libraryState.library?.recentlyPlayed ?? []).map((t) => t.id),
      ...(libraryState.library?.likedSongs ?? []).map((t) => t.id),
    ]);
    const knownKeys = new Set<string>(
      [
        ...historyEntries.map((e) => e.track),
        ...(libraryState.library?.recentlyPlayed ?? []),
        ...(libraryState.library?.likedSongs ?? []),
      ]
        .map((t) => trackIdentityKey(t))
        .filter((k) => k !== "::"),
    );
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of [...(fyShelf?.tracks ?? []), ...waveTracks]) {
      if (!isCleanMusicTrack(t) || seen.has(t.id) || knownIds.has(t.id)) continue;
      const tKey = trackIdentityKey(t);
      if (tKey !== "::" && knownKeys.has(tKey)) continue;
      seen.add(t.id);
      if (tKey !== "::") knownKeys.add(tKey);
      out.push(t);
      if (out.length >= 16) break;
    }
    return out;
  }, [shelves, waveTracks, historyEntries, libraryState.library?.recentlyPlayed, libraryState.library?.likedSongs]);

  // 3. Albums for you (replaces Top Albums): recommended albums/EPs + listened artist albums (<= 3 songs heard)
  const albumsForYou = useMemo(() => {
    const primary = shelves.find((s) => /albums for you/i.test(s.title))?.albums ?? [];
    return primary.slice(0, 16);
  }, [shelves]);

  // 4. Quick picks (3x3 compact grid): mix of For you + related/wave + history (Top picks excluded)
  const quickPicksTracks = useMemo(() => {
    const qp = shelves.find((s) => /quick picks|listening right now/i.test(s.title))?.tracks ?? [];
    const hist = historyEntries.map((e) => e.track);
    const lists = [forYouTracks, qp, waveTracks, hist];
    const seen = new Set<string>();
    const out: Track[] = [];
    for (let i = 0; i < 18 && out.length < 27; i++) {
      for (const list of lists) {
        const t = list[i];
        if (!t || !isCleanMusicTrack(t) || seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
        if (out.length >= 27) break;
      }
    }
    return out;
  }, [shelves, forYouTracks, waveTracks, historyEntries]);

  const totalQpPages = Math.max(1, Math.ceil(quickPicksTracks.length / 9));
  const safeQpPage = Math.min(quickPicksPage, totalQpPages - 1);
  const visibleQuickPicks = quickPicksTracks.slice(safeQpPage * 9, safeQpPage * 9 + 9);

  // 5. Jump back in: JUST listening history (newest first)
  const jumpBackInTracks = useMemo(() => {
    const localRecent = historyEntries.map((entry) => entry.track);
    const ytRecent = libraryState.library?.recentlyPlayed ?? [];
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of [...localRecent, ...ytRecent]) {
      if (!isCleanMusicTrack(t) || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= 16) break;
    }
    return out;
  }, [historyEntries, libraryState.library?.recentlyPlayed]);

  // 5. Only keep "From your library" underneath (all other extra shelves removed)
  const libraryShelf = useMemo(() => {
    return shelves.find((s) => /^from your library$/i.test(s.title.trim())) ?? null;
  }, [shelves]);

  const scrollRow = (ref: React.RefObject<HTMLDivElement | null>, dir: "left" | "right") => {
    if (!ref.current) return;
    ref.current.scrollBy({ left: dir === "left" ? -480 : 480, behavior: "smooth" });
  };

  return (
    <div className="relative flex flex-col gap-9 pb-6">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-96 opacity-90 transition-all duration-500"
        style={{
          background:
            "radial-gradient(ellipse 78% 65% at 50% -10%, color-mix(in srgb, var(--color-primary) 20%, transparent), transparent 72%)",
        }}
      />
      {/* Section 1: Top picks (Community mix of trending songs + albums) */}
      {topPicksItems.length > 0 && (
        <section className="relative flex flex-col gap-3.5 pt-1">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              Top <span className="text-primary">picks</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Scroll Top picks left"
                onClick={() => scrollRow(topPicksScrollRef, "left")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowLeftIcon size={13} />
              </button>
              <button
                type="button"
                aria-label="Scroll Top picks right"
                onClick={() => scrollRow(topPicksScrollRef, "right")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowRightIcon size={13} />
              </button>
            </div>
          </div>

          <div
            ref={topPicksScrollRef}
            className="flex gap-4 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {topPicksItems.map((item) => {
              if (item.kind === "album") {
                const album = item.album;
                return (
                  <PremiumSquareCard
                    key={`tp-alb:${album.id}`}
                    artworkUrl={album.artworkUrl}
                    title={album.title}
                    subtitle={album.artist ? `${album.artist} · Album` : "Album"}
                    onClick={() => onOpenAlbum(album)}
                    onContextMenu={(event) => openAlbumMenu(event, album)}
                  />
                );
              }
              const track = item.track;
              const isCurrent = currentTrackId === track.id;
              const isTrackPlaying = isCurrent && isPlaying;
              return (
                <PremiumSquareCard
                  key={`tp-trk:${track.id}`}
                  artworkUrl={track.artworkUrl || getVideoArtworkFallback(track.id)}
                  title={track.title}
                  subtitle={track.artist || "Single"}
                  albumName={track.album}
                  resolveReleaseCover
                  isCurrent={isCurrent}
                  isPlaying={isTrackPlaying}
                  onClick={() =>
                    void playerController.playTrackById(
                      track.id,
                      topPicksItems.flatMap((x) => (x.kind === "track" ? [x.track] : [])),
                      true,
                    )
                  }
                  onContextMenu={(e) => openTrackMenu(e, track)}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* Section 2: For you (Fresh recommended singles/tracks ONLY — no old/history tracks) */}
      {forYouTracks.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              For <span className="text-primary">you</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void playerController.playTrackById(forYouTracks[0].id, forYouTracks, true)}
                className="flex items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1 text-xs font-medium text-foreground transition-all hover:bg-white/[0.13] cursor-pointer"
              >
                <PlayActiveIcon size={12} className="text-primary" />
                <span>Play all</span>
              </button>
              <button
                type="button"
                aria-label="Scroll For you left"
                onClick={() => scrollRow(forYouScrollRef, "left")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowLeftIcon size={13} />
              </button>
              <button
                type="button"
                aria-label="Scroll For you right"
                onClick={() => scrollRow(forYouScrollRef, "right")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowRightIcon size={13} />
              </button>
            </div>
          </div>

          <div
            ref={forYouScrollRef}
            className="flex gap-3.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {forYouTracks.map((track) => {
              const isCurrent = currentTrackId === track.id;
              const isTrackPlaying = isCurrent && isPlaying;
              return (
                <PremiumSquareCard
                  key={`fy:${track.id}`}
                  artworkUrl={track.artworkUrl || getVideoArtworkFallback(track.id)}
                  title={track.title}
                  subtitle={track.artist || "Track"}
                  albumName={track.album}
                  resolveReleaseCover
                  isCurrent={isCurrent}
                  isPlaying={isTrackPlaying}
                  sizeClass="w-36 sm:w-40"
                  onClick={() => void playerController.playTrackById(track.id, forYouTracks, true)}
                  onContextMenu={(e) => openTrackMenu(e, track)}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* Section 3: Albums for you (replaces Top Albums) */}
      {albumsForYou.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              <AccentHeading text={t("home.albumsForYou")} />
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onOpenAlbum(albumsForYou[0])}
                className="flex items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1 text-xs font-medium text-foreground transition-all hover:bg-white/[0.13] cursor-pointer"
              >
                <PlayActiveIcon size={12} className="text-primary" />
                <span>Play all</span>
              </button>
              <button
                type="button"
                aria-label="Scroll Albums for you left"
                onClick={() => scrollRow(albumsForYouScrollRef, "left")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowLeftIcon size={13} />
              </button>
              <button
                type="button"
                aria-label="Scroll Albums for you right"
                onClick={() => scrollRow(albumsForYouScrollRef, "right")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowRightIcon size={13} />
              </button>
            </div>
          </div>

          <div
            ref={albumsForYouScrollRef}
            className="flex gap-4 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {albumsForYou.map((album) => (
              <PremiumSquareCard
                key={album.id}
                artworkUrl={album.artworkUrl}
                title={album.title}
                subtitle={album.artist || "Album"}
                onClick={() => onOpenAlbum(album)}
                onContextMenu={(event) => openAlbumMenu(event, album)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Section 4: Quick picks (mix of For you + Top picks + Albums for you + History) */}
      {visibleQuickPicks.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              <AccentHeading text={t("home.quickPicks")} />
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void playerController.playTrackById(quickPicksTracks[0].id, quickPicksTracks, true)}
                className="flex items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1 text-xs font-medium text-foreground transition-all hover:bg-white/[0.13] cursor-pointer"
              >
                <PlayActiveIcon size={12} className="text-primary" />
                <span>Play all</span>
              </button>
              {totalQpPages > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous Quick picks page"
                    disabled={safeQpPage === 0}
                    onClick={() => setQuickPicksPage((p) => Math.max(0, p - 1))}
                    className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowLeftIcon size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label="Next Quick picks page"
                    disabled={safeQpPage >= totalQpPages - 1}
                    onClick={() => setQuickPicksPage((p) => Math.min(totalQpPages - 1, p + 1))}
                    className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowRightIcon size={13} />
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-1.5">
            {visibleQuickPicks.map((track) => {
              const isCurrent = currentTrackId === track.id;
              const isTrackPlaying = isCurrent && isPlaying;
              const isLiked = likedTrackIds.has(track.id);
              const art = track.artworkUrl || getVideoArtworkFallback(track.id);
              return (
                <div
                  key={track.id}
                  onClick={() => void playerController.playTrackById(track.id, quickPicksTracks, true)}
                  onContextMenu={(e) => openTrackMenu(e, track)}
                  className={cn(
                    "group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-white/[0.06] cursor-pointer min-w-0",
                    isCurrent && "bg-white/[0.09]",
                  )}
                >
                  <div className="relative size-11 shrink-0 rounded-lg overflow-hidden bg-white/[0.04]">
                    <TrackArtwork
                      artworkUrl={art}
                      resolveReleaseFor={track}
                      size={48}
                      preferProxy
                      className="size-full object-cover"
                      iconSize={18}
                    />
                    <div
                      className={cn(
                        "absolute inset-0 flex items-center justify-center bg-black/50 transition-opacity",
                        isCurrent ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                      )}
                    >
                      {isTrackPlaying ? (
                        <PauseActiveIcon size={15} className="text-white" />
                      ) : (
                        <PlayActiveIcon size={15} className="text-white ml-0.5" />
                      )}
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                    <span
                      className={cn(
                        "text-[13px] font-semibold truncate leading-tight",
                        isCurrent ? "text-primary" : "text-foreground group-hover:text-white",
                      )}
                    >
                      {track.title}
                    </span>
                    <span className="text-xs text-muted-foreground/80 truncate leading-tight">
                      {track.artist || "Unknown artist"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {track.duration && (
                      <span className="text-xs tabular-nums text-muted-foreground/70 group-hover:hidden">
                        {track.duration}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggleTrackLike(track);
                      }}
                      className={cn(
                        "size-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors cursor-pointer",
                        isLiked ? "flex text-primary" : "hidden group-hover:flex",
                      )}
                      aria-label={isLiked ? "Unlike song" : "Like song"}
                    >
                      {isLiked ? <HeartActiveIcon size={14} /> : <HeartIcon size={14} />}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openTrackMenu(e, track);
                      }}
                      className="flex size-7 items-center justify-center rounded-full text-muted-foreground/60 hover:text-foreground transition-colors cursor-pointer"
                      aria-label="Track options"
                    >
                      <MenuDotsIcon size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Section 5: Jump back in (JUST history, newest first) */}
      {jumpBackInTracks.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              <AccentHeading text={t("home.jumpBackIn")} />
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Scroll Jump back in left"
                onClick={() => scrollRow(jumpBackInScrollRef, "left")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowLeftIcon size={13} />
              </button>
              <button
                type="button"
                aria-label="Scroll Jump back in right"
                onClick={() => scrollRow(jumpBackInScrollRef, "right")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowRightIcon size={13} />
              </button>
              {onOpenHistory && (
                <button
                  type="button"
                  onClick={onOpenHistory}
                  className="ml-1 rounded-full bg-white/[0.06] px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-white/[0.12] hover:text-foreground transition cursor-pointer"
                >
                  History
                </button>
              )}
            </div>
          </div>

          <div
            ref={jumpBackInScrollRef}
            className="flex gap-3.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {jumpBackInTracks.map((track) => {
              const isCurrent = currentTrackId === track.id;
              const isTrackPlaying = isCurrent && isPlaying;
              const art = track.artworkUrl || getVideoArtworkFallback(track.id);
              return (
                <PremiumSquareCard
                  key={track.id}
                  artworkUrl={art}
                  title={track.title}
                  subtitle={track.artist || "Track"}
                  albumName={track.album}
                  resolveReleaseCover
                  isCurrent={isCurrent}
                  isPlaying={isTrackPlaying}
                  sizeClass="w-32 sm:w-36"
                  onClick={() => void playerController.playTrackById(track.id, jumpBackInTracks, true)}
                  onContextMenu={(e) => openTrackMenu(e, track)}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* Section 6: From your library (ONLY extra section kept underneath) */}
      {libraryShelf && (libraryShelf.playlists.length > 0 || libraryShelf.albums.length > 0) && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              <AccentHeading text={t("home.fromLibrary")} />
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Scroll From your library left"
                onClick={() => scrollRow(libraryScrollRef, "left")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowLeftIcon size={13} />
              </button>
              <button
                type="button"
                aria-label="Scroll From your library right"
                onClick={() => scrollRow(libraryScrollRef, "right")}
                className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"
              >
                <ArrowRightIcon size={13} />
              </button>
            </div>
          </div>

          <div
            ref={libraryScrollRef}
            className="flex gap-4 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {libraryShelf.playlists.map((playlist) => (
              <PremiumSquareCard
                key={`pl:${playlist.id}`}
                playlist={playlist}
                artworkUrl={playlist.artworkUrl}
                title={playlist.title}
                subtitle={playlist.owner || "Playlist"}
                onClick={() => onOpenPlaylist(playlist)}
                onContextMenu={(event) => openPlaylistMenu(event, playlist)}
              />
            ))}
            {libraryShelf.albums.map((album) => (
              <PremiumSquareCard
                key={`alb:${album.id}`}
                artworkUrl={album.artworkUrl}
                title={album.title}
                subtitle={album.artist || "Album"}
                onClick={() => onOpenAlbum(album)}
                onContextMenu={(event) => openAlbumMenu(event, album)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
