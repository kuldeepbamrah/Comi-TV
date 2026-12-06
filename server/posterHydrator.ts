import * as cheerio from 'cheerio';
import type { MediaItem } from '../src/types.ts';
import { ALLOWED_SCRAPE_HOSTS } from './config.ts';
import { loadPosterCache, savePosterCache } from './diagnostics.ts';
import { fetchHtmlSafely } from './fetcher.ts';
import { extractBgImage, toProxiedImage } from './parsers/common.ts';
import { isSafeAllowedUrl, sanitizeHref } from './security.ts';

const MAX_POSTER_CACHE_ENTRIES = 10_000;
const posterMap = new Map<string, string>(Object.entries(loadPosterCache()));
let savePending = false;

function scheduleSave(): void {
  if (savePending) return;
  savePending = true;
  setTimeout(() => {
    savePending = false;
    savePosterCache(Object.fromEntries(posterMap));
  }, 1500).unref();
}

export function recordPoster(pageUrl: string, proxiedImage: string): void {
  if (!pageUrl || !proxiedImage) return;
  if (posterMap.size >= MAX_POSTER_CACHE_ENTRIES && !posterMap.has(pageUrl)) {
    const oldest = posterMap.keys().next().value;
    if (oldest !== undefined) posterMap.delete(oldest);
  }
  posterMap.set(pageUrl, proxiedImage);
  scheduleSave();
}

export function applyCachedPosters(items: MediaItem[]): MediaItem[] {
  let changed = false;
  const updated = items.map((item) => {
    if (item.image) return item;
    const cached = posterMap.get(item.url);
    if (cached) {
      changed = true;
      return { ...item, image: cached };
    }
    return item;
  });
  return changed ? updated : items;
}

async function fetchSinglePoster(targetUrl: string): Promise<string> {
  const safeUrl = isSafeAllowedUrl(targetUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) return '';

  const res = await fetchHtmlSafely(safeUrl.toString(), `${safeUrl.origin}/`);
  if (!res.ok || !res.html) return '';

  const $ = cheerio.load(res.html);
  const baseOrigin = safeUrl.origin;
  const rawImg =
    sanitizeHref($('.serial-main-data .cont-img img').first().attr('src'), baseOrigin) ||
    sanitizeHref($('.serial-main-data .watchlist-item').first().attr('data-image'), baseOrigin) ||
    sanitizeHref($('meta[property="og:image"]').attr('content'), baseOrigin) ||
    sanitizeHref($('.episodethumb img, .poster img, .movie-detail img').first().attr('src'), baseOrigin) ||
    extractBgImage($('.serial-main-data figure').first().attr('style'), baseOrigin);

  return toProxiedImage(rawImg);
}

/**
 * Batch-resolves missing poster URLs for up to 24 allowlisted media URLs,
 * using persistent disk cache + bounded concurrency (6).
 */
export async function hydratePosters(urls: string[]): Promise<Record<string, string>> {
  const uniqueUrls = Array.from(new Set(urls.filter((u) => typeof u === 'string' && u.length > 0))).slice(0, 24);
  const result: Record<string, string> = {};
  const toFetch: URL[] = [];

  for (const raw of uniqueUrls) {
    const safe = isSafeAllowedUrl(raw, ALLOWED_SCRAPE_HOSTS);
    if (!safe) continue;
    const canonical = safe.toString();
    const cached = posterMap.get(canonical);
    if (cached !== undefined) {
      if (cached) result[canonical] = cached;
    } else {
      toFetch.push(safe);
    }
  }

  const CONCURRENCY = 6;
  for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
    const chunk = toFetch.slice(i, i + CONCURRENCY);
    await Promise.allSettled(
      chunk.map(async (safeUrl) => {
        const canonical = safeUrl.toString();
        const proxied = await fetchSinglePoster(canonical);
        if (proxied) {
          recordPoster(canonical, proxied);
          result[canonical] = proxied;
        }
      })
    );
  }

  return result;
}
