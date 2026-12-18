import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Album, Artist, ArtistReference, Track } from "../../datasource/types";
import { cn } from "@/lib/utils";
import { isMacOS } from "../platform";
import { useSpotifyArtistAvatars } from "../../services/SpotifyService";
import { SoundCloudService } from "../../services/SoundCloudService";

type NavigateArtist = (artist: Artist, openInNewTab: boolean) => void;
type NavigateAlbum = (album: Album, openInNewTab?: boolean) => void;
type NavigateSong = (song: Track, openInNewTab?: boolean) => void;

const ArtistNavigationContext = createContext<NavigateArtist | null>(null);
const AlbumNavigationContext = createContext<NavigateAlbum | null>(null);
const SongNavigationContext = createContext<NavigateSong | null>(null);

export function AlbumNavigationProvider({
  children,
  onNavigate,
}: {
  children: ReactNode;
  onNavigate: NavigateAlbum;
}) {
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const navigate = useMemo<NavigateAlbum>(
    () => (album, openInNewTab = false) => navigateRef.current(album, openInNewTab),
    [],
  );

  return (
    <AlbumNavigationContext.Provider value={navigate}>
      {children}
    </AlbumNavigationContext.Provider>
  );
}

export function SongNavigationProvider({
  children,
  onNavigate,
}: {
  children: ReactNode;
  onNavigate: NavigateSong;
}) {
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const navigate = useMemo<NavigateSong>(
    () => (song, openInNewTab = false) => navigateRef.current(song, openInNewTab),
    [],
  );

  return (
    <SongNavigationContext.Provider value={navigate}>
      {children}
    </SongNavigationContext.Provider>
  );
}

export function useAlbumNavigation() {
  return useContext(AlbumNavigationContext);
}

export function useSongNavigation() {
  return useContext(SongNavigationContext);
}

export function useArtistNavigation() {
  return useContext(ArtistNavigationContext);
}



export function ArtistNavigationProvider({
  children,
  onNavigate,
}: {
  children: ReactNode;
  onNavigate: NavigateArtist;
}) {
  /*
   * Stabilised here rather than asking every caller to `useCallback` it. The navigate handler
   * closes over most of App's state, so a correct dependency list would be long and would
   * change constantly anyway — and this provider wraps the whole app, so a new value means
   * every artist link in every list re-renders.
   */
  const navigateRef = useRef(onNavigate);
  navigateRef.current = onNavigate;
  const navigate = useMemo<NavigateArtist>(
    () => (artist, openInNewTab) => navigateRef.current(artist, openInNewTab),
    [],
  );

  return (
    <ArtistNavigationContext.Provider value={navigate}>
      {children}
    </ArtistNavigationContext.Provider>
  );
}

export interface ParsedArtistFeature {
  mainArtists: ArtistReference[];
  featuredArtists: ArtistReference[];
}

export function cleanArtistName(name?: string): string {
  if (!name) return "";
  let cleaned = name.trim();
  cleaned = cleaned.replace(/^EsDeeKid\s*[-–—]?\s*(?=[A-Za-z\u0600-\u06FF])/i, "");
  return cleaned.trim() || name;
}

export function isValidArtistName(name: string): boolean {
  const trimmed = cleanArtistName(name);
  if (!trimmed || trimmed === "Unknown artist") return false;
  // Filter out 4-digit years like 2019, 2024, 1999
  if (/^(?:19|20)\d{2}$/.test(trimmed)) return false;
  // Filter out view counts like "5M views", "1.2B views", "123K plays"
  if (/^\d+(?:[.,]\d+)?\s*[KMB]?\s*(?:views?|plays?)$/i.test(trimmed)) return false;
  // Filter out generic release labels
  if (/^(?:album|single|ep|song|video|official video|audio|remix)$/i.test(trimmed)) return false;
  return true;
}

export function parseTrackArtistsWithFeatures(
  title?: string,
  artistFallback = "",
  artists?: ArtistReference[],
): ParsedArtistFeature {
  const featRegex = /\s*(?:\(|\[|\b)(?:feat\.?|ft\.?|featuring|with)\s+([^()\[\]]+)(?:\)|\])?/i;
  const titleMatch = title ? title.match(featRegex) : null;
  const artistMatch = artistFallback.match(featRegex);

  const rawFeatNames: string[] = [];
  if (titleMatch && titleMatch[1]) {
    rawFeatNames.push(
      ...titleMatch[1]
        .split(/,\s*|\s*&\s*|\s+and\s+/i)
        .map(cleanArtistName)
        .filter(isValidArtistName),
    );
  }
  if (artistMatch && artistMatch[1]) {
    rawFeatNames.push(
      ...artistMatch[1]
        .split(/,\s*|\s*&\s*|\s+and\s+/i)
        .map(cleanArtistName)
        .filter(isValidArtistName),
    );
  }

  const rawArtistsList: ArtistReference[] = [];
  const baseList = (artists && artists.length > 0)
    ? artists
    : [{ id: "", name: artistFallback }];

  for (const item of baseList) {
    if (!item?.name) continue;
    const withoutFeat = item.name.replace(featRegex, "").trim();
    // Split on comma, ampersand, or "and" if separating distinct artists (e.g. "Metro Boomin & Future")
    const subNames = withoutFeat
      .split(/,\s*|\s+&\s+|\s+and\s+|•/i)
      .map(cleanArtistName)
      .filter(isValidArtistName);

    if (subNames.length > 1) {
      subNames.forEach((sName, idx) => {
        rawArtistsList.push({
          id: idx === 0 ? item.id : "",
          name: sName,
        });
      });
    } else {
      const cleaned = cleanArtistName(withoutFeat);
      if (isValidArtistName(cleaned)) {
        rawArtistsList.push({
          id: item.id,
          name: cleaned,
        });
      }
    }
  }

  const existingArtists = rawArtistsList;

  const mainArtists: ArtistReference[] = [];
  const featuredArtists: ArtistReference[] = [];
  const featLowerSet = new Set(rawFeatNames.map((n) => n.toLowerCase()));

  for (const a of existingArtists) {
    if (featLowerSet.has(a.name.toLowerCase())) {
      featuredArtists.push(a);
    } else {
      mainArtists.push(a);
    }
  }

  for (const featName of rawFeatNames) {
    if (
      !featuredArtists.some((a) => a.name.toLowerCase() === featName.toLowerCase()) &&
      !mainArtists.some((a) => a.name.toLowerCase() === featName.toLowerCase())
    ) {
      featuredArtists.push({ id: "", name: featName });
    }
  }

  if (mainArtists.length === 0 && existingArtists.length > 0) {
    mainArtists.push(existingArtists[0]);
  }

  const dedupeArtists = (list: ArtistReference[]): ArtistReference[] => {
    const map = new Map<string, ArtistReference>();
    for (const item of list) {
      const cleanName = cleanArtistName(item.name);
      if (!isValidArtistName(cleanName)) continue;
      const key = cleanName.toLowerCase();
      const existing = map.get(key);
      const updatedItem = { ...item, name: cleanName };
      if (!existing) {
        map.set(key, updatedItem);
      } else if (!existing.id && updatedItem.id) {
        map.set(key, updatedItem);
      }
    }
    return Array.from(map.values());
  };

  return {
    mainArtists: dedupeArtists(mainArtists),
    featuredArtists: dedupeArtists(featuredArtists),
  };
}

export function ArtistAvatarStack({
  artists,
  fallback = "",
  trackTitle,
  className,
}: {
  artists?: ArtistReference[];
  fallback?: string;
  trackTitle?: string;
  className?: string;
}) {
  const { mainArtists } = useMemo(
    () => parseTrackArtistsWithFeatures(trackTitle, fallback, artists),
    [trackTitle, fallback, artists],
  );
  const topArtists = useMemo(() => mainArtists.slice(0, 3), [mainArtists]);
  const isSoundCloudTrack = useMemo(
    () => topArtists.some((a) => /^sc_user_/i.test(a.id)),
    [topArtists],
  );

  const [scAvatars, setScAvatars] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const a of topArtists) {
      const scUrl = /^sc_user_/i.test(a.id)
        ? a.artworkUrl || SoundCloudService.getCachedUserAvatar(a.id)
        : undefined;
      const url = scUrl ?? (!isSoundCloudTrack ? a.artworkUrl : undefined);
      if (url) initial[a.id || a.name] = url;
    }
    return initial;
  });

  useEffect(() => {
    const next: Record<string, string> = {};
    const missingSc: ArtistReference[] = [];
    for (const a of topArtists) {
      if (/^sc_user_/i.test(a.id)) {
        const scUrl = a.artworkUrl || SoundCloudService.getCachedUserAvatar(a.id);
        if (scUrl) {
          next[a.id || a.name] = scUrl;
        } else {
          missingSc.push(a);
        }
      } else if (a.artworkUrl) {
        next[a.id || a.name] = a.artworkUrl;
      }
    }
    setScAvatars(next);
    if (missingSc.length === 0) return;

    let active = true;
    void Promise.all(
      missingSc.map(async (a) => ({
        key: a.id || a.name,
        url: await SoundCloudService.getUserAvatar(a.id, a.name),
      })),
    ).then((entries) => {
      if (!active) return;
      const merged = { ...next };
      let changed = false;
      for (const entry of entries) {
        if (entry.url) {
          merged[entry.key] = entry.url;
          changed = true;
        }
      }
      if (changed) setScAvatars(merged);
    });

    return () => {
      active = false;
    };
  }, [topArtists]);

  const spotifyLookupNames = useMemo(() => {
    if (isSoundCloudTrack) return [];
    return topArtists
      .filter((a) => !(a.artworkUrl || scAvatars[a.id || a.name]))
      .map((a) => a.name)
      .filter(Boolean);
  }, [isSoundCloudTrack, topArtists, scAvatars]);

  const spotifyAvatars = useSpotifyArtistAvatars(spotifyLookupNames);
  const avatars = useMemo(() => {
    const direct = topArtists
      .map((a) => a.artworkUrl || scAvatars[a.id || a.name])
      .filter((url): url is string => Boolean(url));
    if (isSoundCloudTrack) return direct;
    return [...direct, ...spotifyAvatars].slice(0, 3);
  }, [topArtists, scAvatars, isSoundCloudTrack, spotifyAvatars]);

  if (avatars.length === 0) return null;

  return (
    <span className={cn("inline-flex shrink-0 items-center -space-x-1.5", className)}>
      {avatars.map((url, idx) => (
        <img
          key={`${url}:${idx}`}
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          style={{ zIndex: avatars.length - idx }}
          className="relative size-4 shrink-0 rounded-full object-cover ring-1 ring-black/70"
          loading="eager"
        />
      ))}
    </span>
  );
}

export function ArtistLinks({
  artists,
  fallback = "",
  trackTitle,
  className,
  interactive = true,
  suppressArtistId,
}: {
  artists?: ArtistReference[];
  fallback?: string;
  trackTitle?: string;
  className?: string;
  interactive?: boolean;
  suppressArtistId?: string;
}) {
  const navigate = useContext(ArtistNavigationContext);

  if (!navigate) {
    return <span className={className}>{fallback}</span>;
  }

  const openArtist = (
    event: MouseEvent<HTMLSpanElement> | KeyboardEvent<HTMLSpanElement>,
    artist: ArtistReference,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const hasPrimaryModifier = isMacOS ? event.metaKey : event.ctrlKey;
    const openInNewTab = "button" in event
      ? event.button === 1 || event.shiftKey || hasPrimaryModifier
      : event.shiftKey || hasPrimaryModifier;
    navigate({ id: artist.id, name: artist.name }, openInNewTab);
  };

  const isSuppressed = (artist: ArtistReference) =>
    suppressArtistId && artist.id === suppressArtistId;

  const renderArtist = (artist: ArtistReference) => {
    const suppressed = isSuppressed(artist);
    const isDisabled = !interactive || suppressed;
    return (
      <span className={cn("min-w-0", isDisabled && "pointer-events-none")}>
        {isDisabled ? (
          <span className="text-inherit">
            {artist.name}
          </span>
        ) : (
          <span
            className="cursor-pointer rounded-sm text-inherit no-underline transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            role="link"
            tabIndex={0}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => openArtist(event, artist)}
            onAuxClick={(event) => {
              if (event.button === 1) openArtist(event, artist);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                openArtist(event, artist);
              }
            }}
          >
            {artist.name}
          </span>
        )}
      </span>
    );
  };

  const { mainArtists, featuredArtists } = parseTrackArtistsWithFeatures(trackTitle, fallback, artists);

  return (
    <span className={className}>
      {mainArtists.map((artist, index) => (
        <span key={`main:${artist.id}:${artist.name}`}>
          {index > 0 && ", "}
          {renderArtist(artist)}
        </span>
      ))}
      {featuredArtists.length > 0 && (
        <span className="text-muted-foreground">
          {" feat. "}
          {featuredArtists.map((artist, index) => (
            <span key={`feat:${artist.id}:${artist.name}`}>
              {index > 0 && ", "}
              {renderArtist(artist)}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
