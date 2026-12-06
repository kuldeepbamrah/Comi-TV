import { createHash } from 'node:crypto';
import type { ScraperJobStatus, ScraperStatusResponse } from '../src/types.ts';
import { apiCache } from './cache.ts';
import { triggerCatalogRefresh } from './catalogService.ts';
import { loadCatalogSnapshot, saveCatalogSnapshot } from './diagnostics.ts';
import { getDomainCooldownUntil } from './fetcher.ts';
import { hydratePosters } from './posterHydrator.ts';

type JobId = ScraperJobStatus['id'];

const jobs = new Map<JobId, ScraperJobStatus>([
  [
    'fast_catalog',
    {
      id: 'fast_catalog',
      label: 'Fast Catalog (Home, Latest Episodes, Movies)',
      cadenceLabel: 'Every 15 min + jitter',
      status: 'idle',
      lastRunAt: null,
      lastSuccessAt: null,
      durationMs: null,
      itemsProcessed: 0,
      consecutiveFailures: 0,
      cooldownUntil: null,
      lastMessage: 'Waiting for first run',
    },
  ],
  [
    'channels_directory',
    {
      id: 'channels_directory',
      label: 'All 8 TV Channels & Archive Serials',
      cadenceLabel: 'Every 4 hours + jitter',
      status: 'idle',
      lastRunAt: null,
      lastSuccessAt: null,
      durationMs: null,
      itemsProcessed: 0,
      consecutiveFailures: 0,
      cooldownUntil: null,
      lastMessage: 'Synced with catalog',
    },
  ],
  [
    'webseries_directory',
    {
      id: 'webseries_directory',
      label: 'WatchApne Web Series Directory',
      cadenceLabel: 'Every 4 hours + jitter',
      status: 'idle',
      lastRunAt: null,
      lastSuccessAt: null,
      durationMs: null,
      itemsProcessed: 0,
      consecutiveFailures: 0,
      cooldownUntil: null,
      lastMessage: 'Circuit-breaker protected',
    },
  ],
  [
    'poster_warmer',
    {
      id: 'poster_warmer',
      label: 'Gentle Background Poster Warmer',
      cadenceLabel: '4 posters / 2 min (throttled)',
      status: 'idle',
      lastRunAt: null,
      lastSuccessAt: null,
      durationMs: null,
      itemsProcessed: 0,
      consecutiveFailures: 0,
      cooldownUntil: null,
      lastMessage: 'Idle',
    },
  ],
]);

const contentHashes = new Map<string, string>();
let timersStarted = false;

export function hasContentChanged(key: string, html: string): boolean {
  const hash = createHash('sha256').update(html).digest('hex');
  const prev = contentHashes.get(key);
  if (prev === hash) return false;
  contentHashes.set(key, hash);
  return true;
}

function updateJob(id: JobId, patch: Partial<ScraperJobStatus>): void {
  const cur = jobs.get(id);
  if (!cur) return;
  jobs.set(id, { ...cur, ...patch });
}

async function runPosterWarmerTick(): Promise<ScraperJobStatus> {
  const t0 = Date.now();
  updateJob('poster_warmer', { status: 'running', lastRunAt: new Date().toISOString() });

  // Respect any active domain cooldown before warming posters
  const movieCooldown = getDomainCooldownUntil('movieapne.cc');
  const apneCooldown = getDomainCooldownUntil('apnetv.xyz');
  if (movieCooldown || apneCooldown) {
    const until = new Date(movieCooldown || apneCooldown!).toISOString();
    updateJob('poster_warmer', {
      status: 'cooldown',
      durationMs: Date.now() - t0,
      cooldownUntil: until,
      lastMessage: 'Paused due to upstream cooldown',
    });
    return jobs.get('poster_warmer')!;
  }

  const snap = apiCache.get<ReturnType<typeof loadCatalogSnapshot>>('catalog') || loadCatalogSnapshot();
  if (!snap) {
    updateJob('poster_warmer', {
      status: 'idle',
      durationMs: Date.now() - t0,
      lastMessage: 'No catalog snapshot yet',
    });
    return jobs.get('poster_warmer')!;
  }

  const candidates = [...snap.shows, ...snap.movies, ...snap.webSeries]
    .filter((item) => !item.image)
    .slice(0, 4)
    .map((item) => item.url);

  if (candidates.length === 0) {
    updateJob('poster_warmer', {
      status: 'ok',
      lastSuccessAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      lastMessage: 'All catalog items have posters',
    });
    return jobs.get('poster_warmer')!;
  }

  const resolved = await hydratePosters(candidates);
  const count = Object.keys(resolved).length;
  if (count > 0) {
    const patch = (list: typeof snap.movies) =>
      list.map((item) => (!item.image && resolved[item.url] ? { ...item, image: resolved[item.url] } : item));
    const updatedSnap = {
      ...snap,
      shows: patch(snap.shows),
      movies: patch(snap.movies),
      webSeries: patch(snap.webSeries),
    };
    apiCache.set('catalog', updatedSnap);
    saveCatalogSnapshot(updatedSnap);
  }

  const cur = jobs.get('poster_warmer')!;
  updateJob('poster_warmer', {
    status: 'ok',
    lastSuccessAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    itemsProcessed: cur.itemsProcessed + count,
    cooldownUntil: null,
    lastMessage: `Warmed ${count}/${candidates.length} posters`,
  });
  return jobs.get('poster_warmer')!;
}

export async function runScraperJob(jobId: JobId): Promise<ScraperJobStatus> {
  if (jobId === 'poster_warmer') {
    return runPosterWarmerTick();
  }

  const t0 = Date.now();
  const nowIso = new Date().toISOString();
  updateJob(jobId, { status: 'running', lastRunAt: nowIso });

  try {
    const catalog = await triggerCatalogRefresh();
    const durationMs = Date.now() - t0;

    const apneSrc = catalog.sources.find((s) => s.id === 'apnetv');
    const watchSrc = catalog.sources.find((s) => s.id === 'watchapne');
    const watchCooldown = getDomainCooldownUntil('watchapne.biz');

    updateJob('fast_catalog', {
      status: apneSrc?.status === 'ok' ? 'ok' : 'degraded',
      lastRunAt: nowIso,
      lastSuccessAt: apneSrc?.status === 'ok' ? new Date().toISOString() : jobs.get('fast_catalog')!.lastSuccessAt,
      durationMs,
      itemsProcessed: catalog.shows.length + catalog.movies.length,
      consecutiveFailures: apneSrc?.status === 'ok' ? 0 : jobs.get('fast_catalog')!.consecutiveFailures + 1,
      lastMessage: `${catalog.shows.length} serials, ${catalog.movies.length} movies`,
    });

    updateJob('channels_directory', {
      status: catalog.channels.length > 0 ? 'ok' : 'degraded',
      lastRunAt: nowIso,
      lastSuccessAt: catalog.channels.length > 0 ? new Date().toISOString() : jobs.get('channels_directory')!.lastSuccessAt,
      durationMs,
      itemsProcessed: catalog.channels.length,
      lastMessage: `${catalog.channels.length} channels (${catalog.shows.length} serials)`,
    });

    updateJob('webseries_directory', {
      status: watchCooldown ? 'cooldown' : watchSrc?.status === 'ok' ? 'ok' : 'degraded',
      lastRunAt: nowIso,
      lastSuccessAt: watchSrc?.status === 'ok' ? new Date().toISOString() : jobs.get('webseries_directory')!.lastSuccessAt,
      durationMs,
      itemsProcessed: catalog.webSeries.length,
      cooldownUntil: watchCooldown ? new Date(watchCooldown).toISOString() : null,
      lastMessage: watchSrc?.message || `${catalog.webSeries.length} web series`,
    });
  } catch (err) {
    const cur = jobs.get(jobId)!;
    updateJob(jobId, {
      status: 'degraded',
      durationMs: Date.now() - t0,
      consecutiveFailures: cur.consecutiveFailures + 1,
      lastMessage: err instanceof Error ? err.message : 'Job failed',
    });
  }

  return jobs.get(jobId)!;
}

export function getScraperStatus(): ScraperStatusResponse {
  return {
    jobs: Array.from(jobs.values()),
    rateLimitInfo: 'Polite throttling active: min 450ms per-domain gap + 30-min circuit breaker on 403/429.',
  };
}

export function startPoliteScraperScheduler(): void {
  if (timersStarted) return;
  timersStarted = true;

  // Initial warm-up
  void runScraperJob('fast_catalog');

  // Staggered refresh every 15 min + random 0-90s jitter
  const scheduleNextFast = () => {
    const jitterMs = Math.floor(Math.random() * 90_000);
    setTimeout(() => {
      void runScraperJob('fast_catalog').finally(scheduleNextFast);
    }, 15 * 60 * 1000 + jitterMs).unref();
  };
  scheduleNextFast();

  // Gentle background poster warmer: 4 posters every 2 minutes
  setInterval(() => {
    void runPosterWarmerTick();
  }, 2 * 60 * 1000).unref();
}
