import * as cheerio from 'cheerio';
import type { MediaItem } from '../../src/types.ts';
import { sanitizeHref } from '../security.ts';
import {
  extractBgImage,
  makeStableId,
  stripAdsAndTrackers,
  toProxiedImage,
} from './common.ts';

export function parseWatchApneWebSeries(html: string): {
  webSeries: MediaItem[];
  blockedAdsCount: number;
} {
  const $ = cheerio.load(html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const baseOrigin = 'https://watchapne.biz';

  const webSeries: MediaItem[] = [];
  const seen = new Set<string>();

  const cardSelectors = [
    'li.serial-item',
    '.grid-thumb .item',
    '.trendings .trend',
    '.webseries-item',
    'article',
  ];

  for (const selector of cardSelectors) {
    $(selector).each((_, el) => {
      const card = $(el);
      const anchor = card.find('a[href]').first();
      const href = sanitizeHref(anchor.attr('href'), baseOrigin);
      if (!href || seen.has(href)) return;
      if (!href.includes('web-series') && !href.includes('/show/') && !href.includes('/series/')) {
        return;
      }
      seen.add(href);

      const watchlistEl = card.find('.watchlist-item');
      const title =
        watchlistEl.attr('data-name')?.trim() ||
        card.find('h3, h4, .titlename, span').first().text().trim() ||
        anchor.attr('title')?.trim() ||
        '';
      if (!title) return;

      const rawImg =
        sanitizeHref(watchlistEl.attr('data-image'), baseOrigin) ||
        extractBgImage(card.find('figure').attr('style'), baseOrigin) ||
        sanitizeHref(card.find('img').attr('src'), baseOrigin);

      const episodeCount = card.find('.total_episodes').text().replace(/\s+/g, ' ').trim();

      webSeries.push({
        id: makeStableId('ws', href, title),
        title,
        url: href,
        image: toProxiedImage(rawImg),
        kind: 'web-series',
        episodeCount: episodeCount || undefined,
        category: 'Web Series',
        sourceDomain: 'watchapne.biz',
      });
    });
  }

  // Also parse the full A-Z Web Series Index (.serial_listing)
  $('.serial_listing a[href*="web-series"], .serial_listing a[href*="/series/"]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seen.has(href)) return;
    seen.add(href);

    const title = anchor.attr('title')?.trim() || anchor.text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    webSeries.push({
      id: makeStableId('ws', href, title),
      title,
      url: href,
      image: '',
      kind: 'web-series',
      category: 'Web Series Index',
      sourceDomain: 'watchapne.biz',
    });
  });

  return { webSeries, blockedAdsCount };
}
