import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Film,
  Gamepad2,
  RefreshCw,
  Search,
  Settings,
  Tv,
  X,
} from 'lucide-react';
import comiTvIcon from './assets/images/comi_tv_icon_v2_1796496869790.jpg';
import {
  AlphabetFilterBar,
  matchesAlphabetFilter,
} from './components/AlphabetFilterBar.tsx';
import { HeroSpotlight } from './components/HeroSpotlight.tsx';
import { MediaCard } from './components/MediaCard.tsx';
import { MediaRow } from './components/MediaRow.tsx';
import { RemotePad } from './components/RemotePad.tsx';
import { useTvNavigation } from './hooks/useTvNavigation.ts';

const MediaDetailModal = lazy(() =>
  import('./components/MediaDetailModal.tsx').then((m) => ({ default: m.MediaDetailModal }))
);
const SourcesModal = lazy(() =>
  import('./components/SourcesModal.tsx').then((m) => ({ default: m.SourcesModal }))
);
const VideoPlayerModal = lazy(() =>
  import('./components/VideoPlayerModal.tsx').then((m) => ({ default: m.VideoPlayerModal }))
);
import { useWatchHistory } from './hooks/useWatchHistory.ts';
import { useWatchlist } from './hooks/useWatchlist.ts';
import { apiUrl, resolveMediaUrl } from './lib/api.ts';
import type {
  CatalogResponse,
  ChannelDetailResponse,
  EpisodeEntry,
  MediaItem,
} from './types.ts';

type NavTab = 'home' | 'serials' | 'movies' | 'web-series' | 'channels';
type MovieLang = 'all' | 'hindi' | 'punjabi' | 'regional' | 'old';

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'serials', label: 'Serials' },
  { id: 'movies', label: 'Movies' },
  { id: 'web-series', label: 'Web Series' },
  { id: 'channels', label: 'Channels' },
];

const MOVIE_LANGS: Array<{ id: MovieLang; label: string }> = [
  { id: 'all', label: 'All Movies' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'punjabi', label: 'Punjabi' },
  { id: 'regional', label: 'Regional Dubbed' },
  { id: 'old', label: 'Classic' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedChannelSlug, setSelectedChannelSlug] = useState<string>('');
  const [channelDetail, setChannelDetail] = useState<ChannelDetailResponse | null>(null);
  const [channelLoading, setChannelLoading] = useState(false);

  const [serialChannelFilter, setSerialChannelFilter] = useState<string>('all');
  const [serialStatusFilter, setSerialStatusFilter] = useState<'all' | 'current' | 'archive'>('all');
  const [serialLetter, setSerialLetter] = useState<string>('ALL');

  const [movieLang, setMovieLang] = useState<MovieLang>('all');
  const [movieViewMode, setMovieViewMode] = useState<'featured' | 'az'>('featured');
  const [hideCamMovies, setHideCamMovies] = useState<boolean>(true);
  const [movieLetter, setMovieLetter] = useState<string>('ALL');
  const [moviesList, setMoviesList] = useState<MediaItem[]>([]);
  const [moviesLoading, setMoviesLoading] = useState(false);

  const [wsViewMode, setWsViewMode] = useState<'featured' | 'az'>('featured');
  const [wsLetter, setWsLetter] = useState<string>('ALL');

  const [selectedItem, setSelectedItem] = useState<MediaItem | null>(null);
  const [playerSession, setPlayerSession] = useState<{
    targetUrl: string;
    targetTitle: string;
    episodes?: EpisodeEntry[];
    activeEpisodeIndex?: number;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [remoteVisible, setRemoteVisible] = useState(false);
  const [clientPopupsBlocked, setClientPopupsBlocked] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(60);

  useEffect(() => {
    setVisibleLimit(60);
  }, [
    activeTab,
    serialChannelFilter,
    serialStatusFilter,
    serialLetter,
    movieLang,
    movieViewMode,
    hideCamMovies,
    movieLetter,
    wsViewMode,
    wsLetter,
    searchQuery,
  ]);

  const { history, recordPlay, updateProgress, getSavedPosition, removeHistoryItem, clearHistory } = useWatchHistory();
  const { watchlist, isInWatchlist, toggleWatchlist, removeFromWatchlist, clearWatchlist } = useWatchlist();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastSyncRef = useRef<number>(Date.now());
  const hydratedUrlsRef = useRef<Set<string>>(new Set());
  const inFlightPosterUrlsRef = useRef<Set<string>>(new Set());

  const fetchCatalog = useCallback(async (forceRefresh = false, silent = false) => {
    if (!silent) {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
    }

    try {
      const res = await fetch(apiUrl(forceRefresh ? '/api/catalog?refresh=1' : '/api/catalog'));
      if (!res.ok) {
        throw new Error(`Catalog request failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as CatalogResponse;
      lastSyncRef.current = Date.now();
      setCatalog(data);
      setMoviesList((prev) => (movieLang === 'all' || prev.length === 0 ? data.movies : prev));
      if (data.channels.length > 0) {
        setSelectedChannelSlug((prev) => prev || data.channels[0].slug);
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load media catalog');
      }
    } finally {
      if (!silent) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [movieLang]);

  useEffect(() => {
    fetchCatalog(false, false);
  }, [fetchCatalog]);

  // Auto-sync catalog every 10 minutes and when returning to the tab
  useEffect(() => {
    const TEN_MINUTES_MS = 10 * 60 * 1000;
    const TWO_MINUTES_MS = 2 * 60 * 1000;

    const timer = setInterval(() => {
      void fetchCatalog(false, true);
    }, TEN_MINUTES_MS);

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastSyncRef.current > TWO_MINUTES_MS
      ) {
        void fetchCatalog(false, true);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetchCatalog]);

  // Fetch specific channel details when viewing Channels tab
  useEffect(() => {
    if (activeTab !== 'channels' || !selectedChannelSlug) return;
    let cancelled = false;
    setChannelLoading(true);

    fetch(apiUrl(`/api/channel?slug=${encodeURIComponent(selectedChannelSlug)}`))
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to load channel shows');
        return res.json() as Promise<ChannelDetailResponse>;
      })
      .then((data) => {
        if (!cancelled) {
          setChannelDetail(data);
          setChannelLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setChannelDetail(null);
          setChannelLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedChannelSlug]);

  // Fetch movies by language category when changed
  useEffect(() => {
    if (activeTab !== 'movies') return;
    if (movieLang === 'all' && catalog?.movies) {
      setMoviesList(catalog.movies);
      return;
    }

    let cancelled = false;
    setMoviesLoading(true);

    fetch(apiUrl(`/api/movies?lang=${encodeURIComponent(movieLang)}`))
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to load movies');
        return res.json() as Promise<{ movies: MediaItem[] }>;
      })
      .then((data) => {
        if (!cancelled) {
          setMoviesList(data.movies);
          setMoviesLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setMoviesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, movieLang, catalog?.movies]);

  const handleBack = useCallback(() => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => void;
    };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (typeof doc.exitFullscreen === 'function') {
        doc.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        doc.webkitExitFullscreen();
      }
      return;
    }
    if (playerSession) {
      setPlayerSession(null);
      return;
    }
    if (selectedItem) {
      setSelectedItem(null);
      return;
    }
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    if (searchQuery || searchOpen) {
      setSearchQuery('');
      setSearchOpen(false);
      return;
    }
    if (activeTab !== 'home') {
      setActiveTab('home');
    }
  }, [playerSession, selectedItem, settingsOpen, searchQuery, searchOpen, activeTab]);

  const handleQuickSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }, []);

  const handlePopupBlocked = useCallback(() => {
    setClientPopupsBlocked((c) => c + 1);
  }, []);

  const handleSelectItem = useCallback((item: MediaItem) => {
    if (item.kind === 'episode') {
      recordPlay(item);
      setPlayerSession({
        targetUrl: item.url,
        targetTitle: item.title,
      });
      return;
    }
    setSelectedItem(item);
  }, [recordPlay]);

  const handleStartPlay = useCallback(
    (
      url: string,
      title: string,
      episodes?: EpisodeEntry[],
      activeEpisodeIndex?: number
    ) => {
      if (selectedItem) {
        recordPlay({
          ...selectedItem,
          url,
          title,
          kind: selectedItem.kind === 'movie' ? 'movie' : 'episode',
        });
      }
      setPlayerSession({
        targetUrl: url,
        targetTitle: title,
        episodes,
        activeEpisodeIndex,
      });
    },
    [recordPlay, selectedItem]
  );

  useTvNavigation({
    hasModalOpen: Boolean(playerSession || selectedItem || settingsOpen),
    onBack: handleBack,
    onQuickSearch: handleQuickSearch,
    onPopupBlocked: handlePopupBlocked,
  });

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!catalog || !normalizedQuery) return [];
    const pool = [
      ...catalog.trendingTv,
      ...catalog.trendingMovies,
      ...catalog.trendingWebSeries,
      ...catalog.shows,
      ...catalog.movies,
      ...catalog.webSeries,
    ];
    const seen = new Set<string>();
    return pool.filter((item) => {
      if (seen.has(item.url)) return false;
      const match =
        item.title.toLowerCase().includes(normalizedQuery) ||
        (item.channel?.toLowerCase().includes(normalizedQuery) ?? false) ||
        (item.category?.toLowerCase().includes(normalizedQuery) ?? false);
      if (match) seen.add(item.url);
      return match;
    });
  }, [catalog, normalizedQuery]);

  const filteredSerials = useMemo(() => {
    if (!catalog) return [];
    let base =
      serialChannelFilter === 'all'
        ? catalog.shows
        : catalog.shows.filter((s) => s.channelSlug === serialChannelFilter);

    if (serialStatusFilter === 'current') {
      base = base.filter((s) => s.category !== 'Archive Show');
    } else if (serialStatusFilter === 'archive') {
      base = base.filter((s) => s.category === 'Archive Show');
    }

    if (serialLetter !== 'ALL') {
      base = base.filter((s) => matchesAlphabetFilter(s.title, serialLetter));
    }

    if (!normalizedQuery) return base;
    return base.filter((s) => s.title.toLowerCase().includes(normalizedQuery));
  }, [catalog, serialChannelFilter, serialStatusFilter, serialLetter, normalizedQuery]);

  const filteredMovies = useMemo(() => {
    let base = moviesList;
    if (hideCamMovies) {
      base = base.filter((m) => m.category !== 'CAM / Early Release');
    }
    if (!normalizedQuery && movieViewMode === 'featured') {
      const withPosters = base.filter((m) => Boolean(m.image));
      if (withPosters.length > 0) base = withPosters;
    } else if (movieViewMode === 'az' && movieLetter !== 'ALL') {
      base = base.filter((m) => matchesAlphabetFilter(m.title, movieLetter));
    }
    if (!normalizedQuery) return base;
    return base.filter((m) => m.title.toLowerCase().includes(normalizedQuery));
  }, [moviesList, hideCamMovies, movieViewMode, movieLetter, normalizedQuery]);

  const filteredWebSeries = useMemo(() => {
    let base = catalog?.webSeries || [];
    if (!normalizedQuery && wsViewMode === 'featured') {
      const withPosters = base.filter((w) => Boolean(w.image));
      if (withPosters.length > 0) base = withPosters;
    } else if (wsViewMode === 'az' && wsLetter !== 'ALL') {
      base = base.filter((w) => matchesAlphabetFilter(w.title, wsLetter));
    }
    if (!normalizedQuery) return base;
    return base.filter((w) => w.title.toLowerCase().includes(normalizedQuery));
  }, [catalog?.webSeries, wsViewMode, wsLetter, normalizedQuery]);

  // Automatically hydrate missing poster thumbnails for currently visible cards
  useEffect(() => {
    let visibleItems: MediaItem[] = [];
    if (normalizedQuery && activeTab === 'home') {
      visibleItems = searchResults.slice(0, visibleLimit);
    } else if (activeTab === 'home' && catalog) {
      visibleItems = [...catalog.latestEpisodes.slice(0, 24)];
    } else if (activeTab === 'serials') {
      visibleItems = filteredSerials.slice(0, visibleLimit);
    } else if (activeTab === 'movies') {
      visibleItems = filteredMovies.slice(0, visibleLimit);
    } else if (activeTab === 'web-series') {
      visibleItems = filteredWebSeries.slice(0, visibleLimit);
    } else if (activeTab === 'channels' && channelDetail) {
      visibleItems = [...channelDetail.currentShows, ...channelDetail.archiveShows].slice(0, visibleLimit);
    }

    const missingUrls = visibleItems
      .filter(
        (item) =>
          !item.image &&
          !hydratedUrlsRef.current.has(item.url) &&
          !inFlightPosterUrlsRef.current.has(item.url)
      )
      .map((item) => item.url);

    if (missingUrls.length === 0) return;

    const BATCH_SIZE = 24;
    const chunks: string[][] = [];
    for (let i = 0; i < missingUrls.length; i += BATCH_SIZE) {
      chunks.push(missingUrls.slice(i, i + BATCH_SIZE));
    }

    missingUrls.forEach((u) => inFlightPosterUrlsRef.current.add(u));

    const patchList = (list: MediaItem[], posters: Record<string, string>) =>
      list.map((item) =>
        !item.image && posters[item.url] ? { ...item, image: posters[item.url] } : item
      );

    for (const chunk of chunks) {
      fetch(apiUrl('/api/posters'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: chunk }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { posters?: Record<string, string> } | null) => {
          if (!data?.posters) return;
          const posters = data.posters;
          for (const url of chunk) {
            if (posters[url]) hydratedUrlsRef.current.add(url);
          }
          if (Object.keys(posters).length === 0) return;

          setCatalog((prev) =>
            prev
              ? {
                  ...prev,
                  shows: patchList(prev.shows, posters),
                  movies: patchList(prev.movies, posters),
                  webSeries: patchList(prev.webSeries, posters),
                  latestEpisodes: patchList(prev.latestEpisodes, posters),
                  trendingWebSeries: patchList(prev.trendingWebSeries, posters),
                }
              : prev
          );
          setMoviesList((prev) => patchList(prev, posters));
          setChannelDetail((prev) =>
            prev
              ? {
                  ...prev,
                  currentShows: patchList(prev.currentShows, posters),
                  archiveShows: patchList(prev.archiveShows, posters),
                }
              : prev
          );
        })
        .catch(() => {})
        .finally(() => {
          chunk.forEach((u) => inFlightPosterUrlsRef.current.delete(u));
        });
    }
  }, [
    activeTab,
    normalizedQuery,
    visibleLimit,
    catalog,
    searchResults,
    filteredSerials,
    filteredMovies,
    filteredWebSeries,
    channelDetail,
  ]);

  const watchApneStatus = catalog?.sources.find((s) => s.id === 'watchapne');

  const continueWatchingProgress = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of history) {
      if (entry.positionSeconds && entry.durationSeconds && entry.durationSeconds > 0) {
        map[entry.item.url] = Math.round((entry.positionSeconds / entry.durationSeconds) * 100);
      }
    }
    return map;
  }, [history]);

  const openChannel = (slug: string) => {
    setSelectedChannelSlug(slug);
    setActiveTab('channels');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-[#090A0F] text-zinc-100">
      {/* Sleek Non-Sticky TV Navigation Bar */}
      <header className="relative z-30 border-b border-white/[0.06] bg-gradient-to-b from-[#05060A] to-[#090A0F]">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-6 px-6 py-4 sm:px-10">
          <div className="flex items-center gap-10">
            <div className="flex select-none items-center gap-3 font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              <div className="h-9 w-9 overflow-hidden rounded-xl border border-white/15 bg-[#0B0D14] shadow-md shrink-0">
                <img
                  src={comiTvIcon}
                  alt="CoMi TV icon"
                  className="h-full w-full object-cover"
                />
              </div>
              <span>CoMi TV</span>
            </div>

            <nav
              aria-label="Primary categories"
              className="hidden items-center gap-3 md:flex"
            >
              {NAV_ITEMS.map((item) => {
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-tv-underline="true"
                    onClick={() => setActiveTab(item.id)}
                    className={`tv-focusable tv-nav-item relative rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap shrink-0 ${
                      isActive ? 'font-semibold text-white' : 'text-zinc-400'
                    }`}
                  >
                    {item.label}
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-3 -bottom-1 h-0.5 rounded-full bg-[#E50914]"
                      />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {searchOpen || searchQuery ? (
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-3 h-4 w-4 text-zinc-400"
                  aria-hidden="true"
                />
                <input
                  id="media-search-input"
                  name="search"
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search titles..."
                  aria-label="Search media catalog"
                  className="w-44 rounded-full border border-white/20 bg-white/10 py-1.5 pl-9 pr-8 text-xs text-white placeholder:text-zinc-400 focus:border-white/50 focus:outline-none sm:w-64"
                />
                <button
                  type="button"
                  aria-label="Close search"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }}
                  className="absolute right-2 rounded-full p-1 text-zinc-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-tv-icon="true"
                onClick={handleQuickSearch}
                aria-label="Search titles"
                title="Search ( / )"
                className="tv-focusable tv-nav-item flex h-9 w-9 items-center justify-center rounded-full text-zinc-300"
              >
                <Search className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              data-tv-icon="true"
              onClick={() => setRemoteVisible((v) => !v)}
              aria-label="Toggle TV Remote D-Pad"
              title="TV Remote"
              className={`tv-focusable tv-nav-item flex h-9 w-9 items-center justify-center rounded-full ${
                remoteVisible ? 'bg-white/15 text-white' : 'text-zinc-300'
              }`}
            >
              <Gamepad2 className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>

            <button
              type="button"
              data-tv-icon="true"
              onClick={() => setSettingsOpen(true)}
              aria-label="Settings and Source Diagnostics"
              title="Settings"
              className="tv-focusable tv-nav-item flex h-9 w-9 items-center justify-center rounded-full text-zinc-300"
            >
              <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Mobile category bar */}
        <div className="no-scrollbar flex items-center gap-5 overflow-x-auto border-t border-white/[0.05] px-6 py-2.5 md:hidden">
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-tv-underline="true"
                onClick={() => setActiveTab(item.id)}
                className={`tv-focusable tv-nav-item text-xs font-medium whitespace-nowrap shrink-0 ${
                  isActive ? 'text-white underline decoration-[#E50914] underline-offset-8' : 'text-zinc-400'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-10 px-6 pb-20 pt-8 sm:px-10">
        {/* Error state */}
        {error && (
          <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-red-500/30 bg-red-500/10 p-5 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3 text-sm text-red-200">
              <AlertCircle className="h-5 w-5 shrink-0 text-red-400" aria-hidden="true" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => fetchCatalog(true)}
              className="tv-focusable inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && !catalog ? (
          <div className="space-y-10">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6">
              {Array.from({ length: 12 }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-[3/4] animate-pulse rounded-xl bg-[#13151E]"
                />
              ))}
            </div>
          </div>
        ) : normalizedQuery && activeTab === 'home' ? (
          /* Unified Search Results on Home */
          <section className="space-y-5">
            <div className="flex items-baseline justify-between">
              <h1 className="font-display text-2xl font-bold text-white">
                Search Results for &ldquo;{searchQuery}&rdquo;
              </h1>
              <span className="text-sm text-zinc-400 tabular-nums">
                {searchResults.length} matches
              </span>
            </div>
            {searchResults.length === 0 ? (
              <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-[#13151E] p-10 text-center">
                <p className="text-sm text-zinc-300">
                  No shows, movies, or series matched &ldquo;{searchQuery}&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }}
                  className="tv-focusable rounded-lg border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20"
                >
                  Clear Search
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {searchResults.slice(0, visibleLimit).map((item) => (
                  <MediaCard key={item.id} item={item} onSelect={handleSelectItem} />
                ))}
              </div>
            )}
          </section>
        ) : (
          <>
            {/* HOME VIEW: Hero Spotlight + My List + Continue Watching + Trending */}
            {activeTab === 'home' && catalog && (
              <div className="space-y-10">
                {catalog.featured && (
                  <HeroSpotlight
                    item={catalog.featured}
                    inWatchlist={isInWatchlist(catalog.featured.url)}
                    onSelect={handleSelectItem}
                    onToggleWatchlist={toggleWatchlist}
                  />
                )}

                {catalog.shows.length === 0 &&
                  catalog.movies.length === 0 &&
                  catalog.webSeries.length === 0 && (
                    <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 sm:flex-row sm:items-center">
                      <div className="flex items-center gap-3 text-sm text-amber-100">
                        <AlertCircle className="h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
                        <div>
                          <p className="font-semibold">Content temporarily unavailable</p>
                          <p className="mt-0.5 text-xs text-amber-200/80">
                            Upstream sources returned 0 items (possible Cloudflare block or network timeout).
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => fetchCatalog(true)}
                          disabled={refreshing}
                          className="tv-focusable inline-flex items-center gap-2 rounded-lg bg-[#E50914] px-4 py-2 text-xs font-semibold text-white hover:bg-[#F42432] disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
                          <span>{refreshing ? 'Retrying...' : 'Retry'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSettingsOpen(true)}
                          className="tv-focusable rounded-lg border border-white/15 bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/20"
                        >
                          Settings
                        </button>
                      </div>
                    </div>
                  )}

                {watchlist.length > 0 && (
                  <MediaRow
                    title="My List"
                    subtitle="Bookmarked shows, movies, and series"
                    items={watchlist}
                    onSelect={handleSelectItem}
                    onRemoveItem={(item) => removeFromWatchlist(item.url)}
                    onClearAll={clearWatchlist}
                  />
                )}

                {history.length > 0 && (
                  <MediaRow
                    title="Continue Watching"
                    subtitle="Recently played shows, episodes, and movies"
                    items={history.map((h) => h.item)}
                    onSelect={handleSelectItem}
                    onRemoveItem={(item) => removeHistoryItem(item.url)}
                    onClearAll={clearHistory}
                    progressByUrl={continueWatchingProgress}
                  />
                )}

                <MediaRow
                  title="Trending TV"
                  subtitle="Top serials and television shows right now"
                  items={catalog.trendingTv}
                  onSelect={handleSelectItem}
                  onViewAll={() => setActiveTab('serials')}
                />

                <MediaRow
                  title="Trending Movies"
                  subtitle="Most watched Hindi, Punjabi, and regional films"
                  items={catalog.trendingMovies}
                  onSelect={handleSelectItem}
                  onViewAll={() => setActiveTab('movies')}
                />

                {catalog.trendingWebSeries.length > 0 && (
                  <MediaRow
                    title="Trending Web Series"
                    subtitle="Featured streaming series"
                    items={catalog.trendingWebSeries}
                    onSelect={handleSelectItem}
                    onViewAll={() => setActiveTab('web-series')}
                  />
                )}

                <MediaRow
                  title="Latest Episodes"
                  subtitle="Recently aired episodes ready to stream"
                  items={catalog.latestEpisodes}
                  onSelect={handleSelectItem}
                  variant="landscape"
                />

                <MediaRow
                  title="Movies"
                  subtitle="Latest and classic films"
                  items={catalog.movies.slice(0, 20)}
                  onSelect={setSelectedItem}
                  onViewAll={() => setActiveTab('movies')}
                />

                {/* Channel Shows & TV Networks Pushed to the Bottom */}
                <MediaRow
                  title="Popular Hindi Serials"
                  subtitle="Daily serials across StarPlus, Zee TV, Colors, and Sony TV"
                  items={catalog.shows.slice(0, 20)}
                  onSelect={setSelectedItem}
                  onViewAll={() => setActiveTab('serials')}
                />

                {catalog.channels.length > 0 && (
                  <section className="space-y-4 border-t border-white/[0.06] pt-8">
                    <div className="flex items-end justify-between">
                      <div>
                        <h2 className="font-display text-xl font-semibold tracking-tight text-zinc-50 sm:text-2xl">
                          Browse by TV Channel
                        </h2>
                        <p className="mt-0.5 text-sm text-zinc-400">
                          Select a network to browse current and classic serials
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-8">
                      {catalog.channels.map((ch) => (
                        <button
                          key={ch.slug}
                          type="button"
                          onClick={() => openChannel(ch.slug)}
                          className="tv-focusable group flex flex-col justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#13151E] p-4 text-left transition-all duration-150"
                        >
                          <div className="flex items-center justify-between gap-2">
                            {ch.previewPoster ? (
                              <img
                                src={resolveMediaUrl(ch.previewPoster)}
                                alt={ch.name}
                                referrerPolicy="no-referrer"
                                className="h-7 w-7 rounded-md bg-white/5 object-contain p-0.5"
                              />
                            ) : (
                              <Tv
                                className="h-5 w-5 text-zinc-400 group-hover:text-white"
                                aria-hidden="true"
                              />
                            )}
                            <span className="text-xs text-zinc-500 tabular-nums">
                              {ch.showCount > 0 ? `${ch.showCount} shows` : 'Channel'}
                            </span>
                          </div>
                          <div>
                            <h3 className="font-display text-sm font-semibold text-white">
                              {ch.name}
                            </h3>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* CHANNELS VIEW */}
            {activeTab === 'channels' && catalog && (
              <div className="space-y-8">
                <div className="space-y-4">
                  <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                    Browse by Channel
                  </h1>
                  <div className="flex flex-wrap gap-2">
                    {catalog.channels.map((ch) => {
                      const active = ch.slug === selectedChannelSlug;
                      return (
                        <button
                          key={ch.slug}
                          type="button"
                          onClick={() => setSelectedChannelSlug(ch.slug)}
                          className={`tv-focusable rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[#E50914] text-white'
                              : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:border-white/25 hover:text-white'
                          }`}
                        >
                          {ch.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {channelLoading ? (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {Array.from({ length: 12 }).map((_, i) => (
                      <div
                        key={i}
                        className="aspect-[3/4] animate-pulse rounded-xl bg-[#13151E]"
                      />
                    ))}
                  </div>
                ) : channelDetail ? (
                  <div className="space-y-10">
                    <section className="space-y-4">
                      <div className="flex items-baseline justify-between">
                        <h2 className="font-display text-xl font-semibold text-white">
                          {channelDetail.channel.name} — Current Shows
                        </h2>
                        <span className="text-xs text-zinc-400 tabular-nums">
                          {channelDetail.currentShows.length} shows
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                        {channelDetail.currentShows.map((show) => (
                          <MediaCard
                            key={show.id}
                            item={show}
                            onSelect={setSelectedItem}
                          />
                        ))}
                      </div>
                    </section>

                    {channelDetail.archiveShows.length > 0 && (
                      <section className="space-y-4">
                        <div className="flex items-baseline justify-between">
                          <h2 className="font-display text-xl font-semibold text-white">
                            Archive &amp; Completed Shows
                          </h2>
                          <span className="text-xs text-zinc-400 tabular-nums">
                            {channelDetail.archiveShows.length} shows
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                          {channelDetail.archiveShows.map((show) => (
                            <MediaCard
                              key={show.id}
                              item={show}
                              onSelect={setSelectedItem}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-white/10 bg-[#13151E] p-8 text-center text-sm text-zinc-400">
                    Select a channel above to load its show catalog.
                  </div>
                )}
              </div>
            )}

            {/* SERIALS VIEW */}
            {activeTab === 'serials' && catalog && (
              <div className="space-y-6">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                  <div>
                    <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                      All Hindi Serials
                    </h1>
                    <p className="mt-1 text-sm text-zinc-400 tabular-nums">
                      {filteredSerials.length} shows available
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(
                      [
                        { id: 'all', label: 'All Shows' },
                        { id: 'current', label: 'Currently Airing' },
                        { id: 'archive', label: 'Archive / Old' },
                      ] as const
                    ).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setSerialStatusFilter(st.id)}
                        className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          serialStatusFilter === st.id
                            ? 'bg-white text-black font-semibold'
                            : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSerialChannelFilter('all')}
                    className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      serialChannelFilter === 'all'
                        ? 'bg-[#E50914] text-white'
                        : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                    }`}
                  >
                    All Channels
                  </button>
                  {catalog.channels.map((ch) => (
                    <button
                      key={ch.slug}
                      type="button"
                      onClick={() => setSerialChannelFilter(ch.slug)}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        serialChannelFilter === ch.slug
                          ? 'bg-[#E50914] text-white'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {ch.name}
                    </button>
                  ))}
                </div>

                <AlphabetFilterBar selected={serialLetter} onSelect={setSerialLetter} />

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {filteredSerials.slice(0, visibleLimit).map((show) => (
                    <MediaCard
                      key={show.id}
                      item={show}
                      onSelect={setSelectedItem}
                    />
                  ))}
                </div>
                {filteredSerials.length > visibleLimit && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((n) => n + 60)}
                      className="tv-focusable rounded-xl border border-white/15 bg-[#13151E] px-6 py-2.5 text-xs font-semibold text-white hover:bg-white/10"
                    >
                      Show More ({filteredSerials.length - visibleLimit} remaining)
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* WEB SERIES VIEW */}
            {activeTab === 'web-series' && catalog && (
              <div className="space-y-6">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                  <div>
                    <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                      Web Series
                    </h1>
                    <p className="mt-1 text-sm text-zinc-400 tabular-nums">
                      {filteredWebSeries.length} series{' '}
                      {wsViewMode === 'featured' && !normalizedQuery
                        ? 'featured with posters'
                        : 'in directory'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setWsViewMode('featured')}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        wsViewMode === 'featured'
                          ? 'bg-white text-black font-semibold'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      Latest &amp; Featured
                    </button>
                    <button
                      type="button"
                      onClick={() => setWsViewMode('az')}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        wsViewMode === 'az'
                          ? 'bg-white text-black font-semibold'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      Full A–Z Directory ({catalog.webSeries.length})
                    </button>
                  </div>
                </div>

                {wsViewMode === 'az' && (
                  <AlphabetFilterBar selected={wsLetter} onSelect={setWsLetter} />
                )}

                {watchApneStatus && watchApneStatus.status !== 'ok' && (
                  <div className="flex flex-col justify-between gap-4 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-5 sm:flex-row sm:items-center">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-amber-200">
                        watchapne.biz blocked server-side fetch ({watchApneStatus.message})
                      </p>
                      <p className="text-xs text-zinc-300">
                        Cloudflare restricts datacenter IP addresses on watchapne.biz. Cross-linked series are shown below, or you can import the full page source via Settings.
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => fetchCatalog(true)}
                        className="tv-focusable inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-medium text-white hover:bg-white/20 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Retry Fetch</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(true)}
                        className="tv-focusable rounded-lg bg-[#E50914] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#F42432] whitespace-nowrap shrink-0"
                      >
                        Open Settings
                      </button>
                    </div>
                  </div>
                )}

                {filteredWebSeries.length === 0 ? (
                  <div className="rounded-2xl border border-white/10 bg-[#13151E] p-10 text-center">
                    <p className="text-sm text-zinc-300">
                      No web series loaded yet. Use Retry Fetch or Import HTML in Settings.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                      {filteredWebSeries.slice(0, visibleLimit).map((ws) => (
                        <MediaCard
                          key={ws.id}
                          item={ws}
                          onSelect={setSelectedItem}
                        />
                      ))}
                    </div>
                    {filteredWebSeries.length > visibleLimit && (
                      <div className="flex justify-center pt-2">
                        <button
                          type="button"
                          onClick={() => setVisibleLimit((n) => n + 60)}
                          className="tv-focusable rounded-xl border border-white/15 bg-[#13151E] px-6 py-2.5 text-xs font-semibold text-white hover:bg-white/10"
                        >
                          Show More ({filteredWebSeries.length - visibleLimit} remaining)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* MOVIES VIEW */}
            {activeTab === 'movies' && (
              <div className="space-y-6">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                  <div>
                    <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                      Movies
                    </h1>
                    <p className="mt-1 text-sm text-zinc-400 tabular-nums">
                      {filteredMovies.length} movies{' '}
                      {movieViewMode === 'featured' && !normalizedQuery
                        ? 'featured with posters'
                        : 'in directory'}
                      {hideCamMovies ? ' · CAM hidden' : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMovieViewMode('featured')}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        movieViewMode === 'featured'
                          ? 'bg-white text-black font-semibold'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      Latest &amp; Featured
                    </button>
                    <button
                      type="button"
                      onClick={() => setMovieViewMode('az')}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        movieViewMode === 'az'
                          ? 'bg-white text-black font-semibold'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      Full A–Z Directory ({moviesList.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setHideCamMovies((v) => !v)}
                      aria-pressed={hideCamMovies}
                      className={`tv-focusable rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        hideCamMovies
                          ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                          : 'border border-amber-400/40 bg-amber-500/15 text-amber-200'
                      }`}
                    >
                      {hideCamMovies ? 'HD Only (CAM Hidden)' : 'Showing CAM / Low Quality'}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {MOVIE_LANGS.map((lang) => (
                    <button
                      key={lang.id}
                      type="button"
                      onClick={() => setMovieLang(lang.id)}
                      className={`tv-focusable rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        movieLang === lang.id
                          ? 'bg-[#E50914] text-white'
                          : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:text-white'
                      }`}
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>

                {movieViewMode === 'az' && (
                  <AlphabetFilterBar selected={movieLetter} onSelect={setMovieLetter} />
                )}

                {moviesLoading ? (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {Array.from({ length: 12 }).map((_, i) => (
                      <div
                        key={i}
                        className="aspect-[3/4] animate-pulse rounded-xl bg-[#13151E]"
                      />
                    ))}
                  </div>
                ) : filteredMovies.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-[#13151E] p-10 text-center">
                    <Film className="h-8 w-8 text-zinc-500" aria-hidden="true" />
                    <p className="text-sm text-zinc-300">No movies matched your filter.</p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                      {filteredMovies.slice(0, visibleLimit).map((movie) => (
                        <MediaCard
                          key={movie.id}
                          item={movie}
                          onSelect={setSelectedItem}
                        />
                      ))}
                    </div>
                    {filteredMovies.length > visibleLimit && (
                      <div className="flex justify-center pt-2">
                        <button
                          type="button"
                          onClick={() => setVisibleLimit((n) => n + 60)}
                          className="tv-focusable rounded-xl border border-white/15 bg-[#13151E] px-6 py-2.5 text-xs font-semibold text-white hover:bg-white/10"
                        >
                          Show More ({filteredMovies.length - visibleLimit} remaining)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </main>

      <Suspense fallback={null}>
        {selectedItem && !playerSession && (
          <MediaDetailModal
            item={selectedItem}
            inWatchlist={isInWatchlist(selectedItem.url)}
            onToggleWatchlist={toggleWatchlist}
            onPlay={handleStartPlay}
            onClose={() => setSelectedItem(null)}
          />
        )}

        {playerSession && (
          <VideoPlayerModal
            targetUrl={playerSession.targetUrl}
            targetTitle={playerSession.targetTitle}
            episodes={playerSession.episodes}
            activeEpisodeIndex={playerSession.activeEpisodeIndex}
            initialTimeSeconds={getSavedPosition(playerSession.targetUrl)}
            onProgress={updateProgress}
            onSelectEpisode={(idx) => {
              const ep = playerSession.episodes?.[idx];
              if (!ep) return;
              recordPlay({
                id: ep.id,
                title: ep.title,
                url: ep.url,
                image: ep.image || selectedItem?.image || '',
                kind: 'episode',
                channel: selectedItem?.channel,
                channelSlug: selectedItem?.channelSlug,
                sourceDomain: selectedItem?.sourceDomain || 'apnetv.xyz',
              });
              setPlayerSession({
                targetUrl: ep.url,
                targetTitle: ep.title,
                episodes: playerSession.episodes,
                activeEpisodeIndex: idx,
              });
            }}
            onClose={() => setPlayerSession(null)}
          />
        )}

        {settingsOpen && catalog && (
          <SourcesModal
            sources={catalog.sources}
            totalBlockedAds={catalog.totalBlockedAds}
            clientPopupsBlocked={clientPopupsBlocked}
            onRefresh={() => fetchCatalog(true)}
            refreshing={refreshing}
            onClearLocalData={() => {
              clearHistory();
              clearWatchlist();
            }}
            onImportedWebSeries={(items) => {
              setCatalog((prev) =>
                prev
                  ? {
                      ...prev,
                      webSeries: [
                        ...items,
                        ...prev.webSeries.filter(
                          (existing) => !items.some((i) => i.url === existing.url)
                        ),
                      ],
                    }
                  : prev
              );
              setActiveTab('web-series');
            }}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </Suspense>

      {remoteVisible && (
        <RemotePad
          hasModalOpen={Boolean(playerSession || selectedItem || settingsOpen)}
          onBack={handleBack}
          onClose={() => setRemoteVisible(false)}
        />
      )}
    </div>
  );
}
