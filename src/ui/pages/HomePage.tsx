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
import {
  fetchCommunityPlaylists,
  fetchCommunityTopAlbums,
  fetchCommunityTopTracks,
  incrementCommunityPlayCount,
  saveCommunityPlaylist,
} from "../../player/cloudLibrarySync";
import {
  artistMatchesTarget,
  cleanArtistName,
  computeListeningProfile,
  extractPrimaryArtist,
  isCleanMusicTrack,
  isEligibleForYouAlbum,
  isEligibleForYouTrack,
  isValidRecommendedArtistName,
  normalizeBlockedArtistSet,
  normalizeTextKey,
  pickSeedTracks,
  pickSimilarArtists,
  readBlockedArtists,
  selectDiverseAlbums,
  selectDiverseTracks,
  trackIdentityKey,
  uniqueArtistNames,
} from "../../player/homeRecommendations";
import { useT } from "../settings/i18n";

interface PinnedSectionSpec {
  id: string;
  title: string;
  matchPatterns: RegExp[];
  browseTarget?: { browseId: string; title: string };
  fallbackQuery: string;
  fallbackType: "song" | "album" | "playlist";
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

const HOME_SHELVES_STORAGE_KEY = "opentune_home_shelves_v6";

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

function withTimeout<T>(promise: Promise<T>, fallback: T, ms = 6000): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

interface PersonalizedDiscoveryResult {
  queueBuckets: Track[][];
  queuePool: Track[];
  recentTrackResults: Track[][];
  recentAlbumResults: Album[][];
  seedSongTracks: Track[];
  similarTrackResults: Track[][];
  similarAlbumResults: Album[][];
  freshSongResults: Track[][];
  freshAlbumResults: Album[][];
  succeededSources: number;
  attemptedSources: number;
}

interface SearchOutcome<T> {
  ok: boolean;
  items: T[];
}

interface SectionResult {
  sec: PinnedSectionSpec;
  shelf: BrowseShelf | null;
  /** Keep the previous cached shelf when every upstream source failed transiently. */
  preserveCache?: boolean;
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
  "trending-songs-for-you",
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
    // 1. Account Library (local custom playlists & remote playlists; exclude Liked Music)
    if (section.id === "from-your-library") {
      const userPlaylists = (libraryState.library?.playlists ?? []).filter(
        (p) =>
          p.id !== "SE" &&
          p.id !== "LM" &&
          p.id !== "VLLM" &&
          p.kind !== "liked-songs" &&
          !p.id.startsWith("MPSP") &&
          !/^episodes for later$/i.test(p.title.trim()) &&
          !/^liked music$/i.test(p.title.trim()),
      );
      const userAlbums = libraryState.library?.albums ?? [];

      const combinedPlaylists: Playlist[] = [];
      const seenPlaylistIds = new Set<string>();
      for (const pl of [...localPlaylists, ...userPlaylists]) {
        if (!pl?.id || pl.id === "LM" || pl.id === "VLLM" || pl.kind === "liked-songs") continue;
        if (seenPlaylistIds.has(pl.id)) continue;
        seenPlaylistIds.add(pl.id);
        combinedPlaylists.push(pl);
      }

      if (combinedPlaylists.length > 0 || userAlbums.length > 0) {
        result.push({
          title: section.title,
          tracks: [],
          albums: userAlbums.slice(0, 10),
          playlists: combinedPlaylists.slice(0, 16),
          artists: [],
          links: [],
        });
        matchedIds.add(section.id);
      }
      continue;
    }

    // 1b. Prefer personalized listening-based shelves when user has listening history.
    // Never fall through to the anonymous YouTube feed for these shelves in that case.
    if (preferPersonalized && PERSONALIZED_SECTION_IDS.has(section.id)) {
      const personalizedShelf = fallbackMap.get(section.id);
      if (personalizedShelf) {
        result.push({ ...personalizedShelf, title: section.title });
        matchedIds.add(section.id);
      }
      continue;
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
  const lastEffectTasteSeedRef = useRef<string | undefined>(undefined);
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
    // Wait for the library snapshot. Running against a half-loaded library painted one set
    // of shelves and immediately replaced it with another once the data arrived.
    if (libraryState.status === "loading") return;
    let active = true;
    let debounceTimer: number | undefined;
    const isFirstRunForCache = lastEffectTasteSeedRef.current === undefined;

    async function fetchArtistTracks(artistName: string): Promise<SearchOutcome<Track>> {
      const res = await withTimeout(
        searchController.searchCategory(artistName, "song").catch(() => null),
        null,
        6000,
      );
      if (!res || !active) return { ok: false, items: [] };
      return {
        ok: true,
        items: (res.tracks ?? []).filter(
          (t) => isValidRecommendedArtistName(t.artist) && artistMatchesTarget(t.artist, artistName),
        ),
      };
    }

    async function fetchArtistAlbums(artistName: string): Promise<SearchOutcome<Album>> {
      const res = await withTimeout(
        searchController.searchCategory(artistName, "album").catch(() => null),
        null,
        6000,
      );
      if (!res || !active) return { ok: false, items: [] };
      return {
        ok: true,
        items: (res.albums ?? []).filter(
          (alb) => isValidRecommendedArtistName(alb.artist) && artistMatchesTarget(alb.artist, artistName),
        ),
      };
    }

    async function loadHomeFeed() {
      const currentProfile = tasteProfileRef.current;
      const currentLibState = libraryStateRef.current;
      const currentLocalPlaylists = localPlaylistsRef.current;
      const hasPersonalTaste =
        currentProfile.topArtists.length > 0 || currentProfile.recentNonLocalTracks.length > 0;
      const tasteChanged =
        cachedHomeTasteKey !== undefined && cachedHomeTasteKey !== currentProfile.tasteSeedKey;
      // First pass after launch: if the persisted shelves were built for a different taste,
      // drop them now and show the locally-computed sections instead of stale content that
      // is about to be replaced anyway.
      if (tasteChanged && isFirstRunForCache) {
        cachedRealHomeShelves = null;
        cachedFallbackShelves.clear();
        setHomeShelves([]);
        setIsLoadingHomeShelves(true);
      }

      if (!cachedRealHomeShelves || cachedRealHomeShelves.length === 0) {
        setIsLoadingHomeShelves(true);
      }

      const missingSections = PINNED_SECTIONS.filter((sec) => {
        if (sec.id === "from-your-library") return false;
        if (tasteChanged && PERSONALIZED_SECTION_IDS.has(sec.id)) return true;
        if (hasPersonalTaste && PERSONALIZED_SECTION_IDS.has(sec.id) && !cachedFallbackShelves.has(sec.id)) {
          return true;
        }
        if (!cachedFallbackShelves.has(sec.id)) return true;
        return false;
      });

      const topArtist =
        currentProfile.topArtists[0] ||
        currentProfile.recentArtists[0] ||
        currentLibState.library?.likedSongs?.[0]?.artist ||
        currentLibState.library?.recentlyPlayed?.[0]?.artist;
      const blockedArtists = normalizeBlockedArtistSet(readBlockedArtists());

      const needsPersonalizedDiscovery =
        hasPersonalTaste &&
        missingSections.some((sec) => PERSONALIZED_SECTION_IDS.has(sec.id));

      const discoveryPromise: Promise<PersonalizedDiscoveryResult> = (async () => {
        const emptyDiscovery: PersonalizedDiscoveryResult = {
          queueBuckets: [],
          queuePool: [],
          recentTrackResults: [],
          recentAlbumResults: [],
          seedSongTracks: [],
          similarTrackResults: [],
          similarAlbumResults: [],
          freshSongResults: [],
          freshAlbumResults: [],
          succeededSources: 0,
          attemptedSources: 0,
        };
        if (!needsPersonalizedDiscovery) {
          return emptyDiscovery;
        }
        const recentArtistsForSearch = uniqueArtistNames(
          [...currentProfile.recentArtists, ...currentProfile.topArtists],
          4,
        );
        const newSongArtists = uniqueArtistNames(
          [...currentProfile.recentArtists, ...currentProfile.topArtists],
          2,
        );
        const seedTracks = pickSeedTracks(currentProfile.recentNonLocalTracks, 2);
        const latestSeed = currentProfile.recentNonLocalTracks[0];
        const seedSongQuery =
          latestSeed &&
          isValidRecommendedArtistName(latestSeed.artist) &&
          isCleanMusicTrack(latestSeed)
            ? `${latestSeed.title.trim()} ${cleanArtistName(extractPrimaryArtist(latestSeed.artist))}`.trim()
            : "";
        const searchSeedSong = async (): Promise<SearchOutcome<Track>> => {
          if (!seedSongQuery || !latestSeed) return { ok: true, items: [] };
          const res = await withTimeout(
            searchController.searchCategory(seedSongQuery, "song").catch(() => null),
            null,
            6000,
          );
          if (!res || !active) return { ok: false, items: [] };
          return {
            ok: true,
            items: (res.tracks ?? []).filter(
              (t) =>
                isValidRecommendedArtistName(t.artist) &&
                artistMatchesTarget(t.artist, latestSeed.artist),
            ),
          };
        };
        const fetchArtistNewSongs = async (artistName: string): Promise<SearchOutcome<Track>> => {
          const res = await withTimeout(
            searchController.searchCategory(`${artistName} new songs`, "song").catch(() => null),
            null,
            6000,
          );
          if (!res || !active) return { ok: false, items: [] };
          return {
            ok: true,
            items: (res.tracks ?? []).filter(
              (t) => isValidRecommendedArtistName(t.artist) && artistMatchesTarget(t.artist, artistName),
            ),
          };
        };
        const monthYear = new Date().toLocaleString("en-US", { month: "long", year: "numeric" });
        const searchFreshSongs = async (): Promise<SearchOutcome<Track>> => {
          // With listening history, genre-adjacent "new" music comes from the listener's and
          // similar artists' catalogues. A generic "new songs <month>" search is how horoscope
          // singles and compilation uploads ended up in For you, so it is only used cold.
          if (hasPersonalTaste) return { ok: true, items: [] };
          const res = await withTimeout(
            searchController.searchCategory(`new songs ${monthYear}`, "song").catch(() => null),
            null,
            6000,
          );
          if (!res || !active) return { ok: false, items: [] };
          return { ok: true, items: res.tracks ?? [] };
        };
        const searchFreshAlbums = async (): Promise<SearchOutcome<Album>> => {
          if (hasPersonalTaste) return { ok: true, items: [] };
          const res = await withTimeout(
            searchController.searchCategory(`new albums ${monthYear}`, "album").catch(() => null),
            null,
            6000,
          );
          if (!res || !active) return { ok: false, items: [] };
          return { ok: true, items: res.albums ?? [] };
        };

        // Round 1: Queue-style radio seeds + listened artists' songs/albums/new songs +
        // fresh genre/new-release searches.
        const [
          queueOutcomes,
          recentTrackOutcomes,
          recentAlbumOutcomes,
          seedSongOutcome,
          newSongOutcomes,
          freshSongOutcome,
          freshAlbumOutcome,
        ] = await Promise.all([
          Promise.all(
            seedTracks.map(async (seed): Promise<SearchOutcome<Track>> => {
              const tracks = await withTimeout<Track[] | null>(
                libraryController.getRecommendations(seed).catch(() => null),
                null,
                7000,
              );
              return { ok: Array.isArray(tracks), items: tracks ?? [] };
            }),
          ),
          Promise.all(recentArtistsForSearch.map(fetchArtistTracks)),
          Promise.all(recentArtistsForSearch.map(fetchArtistAlbums)),
          searchSeedSong(),
          Promise.all(newSongArtists.map(fetchArtistNewSongs)),
          searchFreshSongs(),
          searchFreshAlbums(),
        ]);

        const queueBuckets = queueOutcomes.filter((o) => o.items.length > 0).map((o) => o.items);
        const queuePool = queueBuckets.flat().filter(isCleanMusicTrack);
        const excludeForSimilar = [...recentArtistsForSearch, ...currentProfile.topArtists];
        const similarArtists = pickSimilarArtists(queueBuckets, excludeForSimilar, 3);

        // Round 2: similar (not-yet-listened) artists discovered from Queue get songs,
        // albums and new songs — this supplies genre-adjacent discovery too.
        const [similarTrackOutcomes, similarAlbumOutcomes, similarNewSongOutcomes] = await Promise.all([
          Promise.all(similarArtists.map(fetchArtistTracks)),
          Promise.all(similarArtists.map(fetchArtistAlbums)),
          Promise.all(similarArtists.map(fetchArtistNewSongs)),
        ]);

        const allOutcomes = [
          ...queueOutcomes,
          ...recentTrackOutcomes,
          ...recentAlbumOutcomes,
          seedSongOutcome,
          ...newSongOutcomes,
          freshSongOutcome,
          freshAlbumOutcome,
          ...similarTrackOutcomes,
          ...similarAlbumOutcomes,
          ...similarNewSongOutcomes,
        ];
        return {
          queueBuckets,
          queuePool,
          recentTrackResults: recentTrackOutcomes.map((o) => o.items),
          recentAlbumResults: recentAlbumOutcomes.map((o) => o.items),
          seedSongTracks: seedSongOutcome.items,
          similarTrackResults: similarTrackOutcomes.map((o) => o.items),
          similarAlbumResults: similarAlbumOutcomes.map((o) => o.items),
          freshSongResults: [
            freshSongOutcome.items,
            ...newSongOutcomes.map((o) => o.items),
            ...similarNewSongOutcomes.map((o) => o.items),
          ].filter((list) => list.length > 0),
          freshAlbumResults: [freshAlbumOutcome.items].filter((list) => list.length > 0),
          succeededSources: allOutcomes.filter((o) => o.ok).length,
          attemptedSources: allOutcomes.length,
        };
      })();

      const homePagePromise = withTimeout(
        libraryController.getBrowsePage("home").catch(() => null),
        null,
        7000,
      );

      const resultsPromise = missingSections.length > 0
        ? Promise.all(
            missingSections.map(async (sec): Promise<SectionResult> => {
              try {
                // 1. Top picks - what OpenTune users actually listen to (community data only)
                if (sec.id === "trending-songs-for-you") {
                  const [communityTracks, communityAlbums] = await Promise.all([
                    fetchCommunityTopTracks(16).catch(() => []),
                    fetchCommunityTopAlbums(12).catch(() => []),
                  ]);
                  if (!active) return { sec, shelf: null };
                  if (communityTracks.length > 0 || communityAlbums.length > 0) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: communityTracks,
                        albums: communityAlbums,
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                  return { sec, shelf: null };
                }

                // 2. For you — Queue-style seeded radio + grounded artist/song search (no junk / no history)
                if (sec.id === "for-you") {
                  const discovery = await discoveryPromise;
                  if (!active) return { sec, shelf: null };
                  const buckets: Track[][] = [
                    ...discovery.queueBuckets,
                    ...discovery.freshSongResults.filter((list) => list.length > 0),
                    ...discovery.recentTrackResults.filter((list) => list.length > 0),
                    ...(discovery.seedSongTracks.length > 0 ? [discovery.seedSongTracks] : []),
                    ...discovery.similarTrackResults.filter((list) => list.length > 0),
                  ];
                  const freshTracks = selectDiverseTracks(buckets, {
                    limit: 36,
                    perArtistLimit: 3,
                    relaxedPerArtistLimit: 5,
                    excludeIds: currentProfile.knownTrackIds,
                    excludeKeys: currentProfile.knownTrackKeys,
                    blockedArtists,
                  });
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
                  if (hasPersonalTaste) {
                    const allSourcesFailed =
                      discovery.attemptedSources > 0 && discovery.succeededSources === 0;
                    return { sec, shelf: null, preserveCache: allSourcesFailed };
                  }
                }

                // 3. Albums for you — verified albums from newest listened artists + similar artists (<= 3 songs heard)
                if (sec.id === "albums-for-you") {
                  const discovery = await discoveryPromise;
                  if (!active) return { sec, shelf: null };
                  const buckets: Album[][] = [
                    ...discovery.recentAlbumResults.filter((list) => list.length > 0),
                    ...discovery.similarAlbumResults.filter((list) => list.length > 0),
                    ...discovery.freshAlbumResults.filter((list) => list.length > 0),
                  ];
                  const combined = selectDiverseAlbums(buckets, {
                    limit: 28,
                    perArtistLimit: 2,
                    maxListenedSongs: 3,
                    albumListenCounts: currentProfile.albumListenCounts,
                    blockedArtists,
                  });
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
                  if (hasPersonalTaste) {
                    const allSourcesFailed =
                      discovery.attemptedSources > 0 && discovery.succeededSources === 0;
                    return { sec, shelf: null, preserveCache: allSourcesFailed };
                  }
                }

                // 4. Quick picks - mix of For you + community Top picks + Albums for you + history
                if (sec.id === "quick-picks") {
                  const discovery = await discoveryPromise;
                  if (!active) return { sec, shelf: null };
                  const [communityTopTracks, communityTopAlbums] = await Promise.all([
                    fetchCommunityTopTracks(16).catch(() => []),
                    fetchCommunityTopAlbums(12).catch(() => []),
                  ]);
                  if (!active) return { sec, shelf: null };
                  const historyTracks = currentProfile.recentNonLocalTracks.filter(
                    (track) => isEligibleForYouTrack(track, blockedArtists) && track.source !== "local",
                  );
                  const sources: Track[][] = [
                    historyTracks,
                    communityTopTracks,
                    discovery.freshSongResults.flat(),
                    ...discovery.recentTrackResults,
                    ...discovery.similarTrackResults,
                    ...discovery.queueBuckets,
                  ];
                  const seen = new Set<string>();
                  const personalizedPicks: Track[] = [];
                  const maxLen = sources.reduce((max, list) => Math.max(max, list.length), 0);
                  for (let i = 0; i < maxLen && personalizedPicks.length < 27; i += 1) {
                    for (const list of sources) {
                      const t = list[i];
                      if (!t || seen.has(t.id)) continue;
                      if (!isEligibleForYouTrack(t, blockedArtists)) continue;
                      seen.add(t.id);
                      personalizedPicks.push(t);
                      if (personalizedPicks.length >= 27) break;
                    }
                  }
                  const quickAlbums = selectDiverseAlbums(
                    [
                      ...discovery.recentAlbumResults.filter((list) => list.length > 0),
                      ...discovery.similarAlbumResults.filter((list) => list.length > 0),
                      ...discovery.freshAlbumResults.filter((list) => list.length > 0),
                      communityTopAlbums,
                    ],
                    {
                      limit: 9,
                      perArtistLimit: 1,
                      maxListenedSongs: 3,
                      albumListenCounts: currentProfile.albumListenCounts,
                      blockedArtists,
                    },
                  );
                  if (personalizedPicks.length > 0 || quickAlbums.length > 0) {
                    return {
                      sec,
                      shelf: {
                        title: sec.title,
                        tracks: personalizedPicks,
                        albums: quickAlbums,
                        playlists: [],
                        artists: [],
                        links: [],
                      },
                    };
                  }
                  if (
                    hasPersonalTaste &&
                    discovery.attemptedSources > 0 &&
                    discovery.succeededSources === 0
                  ) {
                    return { sec, shelf: null, preserveCache: true };
                  }
                }

                if (!sec.fallbackQuery) return { sec, shelf: null };
                // Never fall back to generic random queries when we already know the listener's taste,
                // unless we have a grounded query based on their top artist (Quick picks / Top picks).
                if (hasPersonalTaste && !topArtist) return { sec, shelf: null };

                let query = sec.fallbackQuery;
                if (topArtist) {
                  if (sec.id === "albums-for-you") query = `${topArtist} album`;
                  else if (sec.id === "quick-picks") query = `${topArtist} songs`;
                  else if (sec.id === "for-you") query = `${topArtist} new songs`;
                }

                const searchRes = await withTimeout(
                  searchController.searchCategory(query, sec.fallbackType).catch(() => null),
                  null,
                  6000,
                );
                if (!searchRes) return { sec, shelf: null };

                if (sec.fallbackType === "song") {
                  const tracks = selectDiverseTracks([searchRes.tracks], {
                    limit: sec.id === "trending-songs-for-you" ? 16 : 24,
                    perArtistLimit: 4,
                    relaxedPerArtistLimit: 8,
                    blockedArtists,
                  });
                  if (tracks.length > 0) {
                    return {
                      sec,
                      shelf: { title: sec.title, tracks, albums: [], playlists: [], artists: [], links: [] },
                    };
                  }
                  return { sec, shelf: null };
                }
                if (sec.fallbackType === "album") {
                  const albums = selectDiverseAlbums([searchRes.albums], {
                    limit: 16,
                    perArtistLimit: 3,
                    maxListenedSongs: 3,
                    albumListenCounts: currentProfile.albumListenCounts,
                    blockedArtists,
                  });
                  if (albums.length > 0) {
                    return {
                      sec,
                      shelf: { title: sec.title, tracks: [], albums, playlists: [], artists: [], links: [] },
                    };
                  }
                  return { sec, shelf: null };
                }
                const playlists = searchRes.playlists.slice(0, 16);
                return {
                  sec,
                  shelf:
                    playlists.length > 0
                      ? { title: sec.title, tracks: [], albums: [], playlists, artists: [], links: [] }
                      : null,
                };
              } catch {
                return { sec, shelf: null };
              }
            }),
          )
        : Promise.resolve([] as SectionResult[]);

      try {
        const [homePage, results] = await Promise.all([homePagePromise, resultsPromise]);
        if (!active) return;
        const ytShelves = homePage ? splitMixedShelves(homePage.shelves) : [];

        // Keep existing personalized shelves rendered — never flash generic anonymous YT shelves
        // when we already have cached shelves or when taste changed.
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

        const hadPreservedFailure = results.some((item) => item.preserveCache);
        let cacheChanged = false;
        for (const item of results) {
          if (item.preserveCache) continue;
          if (item.shelf) {
            cachedFallbackShelves.set(item.sec.id, item.shelf);
            cacheChanged = true;
          } else if (cachedFallbackShelves.delete(item.sec.id)) {
            cacheChanged = true;
          }
        }

        const tasteKeyOutOfDate =
          missingSections.length === 0 &&
          Boolean(cachedRealHomeShelves) &&
          cachedHomeTasteKey !== currentProfile.tasteSeedKey;

        if (cacheChanged || tasteKeyOutOfDate) {
          const { shelves: completePinned } = buildPinnedShelves(
            ytShelves,
            currentLibState,
            cachedFallbackShelves,
            currentLocalPlaylists,
            hasPersonalTaste,
          );
          if (completePinned.length > 0) {
            // If a refresh failed transiently, keep the previous taste key so the stale shelves
            // are retried on the next trigger/launch instead of being treated as up to date.
            const storedTasteKey =
              hadPreservedFailure && cachedHomeTasteKey !== undefined
                ? cachedHomeTasteKey
                : currentProfile.tasteSeedKey;
            cachedRealHomeShelves = completePinned;
            cachedHomeTasteKey = storedTasteKey;
            persistHomeShelves(completePinned, storedTasteKey);
            setHomeShelves(completePinned);
          }
        }
      } catch {
        // Retain existing cached shelves
      } finally {
        if (active) setIsLoadingHomeShelves(false);
      }
    }

    const previousSeed = lastEffectTasteSeedRef.current;
    const currentSeed = tasteProfileRef.current.tasteSeedKey;
    const shouldDebounce =
      previousSeed !== undefined &&
      previousSeed !== currentSeed &&
      Boolean(cachedRealHomeShelves && cachedRealHomeShelves.length > 0);
    lastEffectTasteSeedRef.current = currentSeed;

    if (shouldDebounce) {
      debounceTimer = globalThis.setTimeout(() => {
        if (active) void loadHomeFeed();
      }, 300);
    } else {
      void loadHomeFeed();
    }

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
        cachedHomeTasteKey = currentProfile.tasteSeedKey;
        persistHomeShelves(completePinned, currentProfile.tasteSeedKey);
        setHomeShelves(completePinned);
      }
    });

    return () => {
      active = false;
      if (debounceTimer !== undefined) globalThis.clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [
    libraryController,
    searchController,
    libraryState.status,
    libraryState.library?.account?.name,
    tasteProfile.tasteSeedKey,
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
                "radial-gradient(ellipse 120% 85% at 0% 0%, color-mix(in srgb, var(--color-primary) 26%, transparent), transparent 74%)",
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
  onPlay,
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
  onPlay?: () => void;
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
        <button
          type="button"
          aria-label={isPlaying ? `Pause ${title}` : `Play ${title}`}
          onClick={(event) => {
            event.stopPropagation();
            (onPlay ?? onClick)();
          }}
          className={cn(
            "absolute bottom-2.5 right-2.5 flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all duration-200 cursor-pointer",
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
        </button>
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

let cachedCommunityPlaylists: Array<Playlist & { playCount?: number; saveCount?: number; sourceUrl?: string }> = [];
let cachedTopPicksItems: Array<{ kind: "track"; track: Track } | { kind: "album"; album: Album }> = [];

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
  const communityScrollRef = useRef<HTMLDivElement>(null);
  const [communityPlaylists, setCommunityPlaylists] = useState<Array<Playlist & { playCount?: number; saveCount?: number; sourceUrl?: string }>>(
    () => cachedCommunityPlaylists,
  );
  useEffect(() => {
    let active = true;
    let delayedTimer: number | null = null;

    const loadCommunity = () => {
      void fetchCommunityPlaylists(18)
        .then((items) => {
          cachedCommunityPlaylists = items;
          if (active) setCommunityPlaylists(items);
        })
        .catch(() => {});
    };

    loadCommunity();

    const handlePrivacyChange = (event: Event) => {
      const detail = (event as CustomEvent<{ playlistId?: string; name?: string; privacy?: "public" | "private" }>).detail;
      if (detail?.privacy === "private" && (detail.playlistId || detail.name)) {
        const targetName = detail.name?.trim().toLowerCase();
        const filtered = cachedCommunityPlaylists.filter((pl) => {
          if (detail.playlistId && pl.id === `community-playlist:${detail.playlistId}`) return false;
          if (targetName && pl.title.trim().toLowerCase() === targetName) return false;
          return true;
        });
        cachedCommunityPlaylists = filtered;
        if (active) setCommunityPlaylists(filtered);
      }
      // Re-fetch immediately and once more after cloud push settles so newly public playlists appear fast.
      loadCommunity();
      if (delayedTimer !== null) window.clearTimeout(delayedTimer);
      delayedTimer = window.setTimeout(() => {
        delayedTimer = null;
        if (active) loadCommunity();
      }, 1800);
    };

    window.addEventListener("opentune:community-playlists:changed", handlePrivacyChange);
    return () => {
      active = false;
      window.removeEventListener("opentune:community-playlists:changed", handlePrivacyChange);
      if (delayedTimer !== null) window.clearTimeout(delayedTimer);
    };
  }, []);
  const [topPicksItems, setTopPicksItems] = useState<
    Array<{ kind: "track"; track: Track } | { kind: "album"; album: Album }>
  >(() => cachedTopPicksItems);
  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchCommunityTopTracks(16).catch(() => []),
      fetchCommunityTopAlbums(12).catch(() => []),
    ]).then(([songs, albums]) => {
      if (!active) return;
      const mixed: Array<{ kind: "track"; track: Track } | { kind: "album"; album: Album }> = [];
      const maxLen = Math.max(songs.length, albums.length);
      for (let i = 0; i < maxLen && mixed.length < 24; i += 1) {
        if (songs[i]) mixed.push({ kind: "track", track: songs[i] });
        if (albums[i] && mixed.length < 24) mixed.push({ kind: "album", album: albums[i] });
      }
      if (mixed.length > 0) {
        cachedTopPicksItems = mixed;
        setTopPicksItems(mixed);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);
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

  const liveProfile = useMemo(
    () => computeListeningProfile(historyEntries, libraryState),
    [historyEntries, libraryState],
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

  const playAlbum = async (album: Album) => {
    try {
      const albumTracks = await libraryController.getAlbumTracks(album);
      if (albumTracks.length > 0) {
        await playerController.playTrackById(albumTracks[0].id, albumTracks, true);
        return;
      }
    } catch {
      // fall through to opening the album
    }
    onOpenAlbum(album);
  };

  const playPlaylist = async (playlist: Playlist) => {
    try {
      const playlistTracks = await libraryController.getPlaylistTracks(playlist);
      if (playlistTracks.length > 0) {
        await playerController.playTrackById(playlistTracks[0].id, playlistTracks, true);
        return;
      }
    } catch {
      // fall through to opening the playlist
    }
    onOpenPlaylist(playlist);
  };

  // 2. For you: fresh Queue-style recommendations ONLY (no wave/history junk, valid artist + artwork)
  const forYouTracks = useMemo(() => {
    const fyShelf = shelves.find((s) => /^for you$/i.test(s.title.trim()));
    const blocked = normalizeBlockedArtistSet(readBlockedArtists());
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    const artistCounts = new Map<string, number>();
    const out: Track[] = [];
    for (const t of fyShelf?.tracks ?? []) {
      if (!isEligibleForYouTrack(t, blocked)) continue;
      if (liveProfile.knownTrackIds.has(t.id)) continue;
      const key = trackIdentityKey(t);
      if (key !== "::" && liveProfile.knownTrackKeys.has(key)) continue;
      if (seenIds.has(t.id) || (key !== "::" && seenKeys.has(key))) continue;
      // Keep the first paint varied too: shelves can arrive one artist at a time.
      const artistKey = normalizeTextKey(cleanArtistName(extractPrimaryArtist(t.artist ?? "")));
      if (artistKey && (artistCounts.get(artistKey) ?? 0) >= 3) continue;
      seenIds.add(t.id);
      if (key !== "::") seenKeys.add(key);
      if (artistKey) artistCounts.set(artistKey, (artistCounts.get(artistKey) ?? 0) + 1);
      out.push(t);
      if (out.length >= 24) break;
    }
    return out;
  }, [shelves, liveProfile]);

  // 3. Albums for you (replaces Top Albums): verified albums/EPs (<= 3 songs heard, real artist + artwork)
  const albumsForYou = useMemo(() => {
    const primary = shelves.find((s) => /albums for you/i.test(s.title))?.albums ?? [];
    const blocked = normalizeBlockedArtistSet(readBlockedArtists());
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    const artistCounts = new Map<string, number>();
    const out: Album[] = [];
    for (const alb of primary) {
      if (!isEligibleForYouAlbum(alb, blocked)) continue;
      const listenedCount = liveProfile.albumListenCounts.get(normalizeTextKey(alb.title)) ?? 0;
      if (listenedCount > 3) continue;
      const key = `${normalizeTextKey(alb.title)}::${normalizeTextKey(cleanArtistName(extractPrimaryArtist(alb.artist ?? "")))}`;
      if (seenIds.has(alb.id) || seenKeys.has(key)) continue;
      // Max two albums per artist, so a half-loaded shelf never shows one artist wall.
      const artistKey = normalizeTextKey(cleanArtistName(extractPrimaryArtist(alb.artist ?? "")));
      if (artistKey && (artistCounts.get(artistKey) ?? 0) >= 2) continue;
      seenIds.add(alb.id);
      seenKeys.add(key);
      if (artistKey) artistCounts.set(artistKey, (artistCounts.get(artistKey) ?? 0) + 1);
      out.push(alb);
      if (out.length >= 24) break;
    }
    return out;
  }, [shelves, liveProfile]);

  // 4. Quick picks (3x3 compact grid): mix of For you + Top picks + Albums for you + history
  type QuickPickItem = { kind: "track"; track: Track } | { kind: "album"; album: Album };
  const quickPickItems = useMemo(() => {
    const qp = shelves.find((s) => /quick picks|listening right now/i.test(s.title));
    const hist = historyEntries
      .map((e) => e.track)
      .filter((t) => t && isCleanMusicTrack(t) && isValidRecommendedArtistName(t.artist));
    const communityTracks = topPicksItems.flatMap((item) => (item.kind === "track" ? [item.track] : []));
    const communityAlbums = topPicksItems.flatMap((item) => (item.kind === "album" ? [item.album] : []));
    const lists: QuickPickItem[][] = [
      forYouTracks.map((track) => ({ kind: "track" as const, track })),
      communityTracks.map((track) => ({ kind: "track" as const, track })),
      albumsForYou.map((album) => ({ kind: "album" as const, album })),
      hist.map((track) => ({ kind: "track" as const, track })),
      (qp?.tracks ?? []).map((track) => ({ kind: "track" as const, track })),
      communityAlbums.map((album) => ({ kind: "album" as const, album })),
      (qp?.albums ?? []).map((album) => ({ kind: "album" as const, album })),
      waveTracks.map((track) => ({ kind: "track" as const, track })),
    ];
    const seen = new Set<string>();
    const out: QuickPickItem[] = [];
    const maxLen = lists.reduce((max, list) => Math.max(max, list.length), 0);
    for (let i = 0; i < maxLen && out.length < 27; i += 1) {
      for (const list of lists) {
        const item = list[i];
        if (!item) continue;
        const key = item.kind === "track" ? `t:${item.track.id}` : `a:${item.album.id}`;
        if (seen.has(key)) continue;
        if (item.kind === "track") {
          if (!isCleanMusicTrack(item.track) || !isValidRecommendedArtistName(item.track.artist)) continue;
        } else if (!isEligibleForYouAlbum(item.album)) {
          continue;
        }
        seen.add(key);
        out.push(item);
        if (out.length >= 27) break;
      }
    }
    return out;
  }, [shelves, forYouTracks, albumsForYou, topPicksItems, historyEntries, waveTracks]);
  const quickPicksTracks = useMemo(
    () => quickPickItems.flatMap((item) => (item.kind === "track" ? [item.track] : [])),
    [quickPickItems],
  );

  const totalQpPages = Math.max(1, Math.ceil(quickPickItems.length / 9));
  const safeQpPage = Math.min(quickPicksPage, totalQpPages - 1);
  const visibleQuickPicks = quickPickItems.slice(safeQpPage * 9, safeQpPage * 9 + 9);

  // 5. Jump back in: JUST listening history (newest first)
  const jumpBackInTracks = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const entry of historyEntries) {
      const t = entry.track;
      if (!t || !isCleanMusicTrack(t) || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= 16) break;
    }
    return out;
  }, [historyEntries]);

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
            "radial-gradient(ellipse 120% 85% at 0% 0%, color-mix(in srgb, var(--color-primary) 26%, transparent), transparent 74%)",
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
                    onPlay={() => void playAlbum(album)}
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
                onClick={() => void playAlbum(albumsForYou[0])}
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
                onPlay={() => void playAlbum(album)}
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
              {quickPicksTracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => void playerController.playTrackById(quickPicksTracks[0].id, quickPicksTracks, true)}
                  className="flex items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1 text-xs font-medium text-foreground transition-all hover:bg-white/[0.13] cursor-pointer"
                >
                  <PlayActiveIcon size={12} className="text-primary" />
                  <span>Play all</span>
                </button>
              )}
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
            {visibleQuickPicks.map((item) => {
              if (item.kind === "album") {
                const album = item.album;
                return (
                  <div
                    key={`qp-alb:${album.id}`}
                    onClick={() => onOpenAlbum(album)}
                    onContextMenu={(e) => openAlbumMenu(e, album)}
                    className="group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-white/[0.06] cursor-pointer min-w-0"
                  >
                    <div className="relative size-11 shrink-0 rounded-lg overflow-hidden bg-white/[0.04]">
                      <TrackArtwork
                        artworkUrl={album.artworkUrl}
                        size={48}
                        preferProxy
                        className="size-full object-cover"
                        iconSize={18}
                      />
                      <button
                        type="button"
                        aria-label={`Play ${album.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void playAlbum(album);
                        }}
                        className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition-opacity group-hover:opacity-100 cursor-pointer"
                      >
                        <PlayActiveIcon size={15} className="text-white ml-0.5" />
                      </button>
                    </div>
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <span className="text-[13px] font-semibold truncate leading-tight text-foreground group-hover:text-white">
                        {album.title}
                      </span>
                      <span className="text-xs text-muted-foreground/80 truncate leading-tight">
                        {album.artist || "Album"}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70">
                      Album
                    </span>
                  </div>
                );
              }
              const track = item.track;
              const isCurrent = currentTrackId === track.id;
              const isTrackPlaying = isCurrent && isPlaying;
              const isLiked = likedTrackIds.has(track.id);
              const art = track.artworkUrl || getVideoArtworkFallback(track.id);
              return (
                <div
                  key={`qp-trk:${track.id}`}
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
                      {track.artist || "Track"}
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


      {/* Section: Tuners Playlists (public community playlists) */}
      {communityPlaylists.length > 0 && (
        <section className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[22px] font-bold tracking-tight text-foreground">
              Tuners <span className="text-primary">Playlists</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button type="button" aria-label="Scroll Tuners Playlists left" onClick={() => scrollRow(communityScrollRef, "left")} className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"><ArrowLeftIcon size={13} /></button>
              <button type="button" aria-label="Scroll Tuners Playlists right" onClick={() => scrollRow(communityScrollRef, "right")} className="grid size-7 place-items-center rounded-full bg-white/[0.06] text-muted-foreground transition hover:bg-white/[0.12] hover:text-foreground cursor-pointer"><ArrowRightIcon size={13} /></button>
            </div>
          </div>
          <div ref={communityScrollRef} className="flex gap-4 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {communityPlaylists.map((playlist) => {
              const displayName = (playlist.ownerUsername || playlist.owner || "OpenTune user").trim() || "OpenTune user";
              const avatarUrl = playlist.ownerAvatarUrl;
              return (
                <div key={playlist.id} className="group w-36 sm:w-40 shrink-0">
                  <button type="button" onClick={() => { void incrementCommunityPlayCount(playlist.id); onOpenPlaylist(playlist); }} className="w-full text-left cursor-pointer">
                    <div className="relative aspect-square w-full overflow-hidden rounded-2xl bg-white/[0.04] shadow-md">
                      <TrackArtwork artworkUrl={playlist.artworkUrl} size={220} variant="playlist" className="size-full object-cover" />
                    </div>
                    <div className="mt-2 min-w-0">
                      <div className="truncate text-[13px] font-semibold text-foreground group-hover:text-primary transition-colors">{playlist.title}</div>
                      <div className="mt-1 flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground">
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt=""
                            className="size-4 shrink-0 rounded-full object-cover"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary/20 text-[9px] font-bold text-primary">
                            {displayName.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span className="truncate">{displayName}</span>
                        <span className="text-muted-foreground/50">·</span>
                        <span className="shrink-0">Playlist</span>
                      </div>
                    </div>
                  </button>
                  <div className="mt-2 flex items-center gap-2">
                    <button type="button" onClick={() => { void saveCommunityPlaylist(playlist.id).then((saved) => { if (saved) onOpenPlaylist(saved); }); }} className="rounded-full bg-white/[0.07] px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-white/[0.12] cursor-pointer">Save</button>
                    <button type="button" onClick={() => { void incrementCommunityPlayCount(playlist.id); onOpenPlaylist(playlist); }} className="rounded-full bg-white/[0.07] px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-white/[0.12] cursor-pointer">Play</button>
                  </div>
                </div>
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
                onPlay={() => void playPlaylist(playlist)}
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
                onPlay={() => void playAlbum(album)}
                onContextMenu={(event) => openAlbumMenu(event, album)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
