import { Router, type Request, type Response } from 'express';
import * as cheerio from 'cheerio';
import type {
  ChannelDetailResponse,
  EpisodeEntry,
  MediaDetailResponse,
  MediaItem,
  MediaKind,
  PlayMirror,
  PlayResolveResponse,
} from '../../src/types.ts';
import { apiCache } from '../cache.ts';
import { getCatalogStaleWhileRevalidate } from '../catalogService.ts';
import { ALLOWED_SCRAPE_HOSTS, CHROME_UA } from '../config.ts';
import { collectHtmlDiagnostics, recordDiagnostic } from '../diagnostics.ts';
import { fetchHtmlSafely, fetchImageBuffer } from '../fetcher.ts';
import { parseSerialListInBlock } from '../parsers/apnetv.ts';
import {
  extractBgImage,
  makeStableId,
  stripAdsAndTrackers,
  toProxiedImage,
} from '../parsers/common.ts';
import { parseMovieApnePage } from '../parsers/movieapne.ts';
import { resolveMirrorChain, type ResolvedStream } from '../playResolver.ts';
import { applyCachedPosters, hydratePosters, recordPoster } from '../posterHydrator.ts';
import { isSafeAllowedUrl, sanitizeHref, validatePublicHttpsUrl } from '../security.ts';

export const mediaRouter = Router();

mediaRouter.get('/image', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const result = await fetchImageBuffer(rawUrl);
  if (!result) {
    res.status(400).send('Invalid or unavailable image URL');
    return;
  }

  res.setHeader('Content-Type', result.contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(result.buffer);
});

mediaRouter.get('/catalog', async (req: Request, res: Response) => {
  const forceRefresh = req.query.refresh === '1';
  const payload = await getCatalogStaleWhileRevalidate(forceRefresh);
  res.json(payload);
});

mediaRouter.get('/channel', async (req: Request, res: Response) => {
  const slug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
  if (!slug || !/^[a-zA-Z0-9_-]{2,40}$/.test(slug)) {
    res.status(400).json({ error: 'Invalid channel slug' });
    return;
  }

  const cacheKey = `channel:${slug}`;
  const cached = apiCache.get<ChannelDetailResponse>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const channelUrl = `https://apnetv.xyz/Channels/${slug}`;
  const result = await fetchHtmlSafely(channelUrl, 'https://apnetv.xyz/');
  if (!result.ok) {
    recordDiagnostic({
      level: 'error',
      stage: 'channel_fetch',
      targetUrl: channelUrl,
      httpStatus: result.statusCode,
      htmlLength: result.html.length,
      reason: result.error || 'Failed to load channel page',
      ...collectHtmlDiagnostics(result.html),
    });
    res.status(result.statusCode || 502).json({ error: result.error || 'Failed to load channel' });
    return;
  }

  const $ = cheerio.load(result.html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const channelName = slug.replace(/-/g, ' ').replace(/\bAndTV\b/i, '&TV');

  const currentBlock = $('.content-block.current').first();
  const currentShows = parseSerialListInBlock($, currentBlock, channelName, slug);

  const archiveBlock = $('.content-block.old, .content-block').not('.current').first();
  const archiveShows = parseSerialListInBlock($, archiveBlock, channelName, slug);
  const seenArchive = new Set(archiveShows.map((s) => s.url));
  archiveBlock.find('.old-link-list li a[href]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), 'https://apnetv.xyz');
    const title = anchor.text().replace(/\s+/g, ' ').trim();
    if (!href || !title || seenArchive.has(href)) return;
    seenArchive.add(href);
    archiveShows.push({
      id: makeStableId('archive', href, title),
      title,
      url: href,
      image: '',
      kind: 'serial',
      channel: channelName,
      channelSlug: slug,
      category: 'Archive Show',
      sourceDomain: 'apnetv.xyz',
    });
  });

  if (currentShows.length === 0 && archiveShows.length === 0) {
    const allShows = parseSerialListInBlock($, $('body'), channelName, slug);
    if (allShows.length === 0) {
      recordDiagnostic({
        level: 'error',
        stage: 'channel_parse',
        targetUrl: channelUrl,
        httpStatus: result.statusCode,
        htmlLength: result.html.length,
        reason: `Channel ${slug} returned 0 shows in current, archive, and fallback selectors.`,
        ...collectHtmlDiagnostics(result.html),
      });
    }
    const payload: ChannelDetailResponse = {
      channel: { slug, name: channelName, url: channelUrl },
      currentShows: allShows,
      archiveShows: [],
      blockedAdsCount,
    };
    apiCache.set(cacheKey, payload);
    res.json(payload);
    return;
  }

  const payload: ChannelDetailResponse = {
    channel: { slug, name: channelName, url: channelUrl },
    currentShows: applyCachedPosters(currentShows),
    archiveShows: applyCachedPosters(archiveShows),
    blockedAdsCount,
  };
  apiCache.set(cacheKey, payload);
  res.json(payload);
});

// Batch poster hydrator for A-Z index & archive items missing thumbnails
mediaRouter.post('/posters', async (req: Request, res: Response) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls : [];
  if (urls.length === 0) {
    res.json({ posters: {} });
    return;
  }
  const posters = await hydratePosters(urls);
  res.json({ posters });
});

// SSRF-safe HLS manifest & segment proxy fallback for CDNs that block browser CORS
mediaRouter.get('/stream-proxy', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const validated = await validatePublicHttpsUrl(rawUrl);
  if (!validated) {
    res.status(400).send('Invalid or disallowed stream URL');
    return;
  }

  const MAX_STREAM_BYTES = 12 * 1024 * 1024;
  try {
    const upstream = await fetch(validated.url.toString(), {
      headers: {
        'User-Agent': CHROME_UA,
        Referer: `${validated.url.origin}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream stream error');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isManifest =
      /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(validated.url.pathname);

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > MAX_STREAM_BYTES) {
      res.status(413).send('Stream chunk exceeded 12 MB limit');
      return;
    }

    if (isManifest) {
      const baseUrl = upstream.url || validated.url.toString();
      const text = buf.toString('utf8');
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
              try {
                const abs = new URL(uri, baseUrl).toString();
                return `URI="/api/stream-proxy?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${uri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, baseUrl).toString();
            return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(buf);
  } catch {
    res.status(502).send('Stream proxy failed');
  }
});

mediaRouter.get('/movies', async (req: Request, res: Response) => {
  const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'all';
  const langMap: Record<string, string> = {
    all: 'https://movieapne.cc/Movies',
    hindi: 'https://movieapne.cc/Movies/language/hindi',
    punjabi: 'https://movieapne.cc/Movies/language/punjabi',
    regional: 'https://movieapne.cc/Movies/language/regional',
    old: 'https://movieapne.cc/Movies/language/oldmovies',
  };

  const targetUrl = langMap[lang];
  if (!targetUrl) {
    res.status(400).json({ error: 'Invalid language filter' });
    return;
  }

  const cacheKey = `movies:${lang}`;
  const cached = apiCache.get<{ movies: MediaItem[]; blockedAdsCount: number }>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const result = await fetchHtmlSafely(targetUrl, 'https://movieapne.cc/Movies');
  if (!result.ok) {
    res.status(result.statusCode || 502).json({ error: result.error || 'Failed to load movies' });
    return;
  }

  const parsed = parseMovieApnePage(result.html, { includeIndex: lang === 'all' });
  const payload = { movies: applyCachedPosters(parsed.movies), blockedAdsCount: parsed.blockedAdsCount };
  apiCache.set(cacheKey, payload);
  res.json(payload);
});

// Batch poster hydrator for A-Z index & archive items missing thumbnails
mediaRouter.post('/posters', async (req: Request, res: Response) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls : [];
  if (urls.length === 0) {
    res.json({ posters: {} });
    return;
  }
  const posters = await hydratePosters(urls);
  res.json({ posters });
});

// SSRF-safe HLS manifest & segment proxy fallback for CDNs that block browser CORS
mediaRouter.get('/stream-proxy', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const validated = await validatePublicHttpsUrl(rawUrl);
  if (!validated) {
    res.status(400).send('Invalid or disallowed stream URL');
    return;
  }

  const MAX_STREAM_BYTES = 12 * 1024 * 1024;
  try {
    const upstream = await fetch(validated.url.toString(), {
      headers: {
        'User-Agent': CHROME_UA,
        Referer: `${validated.url.origin}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream stream error');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isManifest =
      /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(validated.url.pathname);

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > MAX_STREAM_BYTES) {
      res.status(413).send('Stream chunk exceeded 12 MB limit');
      return;
    }

    if (isManifest) {
      const baseUrl = upstream.url || validated.url.toString();
      const text = buf.toString('utf8');
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
              try {
                const abs = new URL(uri, baseUrl).toString();
                return `URI="/api/stream-proxy?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${uri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, baseUrl).toString();
            return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(buf);
  } catch {
    res.status(502).send('Stream proxy failed');
  }
});

mediaRouter.get('/details', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const safeUrl = isSafeAllowedUrl(rawUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) {
    res.status(400).json({ error: 'Invalid or disallowed media URL' });
    return;
  }

  const cacheKey = `details:${safeUrl.toString()}`;
  const cached = apiCache.get<MediaDetailResponse>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const result = await fetchHtmlSafely(safeUrl.toString(), `${safeUrl.origin}/`);
  if (!result.ok) {
    recordDiagnostic({
      level: 'error',
      stage: 'details_fetch',
      targetUrl: safeUrl.toString(),
      httpStatus: result.statusCode,
      htmlLength: result.html.length,
      reason: result.error || 'Unable to load details page',
      ...collectHtmlDiagnostics(result.html),
    });
    res.status(result.statusCode || 502).json({ error: result.error || 'Unable to load details' });
    return;
  }

  const $ = cheerio.load(result.html);
  const blockedAdsCount = stripAdsAndTrackers($);
  const baseOrigin = safeUrl.origin;

  const title =
    $('.serial-main-data .contentp h1, .serial-main-data .contentp h2, h1')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim() ||
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').text().split('|')[0].trim() ||
    'Media Details';

  const rawImg =
    sanitizeHref($('.serial-main-data .cont-img img').first().attr('src'), baseOrigin) ||
    sanitizeHref($('.serial-main-data .watchlist-item').first().attr('data-image'), baseOrigin) ||
    sanitizeHref($('meta[property="og:image"]').attr('content'), baseOrigin) ||
    sanitizeHref($('.episodethumb img, .poster img, .movie-detail img').first().attr('src'), baseOrigin) ||
    extractBgImage($('.serial-main-data figure').first().attr('style'), baseOrigin);

  const synopsis =
    $('.serial-main-data .story-section, .serial-description p, .description, .storyline, .movie-synopsis')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim() ||
    $('meta[name="description"]').attr('content')?.trim() ||
    undefined;

  const episodeThumbMap = new Map<string, { image: string; label: string }>();
  $('.shows-box a[href]').each((_, el) => {
    const anchor = $(el);
    const epUrl = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!epUrl) return;
    const rawThumb = sanitizeHref(anchor.find('img').attr('src'), baseOrigin);
    const label = anchor.find('.episode-name').text().replace(/\s+/g, ' ').trim();
    episodeThumbMap.set(epUrl, {
      image: toProxiedImage(rawThumb),
      label,
    });
  });

  const splitEpisodeLabel = (
    rawLabel: string
  ): { dateLabel: string; episodeName?: string } => {
    const clean = rawLabel.replace(/\s+/g, ' ').trim();
    const dateMatch = clean.match(
      /(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4})/i
    );
    if (!dateMatch) {
      return { dateLabel: clean, episodeName: clean };
    }
    const dateStr = dateMatch[1];
    const remainder = clean
      .replace(dateStr, '')
      .replace(/^[\s\-–:|·]+|[\s\-–:|·]+$/g, '')
      .trim();
    return {
      dateLabel: dateStr,
      episodeName: remainder.length > 0 ? remainder : undefined,
    };
  };

  const episodes: EpisodeEntry[] = [];
  const seenEp = new Set<string>();

  $('#oneclick-episode option').each((_, el) => {
    const val = $(el).attr('value') || '';
    const rawLabel = $(el).text().trim();
    if (!val || !rawLabel || /select episode/i.test(rawLabel)) return;
    const parts = val.split('#@#');
    const epUrl = sanitizeHref(parts[parts.length - 1], baseOrigin);
    if (!epUrl || seenEp.has(epUrl)) return;
    seenEp.add(epUrl);

    const cardMeta = episodeThumbMap.get(epUrl);
    const parsed = splitEpisodeLabel(cardMeta?.label || rawLabel);

    episodes.push({
      id: makeStableId('ep', epUrl, rawLabel),
      title: parsed.episodeName
        ? `${title} — ${parsed.episodeName} (${parsed.dateLabel})`
        : `${title} — ${parsed.dateLabel}`,
      dateLabel: parsed.dateLabel,
      episodeName: parsed.episodeName,
      image: cardMeta?.image || undefined,
      url: epUrl,
    });
  });

  if (episodes.length === 0) {
    $('.shows-box a[href], a[href*="/show/"]').each((_, el) => {
      const anchor = $(el);
      if (anchor.closest('.notify-item, header').length > 0) return;
      const epUrl = sanitizeHref(anchor.attr('href'), baseOrigin);
      if (!epUrl || seenEp.has(epUrl)) return;
      const rawLabel =
        anchor.find('.episode-name').text().replace(/\s+/g, ' ').trim() ||
        anchor.text().replace(/\s+/g, ' ').trim();
      if (!rawLabel) return;
      seenEp.add(epUrl);

      const cardMeta = episodeThumbMap.get(epUrl);
      const parsed = splitEpisodeLabel(rawLabel);

      episodes.push({
        id: makeStableId('ep', epUrl, rawLabel),
        title: parsed.episodeName
          ? `${title} — ${parsed.episodeName} (${parsed.dateLabel})`
          : `${title} — ${parsed.dateLabel}`,
        dateLabel: parsed.dateLabel,
        episodeName: parsed.episodeName,
        image: cardMeta?.image || undefined,
        url: epUrl,
      });
    });
  }

  const kind: MediaKind = safeUrl.hostname.includes('movieapne')
    ? 'movie'
    : safeUrl.pathname.includes('web-series')
      ? 'web-series'
      : 'serial';

  const proxiedImg = toProxiedImage(rawImg);
  if (proxiedImg) {
    recordPoster(safeUrl.toString(), proxiedImg);
  }

  const payload: MediaDetailResponse = {
    title,
    url: safeUrl.toString(),
    image: proxiedImg,
    kind,
    synopsis,
    episodeCount: episodes.length > 0 ? `${episodes.length} Listed Episodes` : undefined,
    episodes: episodes.slice(0, 60),
    related: [],
    blockedAdsCount,
  };

  apiCache.set(cacheKey, payload);
  res.json(payload);
});

// Batch poster hydrator for A-Z index & archive items missing thumbnails
mediaRouter.post('/posters', async (req: Request, res: Response) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls : [];
  if (urls.length === 0) {
    res.json({ posters: {} });
    return;
  }
  const posters = await hydratePosters(urls);
  res.json({ posters });
});

// SSRF-safe HLS manifest & segment proxy fallback for CDNs that block browser CORS
mediaRouter.get('/stream-proxy', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const validated = await validatePublicHttpsUrl(rawUrl);
  if (!validated) {
    res.status(400).send('Invalid or disallowed stream URL');
    return;
  }

  const MAX_STREAM_BYTES = 12 * 1024 * 1024;
  try {
    const upstream = await fetch(validated.url.toString(), {
      headers: {
        'User-Agent': CHROME_UA,
        Referer: `${validated.url.origin}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream stream error');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isManifest =
      /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(validated.url.pathname);

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > MAX_STREAM_BYTES) {
      res.status(413).send('Stream chunk exceeded 12 MB limit');
      return;
    }

    if (isManifest) {
      const baseUrl = upstream.url || validated.url.toString();
      const text = buf.toString('utf8');
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
              try {
                const abs = new URL(uri, baseUrl).toString();
                return `URI="/api/stream-proxy?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${uri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, baseUrl).toString();
            return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(buf);
  } catch {
    res.status(502).send('Stream proxy failed');
  }
});

mediaRouter.get('/play', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const requestedMirror = Number.parseInt(
    typeof req.query.mirror === 'string' ? req.query.mirror : '0',
    10
  );
  const safeUrl = isSafeAllowedUrl(rawUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) {
    res.status(400).json({ error: 'Invalid or disallowed media URL' });
    return;
  }

  const mirrorIdx = Number.isNaN(requestedMirror) || requestedMirror < 0 ? 0 : requestedMirror;
  const cacheKey = `play:${safeUrl.toString()}:${mirrorIdx}`;
  const cached = apiCache.get<PlayResolveResponse>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  let targetUrl = safeUrl.toString();
  let pageRes = await fetchHtmlSafely(targetUrl, `${safeUrl.origin}/`);
  if (!pageRes.ok) {
    res.status(pageRes.statusCode || 502).json({ error: pageRes.error || 'Unable to load media page' });
    return;
  }

  let $ = cheerio.load(pageRes.html);
  let blockedAdsCount = stripAdsAndTrackers($);

  if ($('.flash_link').length === 0) {
    const firstOptionVal = $('#oneclick-episode option')
      .toArray()
      .map((el) => $(el).attr('value') || '')
      .find((v) => v.includes('http'));
    if (firstOptionVal) {
      const parts = firstOptionVal.split('#@#');
      const epUrl = sanitizeHref(parts[parts.length - 1], safeUrl.origin);
      const safeEpUrl = isSafeAllowedUrl(epUrl, ALLOWED_SCRAPE_HOSTS);
      if (safeEpUrl) {
        targetUrl = safeEpUrl.toString();
        pageRes = await fetchHtmlSafely(targetUrl, `${safeEpUrl.origin}/`);
        if (pageRes.ok) {
          $ = cheerio.load(pageRes.html);
          blockedAdsCount += stripAdsAndTrackers($);
        }
      }
    }
  }

  const baseOrigin = new URL(targetUrl).origin;
  const title =
    $('.episode-title-header h3, .contentp h2, h1').first().text().replace(/\s+/g, ' ').trim() ||
    $('title').text().split('|')[0].trim() ||
    'Video Stream';

  const rawPoster =
    sanitizeHref($('.episodethumb img, .serial-main-data .cont-img img').first().attr('src'), baseOrigin) ||
    sanitizeHref($('.serial-main-data .watchlist-item').first().attr('data-image'), baseOrigin) ||
    sanitizeHref($('meta[property="og:image"]').attr('content'), baseOrigin);

  const rawMirrors: Array<{ index: number; label: string; href: string; id: string }> = [];
  $('.bottom_episode_list .flash_link, .flash_link[data-href][data-id]').each((idx, el) => {
    const node = $(el);
    const href = sanitizeHref(node.attr('data-href'), baseOrigin);
    const id = (node.attr('data-id') || '').trim();
    if (!href || !id) return;
    const rawLabel = node.text().replace(/\s+/g, ' ').trim();
    const cleanLabel =
      rawLabel
        .replace(/-\s*Click Here.*$/i, '')
        .replace(/\s+/g, ' ')
        .trim() || `Server ${idx + 1}`;
    rawMirrors.push({ index: rawMirrors.length, label: cleanLabel, href, id });
  });

  if (rawMirrors.length === 0) {
    recordDiagnostic({
      level: 'error',
      stage: 'play_mirrors_missing',
      targetUrl,
      httpStatus: pageRes.statusCode,
      htmlLength: pageRes.html.length,
      reason: 'No .flash_link mirrors found on episode/movie page.',
      ...collectHtmlDiagnostics(pageRes.html),
    });
    res.status(404).json({ error: 'No playable server mirrors found on this page.' });
    return;
  }

  const mirrors: PlayMirror[] = rawMirrors.map((m) => ({
    index: m.index,
    label: m.label,
  }));

  const primaryIdx = mirrorIdx < rawMirrors.length ? mirrorIdx : 0;
  let resolvedStream: ResolvedStream = {
    hlsUrl: null,
    mp4Url: null,
    embedUrl: null,
    blockedAdsCount: 0,
  };
  let activeMirrorIndex = primaryIdx;

  // Try requested mirror first
  const primaryMirror = rawMirrors[primaryIdx];
  const primaryAttempt = await resolveMirrorChain(primaryMirror.href, primaryMirror.id, baseOrigin);
  blockedAdsCount += primaryAttempt.blockedAdsCount;

  if (primaryAttempt.hlsUrl || primaryAttempt.mp4Url) {
    resolvedStream = primaryAttempt;
  } else {
    // Prefer direct HLS/MP4 from fallback mirrors over an iframe embed
    const fallbackMirrors = rawMirrors.filter((m) => m.index !== primaryIdx);
    if (fallbackMirrors.length > 0) {
      const results = await Promise.all(
        fallbackMirrors.map(async (mirror) => {
          const attempt = await resolveMirrorChain(mirror.href, mirror.id, baseOrigin);
          return { idx: mirror.index, attempt };
        })
      );
      for (const r of results) {
        blockedAdsCount += r.attempt.blockedAdsCount;
      }
      const directMatch = results.find((r) => r.attempt.hlsUrl || r.attempt.mp4Url);
      if (directMatch) {
        resolvedStream = directMatch.attempt;
        activeMirrorIndex = directMatch.idx;
      } else if (primaryAttempt.embedUrl) {
        resolvedStream = primaryAttempt;
      } else {
        const embedMatch = results.find((r) => r.attempt.embedUrl);
        if (embedMatch) {
          resolvedStream = embedMatch.attempt;
          activeMirrorIndex = embedMatch.idx;
        }
      }
    } else if (primaryAttempt.embedUrl) {
      resolvedStream = primaryAttempt;
    }
  }

  if (!resolvedStream.hlsUrl && !resolvedStream.mp4Url && !resolvedStream.embedUrl) {
    recordDiagnostic({
      level: 'error',
      stage: 'play_mirror_chain_failed',
      targetUrl,
      httpStatus: pageRes.statusCode,
      htmlLength: pageRes.html.length,
      reason: `All ${rawMirrors.length} mirrors (${rawMirrors.map((m) => m.label).join(', ')}) failed to resolve HLS/MP4/embed.`,
      ...collectHtmlDiagnostics(pageRes.html),
    });
    res.status(502).json({
      error: 'Could not extract a clean playable stream from available servers.',
    });
    return;
  }

  const payload: PlayResolveResponse = {
    title,
    pageUrl: targetUrl,
    posterUrl: toProxiedImage(rawPoster),
    hlsUrl: resolvedStream.hlsUrl,
    mp4Url: resolvedStream.mp4Url,
    embedUrl: resolvedStream.embedUrl,
    activeMirrorIndex,
    mirrors,
    blockedAdsCount,
  };

  apiCache.set(cacheKey, payload);
  res.json(payload);
});

// Batch poster hydrator for A-Z index & archive items missing thumbnails
mediaRouter.post('/posters', async (req: Request, res: Response) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls : [];
  if (urls.length === 0) {
    res.json({ posters: {} });
    return;
  }
  const posters = await hydratePosters(urls);
  res.json({ posters });
});

// SSRF-safe HLS manifest & segment proxy fallback for CDNs that block browser CORS
mediaRouter.get('/stream-proxy', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const validated = await validatePublicHttpsUrl(rawUrl);
  if (!validated) {
    res.status(400).send('Invalid or disallowed stream URL');
    return;
  }

  const MAX_STREAM_BYTES = 12 * 1024 * 1024;
  try {
    const upstream = await fetch(validated.url.toString(), {
      headers: {
        'User-Agent': CHROME_UA,
        Referer: `${validated.url.origin}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream stream error');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isManifest =
      /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(validated.url.pathname);

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > MAX_STREAM_BYTES) {
      res.status(413).send('Stream chunk exceeded 12 MB limit');
      return;
    }

    if (isManifest) {
      const baseUrl = upstream.url || validated.url.toString();
      const text = buf.toString('utf8');
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
              try {
                const abs = new URL(uri, baseUrl).toString();
                return `URI="/api/stream-proxy?url=${encodeURIComponent(abs)}"`;
              } catch {
                return `URI="${uri}"`;
              }
            });
          }
          try {
            const abs = new URL(trimmed, baseUrl).toString();
            return `/api/stream-proxy?url=${encodeURIComponent(abs)}`;
          } catch {
            return line;
          }
        })
        .join('\n');

      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(buf);
  } catch {
    res.status(502).send('Stream proxy failed');
  }
});
