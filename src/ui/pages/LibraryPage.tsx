import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { cn } from "@/lib/utils";
import { CloseIcon, EyeClosedIcon, EyeIcon, PlusIcon, SearchIcon } from "@/ui/icons";
import type { Album, Artist, Playlist } from "../../datasource/types";
import type { LibraryState } from "../../player/LibraryController";
import { type PlayerControllerActions } from "../../player/playerStore";
import {
  createLocalPlaylist,
  getLocalPlaylistItems,
  localPlaylistToPlaylist,
  subscribeToLocalPlaylists,
} from "../../player/localPlaylists";
import {
  scanAddedLocalFiles,
  scanLocalMusicFolder,
  useAddedLocalFilePaths,
  useLocalMusicFolder,
} from "../../player/localFilesManager";
import { usePlayHistory } from "../../player/playHistory";
import { useOfflineState } from "../../player/offlineStore";
import { AlbumCard } from "../components/AlbumCard";
import { TrackArtwork } from "../components/TrackArtwork";
import { usePlaylistContextMenu } from "../components/PlaylistContextMenu";
import { isLikedSongsId } from "../likedSongsArtwork";
import { useHiddenPlaylistIds } from "../settings/hiddenPlaylists";
import { CollectionIconTile, type CollectionTileVariant } from "../components/CollectionIconTile";

type LibraryTab = "all" | "playlists" | "albums" | "artists";

const TABS: Array<{ value: LibraryTab; label: string }> = [
  { value: "all", label: "All" },
  { value: "playlists", label: "Playlists" },
  { value: "albums", label: "Albums" },
  { value: "artists", label: "Artists" },
];

const GRID = "grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr))]";

function matches(query: string, ...fields: Array<string | undefined>): boolean {
  if (!query) return true;
  return fields.some((field) => field?.toLocaleLowerCase().includes(query));
}

function CollectionPlaylistCard({
  variant,
  title,
  count,
  onClick,
}: {
  variant: CollectionTileVariant;
  title: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl cursor-pointer"
    >
      <div className="w-full aspect-square overflow-hidden rounded-2xl transition-transform duration-200 group-hover:scale-[1.02] shadow-md">
        <CollectionIconTile
          variant={variant}
          sizeClass="size-full rounded-2xl"
          iconSize={56}
        />
      </div>
      <span className="mt-2.5 truncate text-sm font-semibold text-foreground group-hover:text-white">
        {title}
      </span>
      <span className="truncate text-xs text-muted-foreground tabular-nums">
        {count} {count === 1 ? "song" : "songs"}
      </span>
    </button>
  );
}

export function LibraryPage({
  libraryState,
  playerController: _playerController,
  onOpenAlbum,
  onOpenArtist,
  onOpenPlaylist,
  onOpenHistory,
  onOpenLocalFiles,
}: {
  libraryState: LibraryState;
  playerController: PlayerControllerActions;
  onOpenAlbum: (album: Album) => void;
  onOpenArtist: (artist: Artist) => void;
  onOpenPlaylist: (playlist: Playlist) => void;
  onOpenHistory?: () => void;
  onOpenLocalFiles?: () => void;
}) {
  const [tab, setTab] = useState<LibraryTab>("all");
  const [query, setQuery] = useState("");
  const [isCreatingPlaylist, setIsCreatingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const { openPlaylistMenu, openAlbumMenu } = usePlaylistContextMenu();

  const localPlaylists = useSyncExternalStore(
    subscribeToLocalPlaylists,
    getLocalPlaylistItems,
    getLocalPlaylistItems,
  );

  // History count (100% local play history)
  const historyEntries = usePlayHistory();
  const historyCount = useMemo(() => {
    const ids = new Set<string>(historyEntries.map((e) => e.track.id));
    return ids.size;
  }, [historyEntries]);

  // Local "On this device" count (local added/scanned files + offline downloads)
  const offline = useOfflineState();
  const localFolder = useLocalMusicFolder();
  const addedPaths = useAddedLocalFilePaths();
  const [localFileCount, setLocalFileCount] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      localFolder ? scanLocalMusicFolder(localFolder).catch(() => []) : Promise.resolve([]),
      addedPaths.length > 0 ? scanAddedLocalFiles(addedPaths).catch(() => []) : Promise.resolve([]),
    ]).then(([folderTracks, addedTracks]) => {
      if (!active) return;
      const byPath = new Set<string>();
      for (const t of [...addedTracks, ...folderTracks]) {
        byPath.add(t.localPath || t.id);
      }
      setLocalFileCount(byPath.size);
    });
    return () => {
      active = false;
    };
  }, [localFolder, addedPaths]);

  const localDeviceCount = localFileCount + Object.keys(offline.entries).length;

  const library = libraryState.library;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const isFiltering = normalizedQuery.length > 0;

  const likedCount = library?.likedSongs.length ?? 0;

  const albums = useMemo(
    () =>
      (library?.albums ?? []).filter((album) =>
        matches(normalizedQuery, album.title, album.artist),
      ),
    [library?.albums, normalizedQuery],
  );

  const playlists = useMemo(() => {
    const remote = (library?.playlists ?? []).filter((p) => {
      if (isLikedSongsId(p.id, p.kind)) return false;
      if (p.id === "SE" || p.id.startsWith("MPSP")) return false;
      if (/^episodes for later$/i.test(p.title.trim())) return false;
      if (/podcast|بودكاست/i.test(p.owner ?? "")) return false;
      return true;
    });
    const all = [...localPlaylists, ...remote];
    return all.filter((playlist) => matches(normalizedQuery, playlist.title, playlist.owner));
  }, [library?.playlists, localPlaylists, normalizedQuery]);

  const hiddenPlaylistIds = useHiddenPlaylistIds();
  const hiddenPlaylistIdSet = useMemo(() => new Set(hiddenPlaylistIds), [hiddenPlaylistIds]);
  const [showHiddenPlaylists, setShowHiddenPlaylists] = useState(false);
  const visiblePlaylists = useMemo(
    () => playlists.filter((item) => !hiddenPlaylistIdSet.has(item.id)),
    [playlists, hiddenPlaylistIdSet],
  );
  const hiddenPlaylistCount = playlists.length - visiblePlaylists.length;
  const displayedPlaylists = showHiddenPlaylists ? playlists : visiblePlaylists;

  const allArtists = useMemo(() => {
    const byId = new Map<string, Artist>();
    const artworkByName = new Map(
      (library?.artists ?? [])
        .filter((artist) => artist.artworkUrl)
        .map((artist) => [artist.name.trim().toLocaleLowerCase(), artist.artworkUrl] as const),
    );
    const remember = (reference: { id?: string; name?: string; artworkUrl?: string }) => {
      const name = reference.name?.trim();
      if (!name) return;
      const artworkUrl =
        reference.artworkUrl ??
        (reference.id ? undefined : artworkByName.get(name.toLocaleLowerCase()));
      const key = reference.id ?? `name:${name.toLocaleLowerCase()}`;
      const existing = byId.get(key);
      if (existing) {
        if (!existing.artworkUrl && artworkUrl) existing.artworkUrl = artworkUrl;
        return;
      }
      byId.set(key, { id: reference.id ?? key, name, artworkUrl });
    };

    for (const artist of library?.artists ?? []) remember(artist);
    for (const album of library?.albums ?? []) {
      if (album.artists?.length) album.artists.forEach((item) => remember(item));
      else remember({ name: album.artist });
    }
    for (const track of [...(library?.likedSongs ?? []), ...(library?.librarySongs ?? [])]) {
      if (track.artists?.length) track.artists.forEach((item) => remember(item));
      else remember({ name: track.artist });
    }
    return [...byId.values()];
  }, [library?.albums, library?.artists, library?.likedSongs, library?.librarySongs]);

  const artists = useMemo(
    () => allArtists.filter((artist) => matches(normalizedQuery, artist.name)),
    [allArtists, normalizedQuery],
  );

  const tabsId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectTab = useCallback((next: LibraryTab) => {
    setTab(next);
  }, []);

  const onTabKeyDown = useCallback(
    (event: ReactKeyboardEvent, index: number) => {
      const last = TABS.length - 1;
      const next =
        event.key === "ArrowRight"
          ? index === last
            ? 0
            : index + 1
          : event.key === "ArrowLeft"
            ? index === 0
              ? last
              : index - 1
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? last
                : -1;
      if (next < 0) return;
      event.preventDefault();
      selectTab(TABS[next].value);
      tabRefs.current[next]?.focus();
    },
    [selectTab],
  );

  const handleOpenLikedSongs = () => {
    const base = library?.likedSongsPlaylist ?? {
      id: "LM",
      title: "Liked Songs",
      owner: "You",
      kind: "liked-songs" as const,
    };
    onOpenPlaylist({
      ...base,
      id: "LM",
      title: "Liked Songs",
      kind: "liked-songs",
    });
  };

  const handleCreatePlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newPlaylistName.trim();
    if (!trimmed) return;
    const created = createLocalPlaylist(trimmed);
    setNewPlaylistName("");
    setIsCreatingPlaylist(false);
    onOpenPlaylist(localPlaylistToPlaylist(created));
  };

  const showPinnedLiked = matches(normalizedQuery, "Liked Songs");
  const showPinnedHistory = matches(normalizedQuery, "History");
  const showPinnedDevice = matches(normalizedQuery, "On this device");

  const showPlaylistsSection = tab === "all" || tab === "playlists";
  const showAlbumsSection = tab === "all" || tab === "albums";
  const showArtistsSection = tab === "all" || tab === "artists";

  return (
    <div className="flex flex-col gap-6 pb-6">
      {/* Top Filter Pills + Search + New Playlist */}
      <header className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div
          className="flex flex-wrap items-center gap-2"
          role="tablist"
          aria-label="Library section"
        >
          {TABS.map((item, index) => {
            const active = tab === item.value;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                id={`${tabsId}-tab-${item.value}`}
                aria-selected={active}
                aria-controls={`${tabsId}-panel`}
                tabIndex={active ? 0 : -1}
                ref={(node) => {
                  tabRefs.current[index] = node;
                }}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                onClick={() => selectTab(item.value)}
                className={cn(
                  "rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "bg-white/[0.06] text-muted-foreground hover:bg-white/[0.11] hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 rounded-lg bg-white/[0.06] border border-white/[0.06] px-3 py-1.5 text-muted-foreground focus-within:border-white/20 focus-within:text-foreground">
            <SearchIcon size={14} aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter library"
              aria-label="Filter library"
              className="w-36 sm:w-44 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/75"
            />
            {isFiltering && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear filter"
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <CloseIcon size={12} />
              </button>
            )}
          </label>

          <button
            type="button"
            onClick={() => setIsCreatingPlaylist((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg bg-white/[0.08] px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-white/[0.14] transition-colors cursor-pointer"
          >
            <PlusIcon size={14} aria-hidden="true" />
            <span>New playlist</span>
          </button>
        </div>
      </header>

      {isCreatingPlaylist && (
        <form
          onSubmit={handleCreatePlaylist}
          className="flex items-center gap-2 rounded-xl bg-white/[0.04] border border-white/10 p-3 max-w-md"
        >
          <input
            type="text"
            autoFocus
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            placeholder="Playlist name..."
            className="flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="submit"
            disabled={!newPlaylistName.trim()}
            className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50 cursor-pointer"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => {
              setIsCreatingPlaylist(false);
              setNewPlaylistName("");
            }}
            className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
          >
            Cancel
          </button>
        </form>
      )}

      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-tab-${tab}`} className="flex flex-col gap-8">
        {/* Playlists + Special Collection Cards (Liked Songs, History, On this device) */}
        {showPlaylistsSection && (
          <section className="flex flex-col gap-3">
            {hiddenPlaylistCount > 0 && (
              <button
                type="button"
                onClick={() => setShowHiddenPlaylists((current) => !current)}
                className="flex w-fit items-center gap-1.5 rounded-full bg-card/70 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
              >
                {showHiddenPlaylists ? <EyeClosedIcon size={14} /> : <EyeIcon size={14} />}
                {showHiddenPlaylists ? "Hide hidden playlists" : `Show ${hiddenPlaylistCount} hidden`}
              </button>
            )}

            <div className={GRID}>
              {showPinnedLiked && (
                <CollectionPlaylistCard
                  variant="liked"
                  title="Liked Songs"
                  count={likedCount}
                  onClick={handleOpenLikedSongs}
                />
              )}

              {showPinnedHistory && (
                <CollectionPlaylistCard
                  variant="history"
                  title="History"
                  count={historyCount}
                  onClick={() => onOpenHistory?.()}
                />
              )}

              {showPinnedDevice && (
                <CollectionPlaylistCard
                  variant="device"
                  title="On this device"
                  count={localDeviceCount}
                  onClick={() => onOpenLocalFiles?.()}
                />
              )}

              {displayedPlaylists.map((playlist) => (
                <div
                  key={playlist.id}
                  className={hiddenPlaylistIdSet.has(playlist.id) ? "opacity-40" : undefined}
                >
                  <AlbumCard
                    artworkUrl={playlist.artworkUrl}
                    playlist={playlist}
                    title={playlist.title}
                    subtitle={playlist.owner || "Playlist"}
                    onClick={() => onOpenPlaylist(playlist)}
                    onContextMenu={(event) => openPlaylistMenu(event, playlist)}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Albums */}
        {showAlbumsSection && (albums.length > 0 || tab === "albums") && (
          <section className="flex flex-col gap-3">
            {tab === "all" && (
              <h2 className="text-lg font-bold tracking-tight text-foreground">Albums</h2>
            )}
            {albums.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {query ? `No albums match "${query}".` : "No saved albums yet."}
              </p>
            ) : (
              <div className={GRID}>
                {albums.map((album) => (
                  <AlbumCard
                    key={album.id}
                    artworkUrl={album.artworkUrl}
                    title={album.title}
                    subtitle={album.artist}
                    onClick={() => onOpenAlbum(album)}
                    onContextMenu={(event) => openAlbumMenu(event, album)}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* Artists */}
        {showArtistsSection && (artists.length > 0 || tab === "artists") && (
          <section className="flex flex-col gap-3">
            {tab === "all" && (
              <h2 className="text-lg font-bold tracking-tight text-foreground">Artists</h2>
            )}
            {artists.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {query ? `No artists match "${query}".` : "No saved artists yet."}
              </p>
            ) : (
              <div className={GRID}>
                {artists.map((artist) => (
                  <button
                    key={artist.id}
                    type="button"
                    onClick={() => onOpenArtist(artist)}
                    className="group/artist flex flex-col items-center gap-3 rounded-2xl bg-card/50 p-4 text-center transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    <TrackArtwork
                      className="size-24 rounded-full transition-transform duration-200 group-hover/artist:scale-[1.04]"
                      size={96}
                      artworkUrl={artist.artworkUrl}
                      iconSize={28}
                      variant="artist"
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="line-clamp-2 text-sm font-medium text-foreground">
                        {artist.name}
                      </span>
                      <span className="text-xs text-muted-foreground">Artist</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

      </div>
    </div>
  );
}
