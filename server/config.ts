import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const LOG_DIR = path.resolve(ROOT_DIR, 'logs');
export const LOG_FILE = path.resolve(LOG_DIR, 'scraper-diagnostics.log');
export const IMPORTED_WS_FILE = path.resolve(LOG_DIR, 'imported-webseries.json');
export const CATALOG_SNAPSHOT_FILE = path.resolve(LOG_DIR, 'catalog-snapshot.json');
export const CATALOG_SEED_FILE = path.resolve(ROOT_DIR, 'data', 'catalog-seed.json');
export const POSTER_CACHE_FILE = path.resolve(LOG_DIR, 'poster-cache.json');
export const MAX_LOG_BYTES = 512 * 1024;

export const PORT = Number(process.env.PORT) || 3000;
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CATALOG_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
export const IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;

export const ALLOWED_SCRAPE_HOSTS = new Set([
  'apnetv.xyz',
  'www.apnetv.xyz',
  'movieapne.cc',
  'www.movieapne.cc',
  'watchapne.biz',
  'www.watchapne.biz',
]);

export const ALLOWED_IMAGE_HOSTS = new Set([
  'apnetv.xyz',
  'www.apnetv.xyz',
  'movieapne.cc',
  'www.movieapne.cc',
  'watchapne.biz',
  'www.watchapne.biz',
  'cdn.justfingram.com',
]);

export const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function parseOptionalProxyUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export const UPSTREAM_PROXY_URL = parseOptionalProxyUrl(process.env.UPSTREAM_PROXY_URL);
export const API_AUTH_TOKEN = (process.env.API_AUTH_TOKEN || '').trim();
export const ALLOWED_CORS_ORIGINS = new Set(
  (process.env.ALLOWED_CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
