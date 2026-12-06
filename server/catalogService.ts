import * as cheerio from 'cheerio';
import type {
  CatalogResponse,
  ChannelSummary,
  MediaItem,
  SourceHealth,
} from '../src/types.ts';
import { apiCache } from './cache.ts';
import { CATALOG_REFRESH_INTERVAL_MS } from './config.ts';
import {
  collectHtmlDiagnostics,
  loadCatalogSnapshot,
  loadImportedWebSeries,
  recordDiagnostic,
  saveCatalogSnapshot,
} from './diagnostics.ts';
import { fetchHtmlSafely } from './fetcher.ts';
import {
  parseApneTvHome,
  parseLatestEpisodesPage,
  parseSerialListInBlock,
} from './parsers/apnetv.ts';
import { makeStableId, stripAdsAndTrackers } from './parsers/common.ts';
import { parseMovieApnePage } from './parsers/movieapne.ts';
import { parseWatchApneWebSeries } from './parsers/watchapne.ts';
import { sanitizeHref } from './security.ts';
import { applyCachedPosters } from './posterHydrator.ts';

let refreshInFlight: Promise<CatalogResponse> | null = null;
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

async function scrapeCatalog(): Promise<CatalogResponse> {
  const nowIso = new Date().toISOString();
  const [apneRes, latestEpRes, movieRes, watchRes] = await Promise.all([
    fetchHtmlSafely('https://apnetv.xyz/'),
    fetchHtmlSafely('https://apnetv.xyz/hindi-serial/latest-episodes', 'https://apnetv.xyz/'),
    fetchHtmlSafely('https://movieapne.cc/Movies', 'https://apnetv.xyz/'),
    fetchHtmlSafely('https://watchapne.biz/web-series', 'https://apnetv.xyz/'),
  ]);

  let trending: MediaItem[] = [];
  let trendingMovies: MediaItem[] = [];
  let channels: ChannelSummary[] = [];
  let shows: MediaItem[] = [];
  let latestEpisodes: MediaItem[] = [];
  const webSeries: MediaItem[] = [...loadImportedWebSeries()];
  let movies: MediaItem[] = [];

  const sources: SourceHealth[] = [];

  if (apneRes.ok) {
    const parsed = parseApneTvHome(apneRes.html);
    trending = parsed.trending;
    channels = parsed.channels;
    shows = parsed.shows;
    latestEpisodes = parsed.latestEpisodes;
    let apneBlockedAds = parsed.blockedAdsCount;

    if (latestEpRes.ok) {
      const parsedLatest = parseLatestEpisodesPage(latestEpRes.html);
      apneBlockedAds += parsedLatest.blockedAdsCount;
      const seenEpUrls = new Set(latestEpisodes.map((e) => e.url));
      for (const ep of parsedLatest.episodes) {
        if (!seenEpUrls.has(ep.url)) {
          seenEpUrls.add(ep.url);
          latestEpisodes.push(ep);
        }
      }
      latestEpisodes = latestEpisodes.slice(0, 60);
    }

    // Inherit show poster for any latest episode missing its own thumbnail
    if (shows.length > 0 && latestEpisodes.length > 0) {
      const showsWithImg = shows
        .filter((s) => Boolean(s.image))
        .sort((a, b) => b.title.length - a.title.length);
      for (const ep of latestEpisodes) {
        if (ep.image) continue;
        const epLower = ep.title.toLowerCase();
        const matchedShow = showsWithImg.find((s) => epLower.includes(s.title.toLowerCase()));
        if (matchedShow) {
          ep.image = matchedShow.image;
        }
      }
    }

    if (channels.length > 0) {
      const seenShowUrls = new Set(shows.map((s) => s.url));
      const channelResults = await Promise.allSettled(
        channels.map(async (ch) => {
          const chRes = await fetchHtmlSafely(ch.url, 'https://apnetv.xyz/');
          if (!chRes.ok) return null;
          const $ch = cheerio.load(chRes.html);
          const chBlocked = stripAdsAndTrackers($ch);
          const currentBlock = $ch('.content-block.current').first();
          const current = parseSerialListInBlock($ch, currentBlock, ch.name, ch.slug);
          const archiveBlock = $ch('.content-block.old, .content-block').not('.current').first();
          const archive = parseSerialListInBlock($ch, archiveBlock, ch.name, ch.slug);
          const seenArchive = new Set(archive.map((s) => s.url));
          $ch('.old-link-list li a[href]').each((_, el) => {
            const anchor = $ch(el);
            const href = sanitizeHref(anchor.attr('href'), 'https://apnetv.xyz');
            const title = anchor.text().replace(/\s+/g, ' ').trim();
            if (!href || !title || seenArchive.has(href)) return;
            seenArchive.add(href);
            archive.push({
              id: makeStableId('archive', href, title),
              title,
              url: href,
              image: '',
              kind: 'serial',
              channel: ch.name,
              channelSlug: ch.slug,
              category: 'Archive Show',
              sourceDomain: 'apnetv.xyz',
            });
          });
          const fallback =
            current.length === 0 && archive.length === 0
              ? parseSerialListInBlock($ch, $ch('body'), ch.name, ch.slug)
              : [];
          return {
            slug: ch.slug,
            blocked: chBlocked,
            items: [...current, ...archive, ...fallback],
          };
        })
      );

      for (const r of channelResults) {
        if (r.status !== 'fulfilled' || !r.value) continue;
        apneBlockedAds += r.value.blocked;
        const chSummary = channels.find((c) => c.slug === r.value!.slug);
        for (const item of r.value.items) {
          if (!seenShowUrls.has(item.url)) {
            seenShowUrls.add(item.url);
            shows.push(item);
            if (chSummary) {
              chSummary.showCount += 1;
              if (!chSummary.previewPoster && item.image) {
                chSummary.previewPoster = item.image;
              }
            }
          }
        }
      }
    }

    for (const ws of parsed.webSeriesFromHome) {
      if (!webSeries.some((item) => item.url === ws.url)) {
        webSeries.push(ws);
      }
    }
    if (shows.length === 0 || channels.length === 0) {
      const diag = collectHtmlDiagnostics(apneRes.html);
      recordDiagnostic({
        level: 'error',
        stage: 'catalog_apnetv_parse',
        targetUrl: 'https://apnetv.xyz/',
        httpStatus: apneRes.statusCode,
        htmlLength: apneRes.html.length,
        reason: `Parsed ${shows.length} shows and ${channels.length} channels from HTTP 200 HTML — layout or selectors may have changed.`,
        ...diag,
      });
    }
    sources.push({
      id: 'apnetv',
      name: 'ApneTV',
      domain: 'apnetv.xyz',
      status: shows.length > 0 ? 'ok' : 'error',
      httpStatus: apneRes.statusCode,
      message: `Loaded ${shows.length} serials across ${channels.length} channels`,
      blockedAdsCount: apneBlockedAds,
      itemCount: shows.length,
      fetchedAt: nowIso,
    });
  } else {
    recordDiagnostic({
      level: 'error',
      stage: 'catalog_apnetv_fetch',
      targetUrl: 'https://apnetv.xyz/',
      httpStatus: apneRes.statusCode,
      htmlLength: apneRes.html.length,
      reason: apneRes.error || 'Failed to fetch ApneTV',
      ...collectHtmlDiagnostics(apneRes.html),
    });
    sources.push({
      id: 'apnetv',
      name: 'ApneTV',
      domain: 'apnetv.xyz',
      status: apneRes.statusCode === 403 ? 'blocked' : 'error',
      httpStatus: apneRes.statusCode,
      message: apneRes.error || 'Failed to fetch ApneTV',
      blockedAdsCount: 0,
      itemCount: 0,
      fetchedAt: nowIso,
    });
  }

  if (movieRes.ok) {
    const parsedMovies = parseMovieApnePage(movieRes.html);
    movies = parsedMovies.movies;
    trendingMovies = parsedMovies.trendingMovies;
    if (trending.length === 0) {
      trending = parsedMovies.trendingMovies;
    }
    if (movies.length === 0) {
      recordDiagnostic({
        level: 'error',
        stage: 'catalog_movieapne_parse',
        targetUrl: 'https://movieapne.cc/Movies',
        httpStatus: movieRes.statusCode,
        htmlLength: movieRes.html.length,
        reason: 'MovieApne returned HTTP 200 but 0 movies matched #movies_container / .grid-thumb .item.',
        ...collectHtmlDiagnostics(movieRes.html),
      });
    }
    sources.push({
      id: 'movieapne',
      name: 'MovieApne',
      domain: 'movieapne.cc',
      status: movies.length > 0 ? 'ok' : 'error',
      httpStatus: movieRes.statusCode,
      message: `Loaded ${movies.length} movies`,
      blockedAdsCount: parsedMovies.blockedAdsCount,
      itemCount: movies.length,
      fetchedAt: nowIso,
    });
  } else {
    recordDiagnostic({
      level: 'error',
      stage: 'catalog_movieapne_fetch',
      targetUrl: 'https://movieapne.cc/Movies',
      httpStatus: movieRes.statusCode,
      htmlLength: movieRes.html.length,
      reason: movieRes.error || 'Failed to fetch MovieApne',
      ...collectHtmlDiagnostics(movieRes.html),
    });
    sources.push({
      id: 'movieapne',
      name: 'MovieApne',
      domain: 'movieapne.cc',
      status: movieRes.statusCode === 403 ? 'blocked' : 'error',
      httpStatus: movieRes.statusCode,
      message: movieRes.error || 'Failed to fetch MovieApne',
      blockedAdsCount: 0,
      itemCount: 0,
      fetchedAt: nowIso,
    });
  }

  if (watchRes.ok) {
    const parsedWs = parseWatchApneWebSeries(watchRes.html);
    for (const ws of parsedWs.webSeries) {
      if (!webSeries.some((item) => item.url === ws.url)) {
        webSeries.push(ws);
      }
    }
    sources.push({
      id: 'watchapne',
      name: 'WatchApne Web Series',
      domain: 'watchapne.biz',
      status: 'ok',
      httpStatus: watchRes.statusCode,
      message: `Loaded ${parsedWs.webSeries.length} web series`,
      blockedAdsCount: parsedWs.blockedAdsCount,
      itemCount: parsedWs.webSeries.length,
      fetchedAt: nowIso,
    });
  } else {
    // Preserve previously cached web series from disk snapshot if Cloudflare blocks this poll
    const prevSnapshot = loadCatalogSnapshot();
    if (prevSnapshot?.webSeries?.length) {
      for (const ws of prevSnapshot.webSeries) {
        if (!webSeries.some((item) => item.url === ws.url)) {
          webSeries.push(ws);
        }
      }
    }
    sources.push({
      id: 'watchapne',
      name: 'WatchApne Web Series',
      domain: 'watchapne.biz',
      status: watchRes.statusCode === 403 ? 'blocked' : 'error',
      httpStatus: watchRes.statusCode,
      message:
        watchRes.error ||
        'Cloudflare blocked datacenter IP; showing cross-linked titles & browser import',
      blockedAdsCount: 0,
      itemCount: webSeries.length,
      fetchedAt: nowIso,
    });
  }

  const totalBlockedAds = sources.reduce((sum, s) => sum + s.blockedAdsCount, 0);
  const featured =
    shows.find((s) => s.image) ||
    movies.find((m) => m.image) ||
    trending.find((t) => t.image) ||
    null;

  const trendingTvItems = trending.filter((item) => item.kind !== 'web-series');
  const trendingTv = trendingTvItems.length > 0 ? trendingTvItems : shows.slice(0, 14);
  const resolvedTrendingMovies =
    trendingMovies.length > 0 ? trendingMovies : movies.slice(0, 14);

  const trendingWebSeries: MediaItem[] = [];
  const seenTrendWs = new Set<string>();
  for (const item of [
    ...trending.filter((i) => i.kind === 'web-series'),
    ...webSeries,
  ]) {
    if (!seenTrendWs.has(item.url)) {
      seenTrendWs.add(item.url);
      trendingWebSeries.push(item);
    }
  }

  return {
    featured,
    trending,
    trendingTv,
    trendingMovies: resolvedTrendingMovies,
    trendingWebSeries,
    channels,
    shows: applyCachedPosters(shows),
    latestEpisodes: applyCachedPosters(latestEpisodes),
    movies: applyCachedPosters(movies),
    webSeries: applyCachedPosters(webSeries),
    sources,
    totalBlockedAds,
  };
}

/**
 * Deduplicates concurrent catalog scrapes, updates the in-memory cache,
 * and persists the latest good snapshot to disk.
 */
export function triggerCatalogRefresh(): Promise<CatalogResponse> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = scrapeCatalog()
    .then((payload) => {
      const hasContent =
        payload.shows.length > 0 ||
        payload.movies.length > 0 ||
        payload.webSeries.length > 0;

      if (hasContent) {
        apiCache.set('catalog', payload);
        saveCatalogSnapshot(payload);
        return payload;
      }

      // Never overwrite last good catalog with an empty (0-item) scrape
      const fallback = apiCache.get<CatalogResponse>('catalog') || loadCatalogSnapshot();
      if (fallback && (fallback.shows.length > 0 || fallback.movies.length > 0)) {
        const mergedFallback: CatalogResponse = {
          ...fallback,
          sources: payload.sources,
        };
        apiCache.set('catalog', mergedFallback);
        return mergedFallback;
      }

      return payload;
    })
    .finally(() => {
      refreshInFlight = null;
    });

  return refreshInFlight;
}

/**
 * Returns fresh cached catalog, or serves the disk snapshot immediately while
 * refreshing in the background (stale-while-revalidate).
 */
export async function getCatalogStaleWhileRevalidate(
  forceRefresh = false
): Promise<CatalogResponse> {
  if (forceRefresh) {
    return triggerCatalogRefresh();
  }

  const cached = apiCache.get<CatalogResponse>('catalog');
  if (cached) {
    return cached;
  }

  const snapshot = loadCatalogSnapshot();
  if (snapshot) {
    apiCache.set('catalog', snapshot);
    void triggerCatalogRefresh().catch(() => {});
    return snapshot;
  }

  return triggerCatalogRefresh();
}

/**
 * Starts a periodic background refresh so upstream updates are scraped automatically.
 */
export function startCatalogAutoRefresh(): void {
  if (autoRefreshTimer) return;

  // Warm cache in background right after server boot
  void triggerCatalogRefresh().catch(() => {});

  autoRefreshTimer = setInterval(() => {
    void triggerCatalogRefresh().catch(() => {});
  }, CATALOG_REFRESH_INTERVAL_MS);
  autoRefreshTimer.unref();
}
