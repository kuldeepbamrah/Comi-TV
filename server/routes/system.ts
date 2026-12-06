import { Router, type Request, type Response } from 'express';
import * as cheerio from 'cheerio';
import type {
  DiagnosticsLogResponse,
  HealthCheckStage,
  HealthReportResponse,
} from '../../src/types.ts';
import { apiCache } from '../cache.ts';
import {
  clearDiagnosticsLog,
  collectHtmlDiagnostics,
  readDiagnosticEntries,
  recordDiagnostic,
  saveImportedWebSeries,
} from '../diagnostics.ts';
import { checkStreamHead, fetchHtmlSafely } from '../fetcher.ts';
import { parseApneTvHome } from '../parsers/apnetv.ts';
import { stripAdsAndTrackers } from '../parsers/common.ts';
import { parseMovieApnePage } from '../parsers/movieapne.ts';
import { parseWatchApneWebSeries } from '../parsers/watchapne.ts';
import { resolveMirrorChain } from '../playResolver.ts';
import { getScraperStatus, runScraperJob } from '../scraperManager.ts';
import { sanitizeHref } from '../security.ts';

export const systemRouter = Router();

systemRouter.get('/health', async (_req: Request, res: Response) => {
  const checkedAt = new Date().toISOString();
  const checks: HealthCheckStage[] = [];

  const t0 = Date.now();
  const apneRes = await fetchHtmlSafely('https://apnetv.xyz/');
  let sampleShowUrl = 'https://apnetv.xyz/Hindi-Serial/Anupamaa';
  if (apneRes.ok) {
    const parsed = parseApneTvHome(apneRes.html);
    if (parsed.shows[0]?.url) sampleShowUrl = parsed.shows[0].url;
    const ok = parsed.shows.length > 0 && parsed.channels.length > 0;
    if (!ok) {
      recordDiagnostic({
        level: 'error',
        stage: 'health_apnetv_catalog',
        targetUrl: 'https://apnetv.xyz/',
        httpStatus: apneRes.statusCode,
        htmlLength: apneRes.html.length,
        reason: `Health check parsed ${parsed.shows.length} shows, ${parsed.channels.length} channels`,
        ...collectHtmlDiagnostics(apneRes.html),
      });
    }
    checks.push({
      id: 'apnetv_catalog',
      label: 'ApneTV Channels & Shows',
      status: ok ? 'pass' : 'fail',
      durationMs: Date.now() - t0,
      summary: ok
        ? `${parsed.shows.length} serials across ${parsed.channels.length} channels`
        : '0 shows or channels matched selectors',
      targetUrl: 'https://apnetv.xyz/',
    });
  } else {
    recordDiagnostic({
      level: 'error',
      stage: 'health_apnetv_catalog',
      targetUrl: 'https://apnetv.xyz/',
      httpStatus: apneRes.statusCode,
      reason: apneRes.error || 'ApneTV unreachable',
      ...collectHtmlDiagnostics(apneRes.html),
    });
    checks.push({
      id: 'apnetv_catalog',
      label: 'ApneTV Channels & Shows',
      status: 'fail',
      durationMs: Date.now() - t0,
      summary: apneRes.error || 'Failed to fetch ApneTV',
      targetUrl: 'https://apnetv.xyz/',
    });
  }

  const t1 = Date.now();
  const movieRes = await fetchHtmlSafely('https://movieapne.cc/Movies', 'https://apnetv.xyz/');
  let sampleMovieUrl = 'https://movieapne.cc/movie/Lutt-Mubarak';
  if (movieRes.ok) {
    const parsedMov = parseMovieApnePage(movieRes.html);
    if (parsedMov.movies[0]?.url) sampleMovieUrl = parsedMov.movies[0].url;
    const ok = parsedMov.movies.length > 0;
    if (!ok) {
      recordDiagnostic({
        level: 'error',
        stage: 'health_movieapne_catalog',
        targetUrl: 'https://movieapne.cc/Movies',
        httpStatus: movieRes.statusCode,
        htmlLength: movieRes.html.length,
        reason: 'Health check parsed 0 movies from MovieApne',
        ...collectHtmlDiagnostics(movieRes.html),
      });
    }
    checks.push({
      id: 'movieapne_catalog',
      label: 'MovieApne Catalog',
      status: ok ? 'pass' : 'fail',
      durationMs: Date.now() - t1,
      summary: ok ? `${parsedMov.movies.length} movies parsed` : '0 movies matched selectors',
      targetUrl: 'https://movieapne.cc/Movies',
    });
  } else {
    recordDiagnostic({
      level: 'error',
      stage: 'health_movieapne_catalog',
      targetUrl: 'https://movieapne.cc/Movies',
      httpStatus: movieRes.statusCode,
      reason: movieRes.error || 'MovieApne unreachable',
    });
    checks.push({
      id: 'movieapne_catalog',
      label: 'MovieApne Catalog',
      status: 'fail',
      durationMs: Date.now() - t1,
      summary: movieRes.error || 'Failed to fetch MovieApne',
      targetUrl: 'https://movieapne.cc/Movies',
    });
  }

  const t2 = Date.now();
  const watchRes = await fetchHtmlSafely('https://watchapne.biz/web-series', 'https://apnetv.xyz/');
  if (watchRes.ok) {
    const parsedWs = parseWatchApneWebSeries(watchRes.html);
    checks.push({
      id: 'watchapne_catalog',
      label: 'WatchApne Web Series',
      status: parsedWs.webSeries.length > 0 ? 'pass' : 'warn',
      durationMs: Date.now() - t2,
      summary: `${parsedWs.webSeries.length} web series parsed`,
      targetUrl: 'https://watchapne.biz/web-series',
    });
  } else {
    checks.push({
      id: 'watchapne_catalog',
      label: 'WatchApne Web Series',
      status: 'warn',
      durationMs: Date.now() - t2,
      summary: watchRes.error || 'Cloudflare blocked server IP',
      targetUrl: 'https://watchapne.biz/web-series',
    });
  }

  const t3 = Date.now();
  let sampleEpisodeUrl = '';
  const showDetailRes = await fetchHtmlSafely(sampleShowUrl, 'https://apnetv.xyz/');
  if (showDetailRes.ok) {
    const $s = cheerio.load(showDetailRes.html);
    stripAdsAndTrackers($s);
    const epOptions = $s('#oneclick-episode option')
      .toArray()
      .map((el) => $s(el).attr('value') || '')
      .filter((v) => v.includes('http'));
    const thumbsCount = $s('.shows-box a[href] img').length;
    const posterSrc = $s('.serial-main-data .cont-img img').first().attr('src') || '';
    if (epOptions[0]) {
      const parts = epOptions[0].split('#@#');
      sampleEpisodeUrl = sanitizeHref(parts[parts.length - 1], 'https://apnetv.xyz');
    }
    const ok = epOptions.length > 0 && Boolean(posterSrc);
    if (!ok) {
      recordDiagnostic({
        level: 'error',
        stage: 'health_show_details',
        targetUrl: sampleShowUrl,
        httpStatus: showDetailRes.statusCode,
        htmlLength: showDetailRes.html.length,
        reason: `Show detail check found ${epOptions.length} episodes, poster=${Boolean(posterSrc)}`,
        ...collectHtmlDiagnostics(showDetailRes.html),
      });
    }
    checks.push({
      id: 'show_details',
      label: 'Show Details & Episode Cards',
      status: ok ? 'pass' : 'fail',
      durationMs: Date.now() - t3,
      summary: ok
        ? `${epOptions.length} episodes, ${thumbsCount} thumbnails, poster ok`
        : 'Missing episodes or show poster',
      targetUrl: sampleShowUrl,
    });
  } else {
    checks.push({
      id: 'show_details',
      label: 'Show Details & Episode Cards',
      status: 'fail',
      durationMs: Date.now() - t3,
      summary: showDetailRes.error || 'Failed to load sample show',
      targetUrl: sampleShowUrl,
    });
  }

  const t4 = Date.now();
  if (sampleEpisodeUrl) {
    const epPageRes = await fetchHtmlSafely(sampleEpisodeUrl, 'https://apnetv.xyz/');
    if (epPageRes.ok) {
      const $e = cheerio.load(epPageRes.html);
      stripAdsAndTrackers($e);
      const firstMirror = $e('.bottom_episode_list .flash_link, .flash_link[data-href][data-id]').first();
      const mHref = sanitizeHref(firstMirror.attr('data-href'), 'https://apnetv.xyz');
      const mId = (firstMirror.attr('data-id') || '').trim();
      if (mHref && mId) {
        const resolved = await resolveMirrorChain(mHref, mId, 'https://apnetv.xyz');
        const streamUrl = resolved.hlsUrl || resolved.mp4Url;
        if (streamUrl) {
          const head = await checkStreamHead(streamUrl);
          if (!head.ok) {
            recordDiagnostic({
              level: 'error',
              stage: 'health_episode_stream_head',
              targetUrl: streamUrl,
              httpStatus: head.status,
              reason: `Resolved stream URL returned HTTP ${head.status} on HEAD check`,
            });
          }
          checks.push({
            id: 'episode_play',
            label: 'Episode Play Link & CDN Stream',
            status: head.ok ? 'pass' : 'fail',
            durationMs: Date.now() - t4,
            summary: head.ok
              ? `HLS/MP4 resolved & CDN reachable (HTTP ${head.status})`
              : `Stream extracted but CDN returned HTTP ${head.status}`,
            targetUrl: sampleEpisodeUrl,
          });
        } else {
          recordDiagnostic({
            level: 'error',
            stage: 'health_episode_play_resolve',
            targetUrl: sampleEpisodeUrl,
            reason: 'Mirror chain failed to resolve HLS/MP4 stream',
            ...collectHtmlDiagnostics(epPageRes.html),
          });
          checks.push({
            id: 'episode_play',
            label: 'Episode Play Link & CDN Stream',
            status: 'fail',
            durationMs: Date.now() - t4,
            summary: 'Mirror redirect chain did not yield a stream URL',
            targetUrl: sampleEpisodeUrl,
          });
        }
      } else {
        recordDiagnostic({
          level: 'error',
          stage: 'health_episode_mirrors',
          targetUrl: sampleEpisodeUrl,
          reason: 'No .flash_link mirrors found on sample episode page',
          ...collectHtmlDiagnostics(epPageRes.html),
        });
        checks.push({
          id: 'episode_play',
          label: 'Episode Play Link & CDN Stream',
          status: 'fail',
          durationMs: Date.now() - t4,
          summary: 'No .flash_link mirrors found',
          targetUrl: sampleEpisodeUrl,
        });
      }
    } else {
      checks.push({
        id: 'episode_play',
        label: 'Episode Play Link & CDN Stream',
        status: 'fail',
        durationMs: Date.now() - t4,
        summary: epPageRes.error || 'Failed to fetch sample episode page',
        targetUrl: sampleEpisodeUrl,
      });
    }
  } else {
    checks.push({
      id: 'episode_play',
      label: 'Episode Play Link & CDN Stream',
      status: 'fail',
      durationMs: Date.now() - t4,
      summary: 'Skipped because no sample episode URL was extracted',
    });
  }

  const t5 = Date.now();
  const movPageRes = await fetchHtmlSafely(sampleMovieUrl, 'https://movieapne.cc/Movies');
  if (movPageRes.ok) {
    const $m = cheerio.load(movPageRes.html);
    stripAdsAndTrackers($m);
    const firstMirror = $m('.bottom_episode_list .flash_link, .flash_link[data-href][data-id]').first();
    const mHref = sanitizeHref(firstMirror.attr('data-href'), 'https://movieapne.cc');
    const mId = (firstMirror.attr('data-id') || '').trim();
    if (mHref && mId) {
      const resolved = await resolveMirrorChain(mHref, mId, 'https://movieapne.cc');
      const streamUrl = resolved.hlsUrl || resolved.mp4Url;
      if (streamUrl) {
        const head = await checkStreamHead(streamUrl);
        checks.push({
          id: 'movie_play',
          label: 'Movie Play Link & CDN Stream',
          status: head.ok ? 'pass' : 'fail',
          durationMs: Date.now() - t5,
          summary: head.ok
            ? `Movie stream resolved & CDN reachable (HTTP ${head.status})`
            : `Movie stream extracted but CDN returned HTTP ${head.status}`,
          targetUrl: sampleMovieUrl,
        });
      } else {
        recordDiagnostic({
          level: 'error',
          stage: 'health_movie_play_resolve',
          targetUrl: sampleMovieUrl,
          reason: 'Movie mirror chain failed to resolve HLS/MP4 stream',
          ...collectHtmlDiagnostics(movPageRes.html),
        });
        checks.push({
          id: 'movie_play',
          label: 'Movie Play Link & CDN Stream',
          status: 'fail',
          durationMs: Date.now() - t5,
          summary: 'Movie mirror chain did not yield a stream URL',
          targetUrl: sampleMovieUrl,
        });
      }
    } else {
      recordDiagnostic({
        level: 'error',
        stage: 'health_movie_mirrors',
        targetUrl: sampleMovieUrl,
        reason: 'No .flash_link mirrors found on sample movie page',
        ...collectHtmlDiagnostics(movPageRes.html),
      });
      checks.push({
        id: 'movie_play',
        label: 'Movie Play Link & CDN Stream',
        status: 'fail',
        durationMs: Date.now() - t5,
        summary: 'No .flash_link mirrors found',
        targetUrl: sampleMovieUrl,
      });
    }
  } else {
    checks.push({
      id: 'movie_play',
      label: 'Movie Play Link & CDN Stream',
      status: 'fail',
      durationMs: Date.now() - t5,
      summary: movPageRes.error || 'Failed to fetch sample movie page',
      targetUrl: sampleMovieUrl,
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const status: HealthReportResponse['status'] = hasFail
    ? 'failing'
    : hasWarn
      ? 'degraded'
      : 'healthy';

  recordDiagnostic({
    level: hasFail ? 'error' : hasWarn ? 'warn' : 'info',
    stage: 'health_summary',
    targetUrl: 'pipeline',
    reason: `Pipeline health check completed: ${status} (${checks.map((c) => `${c.id}=${c.status}`).join(', ')})`,
  });

  const report: HealthReportResponse = {
    status,
    checkedAt,
    checks,
    logFilePath: 'logs/scraper-diagnostics.log',
  };

  res.status(hasFail ? 503 : 200).json(report);
});

systemRouter.get('/diagnostics/log', (_req: Request, res: Response) => {
  const entries = readDiagnosticEntries();
  const rawText = entries
    .map((e) => {
      const lines = [
        `[${e.timestamp}] [${e.level.toUpperCase()}] ${e.stage} — ${e.targetUrl}`,
        `Reason: ${e.reason}${e.httpStatus ? ` (HTTP ${e.httpStatus}, ${e.htmlLength ?? 0} bytes)` : ''}`,
      ];
      if (e.selectorCounts && Object.keys(e.selectorCounts).length > 0) {
        lines.push(`Selectors: ${JSON.stringify(e.selectorCounts)}`);
      }
      if (e.domHints && e.domHints.length > 0) {
        lines.push(`DOM Hints:\n  - ${e.domHints.join('\n  - ')}`);
      }
      return lines.join('\n');
    })
    .join('\n\n---\n\n');

  const payload: DiagnosticsLogResponse = {
    logFilePath: 'logs/scraper-diagnostics.log',
    entryCount: entries.length,
    entries,
    rawText,
  };
  res.json(payload);
});

systemRouter.delete('/diagnostics/log', (_req: Request, res: Response) => {
  try {
    clearDiagnosticsLog();
    res.json({ cleared: true });
  } catch {
    res.status(500).json({ error: 'Unable to clear log file' });
  }
});

systemRouter.post('/import-webseries-html', (req: Request, res: Response) => {
  const html = typeof req.body?.html === 'string' ? req.body.html : '';
  if (!html || html.length < 100) {
    res.status(400).json({ error: 'Please paste valid HTML from watchapne.biz/web-series' });
    return;
  }

  const parsed = parseWatchApneWebSeries(html);
  if (parsed.webSeries.length === 0) {
    res.status(422).json({
      error: 'No web series entries found in the pasted HTML. Ensure you copied the full page source.',
    });
    return;
  }

  saveImportedWebSeries(parsed.webSeries);
  apiCache.delete('catalog');
  res.json({
    importedCount: parsed.webSeries.length,
    blockedAdsCount: parsed.blockedAdsCount,
    webSeries: parsed.webSeries,
  });
});

systemRouter.get('/scraper/status', (_req: Request, res: Response) => {
  res.json(getScraperStatus());
});

systemRouter.post('/scraper/run', async (req: Request, res: Response) => {
  const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : 'fast_catalog';
  const allowed = new Set(['fast_catalog', 'channels_directory', 'webseries_directory', 'poster_warmer']);
  if (!allowed.has(jobId)) {
    res.status(400).json({ error: 'Invalid scraper jobId' });
    return;
  }
  const job = await runScraperJob(jobId as 'fast_catalog' | 'channels_directory' | 'webseries_directory' | 'poster_warmer');
  res.json({ job, status: getScraperStatus() });
});
