import * as cheerio from 'cheerio';
import type { MediaItem } from '../../src/types.ts';
import { sanitizeHref } from '../security.ts';
import {
  extractBgImage,
  makeStableId,
  stripAdsAndTrackers,
  toProxiedImage,
} from './common.ts';

export function parseMovieApnePage(
  html: string,
  options?: { includeIndex?: boolean }
): {
  movies: MediaItem[];
  trendingMovies: MediaItem[];
  blockedAdsCount: number;
} {
  const includeIndex = options?.includeIndex ?? true;
  const $ = cheerio.load(html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const baseOrigin = 'https://movieapne.cc';

  const trendingMovies: MediaItem[] = [];
  const movies: MediaItem[] = [];
  const seen = new Set<string>();

  $('.trendings .trend a.anch').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seen.has(`t:${href}`)) return;
    seen.add(`t:${href}`);
    const title = anchor.attr('title')?.trim() || anchor.find('span').text().trim();
    if (!title) return;
    const rawImg = extractBgImage(anchor.find('figure').attr('style'), baseOrigin);
    trendingMovies.push({
      id: makeStableId('mov-tr', href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind: 'movie',
      category: 'Trending Movie',
      sourceDomain: 'movieapne.cc',
    });
  });

  $('#movies_container .grid-thumb .item, .latest_videos_list .grid-thumb .item').each(
    (_, el) => {
      const card = $(el);
      const anchor = card.find('a[href]').first();
      const href = sanitizeHref(anchor.attr('href'), baseOrigin);
      if (!href || seen.has(href)) return;
      seen.add(href);

      const watchlistEl = card.find('.watchlist-item');
      const title =
        watchlistEl.attr('data-name')?.trim() ||
        card.find('.titlename').text().trim() ||
        anchor.attr('title')?.trim() ||
        '';
      if (!title) return;

      const rawImg =
        sanitizeHref(watchlistEl.attr('data-image'), baseOrigin) ||
        extractBgImage(card.find('figure').attr('style'), baseOrigin);

      const isLowQuality = /\(low quality\)/i.test(title);
      movies.push({
        id: makeStableId('movie', href, title),
        title: title.replace(/\s*\(Low Quality\)\s*/i, '').trim(),
        url: href,
        image: toProxiedImage(rawImg),
        kind: 'movie',
        category: isLowQuality ? 'CAM / Early Release' : 'HD Movie',
        sourceDomain: 'movieapne.cc',
      });
    }
  );

  // Also parse the full A-Z Movies Index (.serial_listing) when requested
  if (includeIndex) {
    $('.serial_listing a[href*="/movie/"], .serial_listing a[href*="/Movie/"]').each((_, el) => {
      const anchor = $(el);
      const href = sanitizeHref(anchor.attr('href'), baseOrigin);
      if (!href || seen.has(href)) return;
      seen.add(href);

      const rawTitle = anchor.attr('title')?.trim() || anchor.text().replace(/\s+/g, ' ').trim();
      if (!rawTitle) return;

      const isLowQuality = /\(low quality\)/i.test(rawTitle);
      movies.push({
        id: makeStableId('movie', href, rawTitle),
        title: rawTitle.replace(/\s*\(Low Quality\)\s*/i, '').trim(),
        url: href,
        image: '',
        kind: 'movie',
        category: isLowQuality ? 'CAM / Early Release' : 'Movie Index',
        sourceDomain: 'movieapne.cc',
      });
    });
  }

  return { movies, trendingMovies, blockedAdsCount };
}
