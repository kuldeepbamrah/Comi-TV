export type MediaKind = 'serial' | 'movie' | 'web-series' | 'episode';

export interface MediaItem {
  id: string;
  title: string;
  url: string;
  image: string;
  kind: MediaKind;
  channel?: string;
  channelSlug?: string;
  episodeCount?: string;
  updatedAt?: string;
  category?: string;
  sourceDomain: string;
}

export interface ChannelSummary {
  slug: string;
  name: string;
  url: string;
  showCount: number;
  previewPoster: string;
}

export interface SourceHealth {
  id: 'apnetv' | 'movieapne' | 'watchapne';
  name: string;
  domain: string;
  status: 'ok' | 'blocked' | 'error';
  httpStatus?: number;
  message: string;
  blockedAdsCount: number;
  itemCount: number;
  fetchedAt: string;
}

export interface CatalogResponse {
  featured: MediaItem | null;
  trending: MediaItem[];
  trendingTv: MediaItem[];
  trendingMovies: MediaItem[];
  trendingWebSeries: MediaItem[];
  channels: ChannelSummary[];
  shows: MediaItem[];
  latestEpisodes: MediaItem[];
  movies: MediaItem[];
  webSeries: MediaItem[];
  sources: SourceHealth[];
  totalBlockedAds: number;
}

export interface ChannelDetailResponse {
  channel: {
    slug: string;
    name: string;
    url: string;
  };
  currentShows: MediaItem[];
  archiveShows: MediaItem[];
  blockedAdsCount: number;
}

export interface EpisodeEntry {
  id: string;
  title: string;
  dateLabel: string;
  episodeName?: string;
  image?: string;
  url: string;
}

export interface MediaDetailResponse {
  title: string;
  url: string;
  image: string;
  kind: MediaKind;
  channel?: string;
  synopsis?: string;
  episodeCount?: string;
  episodes: EpisodeEntry[];
  related: MediaItem[];
  blockedAdsCount: number;
}

export interface PlayMirror {
  index: number;
  label: string;
}

export interface PlayResolveResponse {
  title: string;
  pageUrl: string;
  posterUrl: string;
  hlsUrl: string | null;
  mp4Url: string | null;
  embedUrl: string | null;
  activeMirrorIndex: number;
  mirrors: PlayMirror[];
  blockedAdsCount: number;
}

export interface DiagnosticEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  stage: string;
  targetUrl: string;
  httpStatus?: number;
  htmlLength?: number;
  reason: string;
  selectorCounts?: Record<string, number>;
  domHints?: string[];
}

export interface HealthCheckStage {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  durationMs: number;
  summary: string;
  targetUrl?: string;
}

export interface HealthReportResponse {
  status: 'healthy' | 'degraded' | 'failing';
  checkedAt: string;
  checks: HealthCheckStage[];
  logFilePath: string;
}

export interface DiagnosticsLogResponse {
  logFilePath: string;
  entryCount: number;
  entries: DiagnosticEntry[];
  rawText: string;
}

export interface ScraperJobStatus {
  id: 'fast_catalog' | 'channels_directory' | 'webseries_directory' | 'poster_warmer';
  label: string;
  cadenceLabel: string;
  status: 'idle' | 'running' | 'ok' | 'degraded' | 'cooldown';
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  durationMs: number | null;
  itemsProcessed: number;
  consecutiveFailures: number;
  cooldownUntil: string | null;
  lastMessage: string;
}

export interface ScraperStatusResponse {
  jobs: ScraperJobStatus[];
  rateLimitInfo: string;
}

