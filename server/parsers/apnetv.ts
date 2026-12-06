import * as cheerio from 'cheerio';
import type { ChannelSummary, MediaItem, MediaKind } from '../../src/types.ts';
import { sanitizeHref } from '../security.ts';
import {
  extractBgImage,
  inferChannelFromHeading,
  makeStableId,
  stripAdsAndTrackers,
  toProxiedImage,
} from './common.ts';

export function parseApneTvHome(html: string): {
  trending: MediaItem[];
  channels: ChannelSummary[];
  shows: MediaItem[];
  latestEpisodes: MediaItem[];
  webSeriesFromHome: MediaItem[];
  blockedAdsCount: number;
} {
  const $ = cheerio.load(html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const baseOrigin = 'https://apnetv.xyz';

  const trending: MediaItem[] = [];
  const webSeriesFromHome: MediaItem[] = [];
  const seenTrending = new Set<string>();

  $('.trendings .trend a.anch, .marquee-content a.mq-item').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seenTrending.has(href)) return;
    seenTrending.add(href);

    const title =
      anchor.attr('title')?.trim() || anchor.find('span').first().text().trim();
    if (!title) return;

    const rawImg = extractBgImage(
      anchor.find('figure').attr('style'),
      baseOrigin
    );
    const isWebSeries = href.includes('watchapne.biz') || href.includes('web-series');
    const kind: MediaKind = isWebSeries ? 'web-series' : 'serial';

    const item: MediaItem = {
      id: makeStableId(kind, href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind,
      category: isWebSeries ? 'Web Series' : 'Trending',
      sourceDomain: isWebSeries ? 'watchapne.biz' : 'apnetv.xyz',
    };

    trending.push(item);
    if (isWebSeries) {
      webSeriesFromHome.push(item);
    }
  });

  const channelMap = new Map<string, ChannelSummary>();
  $('nav a[href*="/Channels/"]').each((_, el) => {
    const href = sanitizeHref($(el).attr('href'), baseOrigin);
    if (!href) return;
    const slug = href.split('/Channels/')[1]?.split(/[?#]/)[0] || '';
    if (!slug) return;
    const label = $(el).text().trim() || slug.replace(/-/g, ' ');
    const normalized = inferChannelFromHeading(label) || {
      name: label.replace(/-/g, ' '),
      slug,
    };
    if (!channelMap.has(normalized.slug)) {
      channelMap.set(normalized.slug, {
        slug: normalized.slug,
        name: normalized.name,
        url: href,
        showCount: 0,
        previewPoster: '',
      });
    }
  });

  const shows: MediaItem[] = [];
  const seenShows = new Set<string>();

  $('ul.carousel__content').each((_, listEl) => {
    const list = $(listEl);
    const section = list.parent();
    const channelLink = section.find('a[href*="/Channels/"]').first();
    const headingText =
      channelLink.find('h2').text() ||
      section.find('h2, h4').first().text() ||
      list.prevAll('div, h2, h4').find('h2, h4').first().text() ||
      '';
    const inferredChannel = inferChannelFromHeading(headingText);
    const channelLogoRaw = sanitizeHref(
      channelLink.find('img').attr('src'),
      baseOrigin
    );

    if (inferredChannel && channelLogoRaw) {
      const ch = channelMap.get(inferredChannel.slug);
      if (ch && !ch.previewPoster) {
        ch.previewPoster = toProxiedImage(channelLogoRaw);
      }
    }

    list.find('li.carousel__item, li.serial-item').each((__, el) => {
      const li = $(el);
      const anchor = li.find('a[href]').first();
      const href = sanitizeHref(anchor.attr('href'), baseOrigin);
      if (!href || seenShows.has(href)) return;
      if (href.includes('/Hindi-Serial/show/')) return;

      const watchlistEl = li.find('.watchlist-item');
      const title =
        watchlistEl.attr('data-name')?.trim() ||
        li.find('h3').first().text().trim() ||
        anchor.attr('title')?.trim() ||
        '';
      if (!title) return;

      const rawImg =
        sanitizeHref(watchlistEl.attr('data-image'), baseOrigin) ||
        extractBgImage(li.find('figure').attr('style'), baseOrigin);

      const episodeCount = li.find('.total_episodes').text().replace(/\s+/g, ' ').trim();
      const updatedText = li
        .find('.carousel__description p, .serial-item-description p, .serial-item-description span')
        .last()
        .text()
        .replace(/\s+/g, ' ')
        .trim();

      seenShows.add(href);
      const item: MediaItem = {
        id: makeStableId('serial', href, title),
        title,
        url: href,
        image: toProxiedImage(rawImg),
        kind: 'serial',
        channel: inferredChannel?.name || 'Hindi Serial',
        channelSlug: inferredChannel?.slug,
        episodeCount: episodeCount || undefined,
        updatedAt: updatedText || undefined,
        category: inferredChannel?.name || 'Serial',
        sourceDomain: 'apnetv.xyz',
      };
      shows.push(item);

      if (inferredChannel) {
        const existing = channelMap.get(inferredChannel.slug);
        if (existing) {
          existing.showCount += 1;
          if (!existing.previewPoster && item.image) {
            existing.previewPoster = item.image;
          }
        }
      }
    });
  });

  const latestEpisodes: MediaItem[] = [];
  const seenEpisodes = new Set<string>();

  // Extract "Latest Shows" cards (.shows-list .shows-box) first — they include thumbnails
  $('.shows-list .shows-box a[href*="/Hindi-Serial/show/"]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seenEpisodes.has(href)) return;
    seenEpisodes.add(href);

    const rawImg =
      sanitizeHref(anchor.find('img').attr('data-src') || anchor.find('img').attr('src'), baseOrigin) ||
      extractBgImage(anchor.find('figure').attr('style'), baseOrigin);
    const title =
      anchor.find('.episode-name, h3, strong').first().text().replace(/\s+/g, ' ').trim() ||
      anchor.attr('title')?.trim() ||
      anchor.text().replace(/\s+/g, ' ').trim();
    if (!title) return;

    latestEpisodes.push({
      id: makeStableId('ep', href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind: 'episode',
      category: 'Latest Episode',
      sourceDomain: 'apnetv.xyz',
    });
  });

  $('a[href*="/Hindi-Serial/show/"]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seenEpisodes.has(href)) return;

    const parentNotify = anchor.closest('.notify-item');
    if (parentNotify.length > 0 && latestEpisodes.length >= 12) return;

    seenEpisodes.add(href);
    const container = anchor.closest('li, div');
    const rawImg =
      extractBgImage(anchor.find('figure').attr('style'), baseOrigin) ||
      extractBgImage(container.find('figure').attr('style'), baseOrigin) ||
      sanitizeHref(anchor.find('img').attr('data-src') || anchor.find('img').attr('src'), baseOrigin) ||
      sanitizeHref(container.find('img').attr('data-src') || container.find('img').attr('src'), baseOrigin);

    const text = anchor.text().replace(/\s+/g, ' ').trim();
    const strongTitle = anchor.find('strong, h3, .title').first().text().trim();
    const title = strongTitle || text.replace(/^NEW\s+/i, '').slice(0, 72);
    if (!title) return;

    latestEpisodes.push({
      id: makeStableId('ep', href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind: 'episode',
      category: 'Latest Episode',
      sourceDomain: 'apnetv.xyz',
    });
  });

  return {
    trending,
    channels: Array.from(channelMap.values()),
    shows,
    latestEpisodes: latestEpisodes.slice(0, 60),
    webSeriesFromHome,
    blockedAdsCount,
  };
}

export function parseLatestEpisodesPage(html: string): {
  episodes: MediaItem[];
  blockedAdsCount: number;
} {
  const $ = cheerio.load(html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const baseOrigin = 'https://apnetv.xyz';
  const episodes: MediaItem[] = [];
  const seen = new Set<string>();

  $('a[href*="/Hindi-Serial/show/"]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seen.has(href)) return;
    seen.add(href);

    const container = anchor.closest('li, div');
    const rawImg =
      extractBgImage(anchor.find('figure').attr('style'), baseOrigin) ||
      extractBgImage(container.find('figure').attr('style'), baseOrigin) ||
      sanitizeHref(anchor.find('img').attr('data-src') || anchor.find('img').attr('src'), baseOrigin) ||
      sanitizeHref(container.find('img').attr('data-src') || container.find('img').attr('src'), baseOrigin);

    const text = anchor.text().replace(/\s+/g, ' ').trim();
    const strongTitle = anchor.find('strong, h3, .title').first().text().trim();
    const title = strongTitle || text.replace(/^NEW\s+/i, '').slice(0, 72);
    if (!title) return;

    const updatedAt = anchor.find('.ndate').text().replace(/\s+/g, ' ').trim() || undefined;

    episodes.push({
      id: makeStableId('ep', href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind: 'episode',
      updatedAt,
      category: 'Latest Episode',
      sourceDomain: 'apnetv.xyz',
    });
  });

  return { episodes: episodes.slice(0, 60), blockedAdsCount };
}

export function parseSerialListInBlock(
  $: cheerio.CheerioAPI,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  container: cheerio.Cheerio<any>,
  channelName: string,
  channelSlug: string
): MediaItem[] {
  const baseOrigin = 'https://apnetv.xyz';
  const items: MediaItem[] = [];
  const seen = new Set<string>();

  container.find('li.serial-item').each((_, el) => {
    const li = $(el);
    const anchor = li.find('a[href]').first();
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seen.has(href)) return;
    seen.add(href);

    const watchlistEl = li.find('.watchlist-item');
    const title =
      watchlistEl.attr('data-name')?.trim() ||
      li.find('h3').first().text().trim() ||
      anchor.attr('title')?.trim() ||
      '';
    if (!title) return;

    const rawImg =
      sanitizeHref(watchlistEl.attr('data-image'), baseOrigin) ||
      extractBgImage(li.find('figure').attr('style'), baseOrigin);

    const episodeCount = li.find('.total_episodes').text().replace(/\s+/g, ' ').trim();
    const updatedAt = li
      .find('.serial-item-description p, .serial-item-description span')
      .last()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    items.push({
      id: makeStableId('serial', href, title),
      title,
      url: href,
      image: toProxiedImage(rawImg),
      kind: 'serial',
      channel: channelName,
      channelSlug,
      episodeCount: episodeCount || undefined,
      updatedAt: updatedAt || undefined,
      category: channelName,
      sourceDomain: 'apnetv.xyz',
    });
  });

  return items;
}
