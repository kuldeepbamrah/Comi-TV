import express from 'express';
import type { Request, Response } from 'express';
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import type {
  CatalogResponse,
  ChannelDetailResponse,
  ChannelSummary,
  DiagnosticEntry,
  DiagnosticsLogResponse,
  EpisodeEntry,
  HealthCheckStage,
  HealthReportResponse,
  MediaDetailResponse,
  MediaItem,
  MediaKind,
  PlayMirror,
  PlayResolveResponse,
  SourceHealth,
} from './src/types.ts';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOG_DIR = path.resolve(__dirname, 'logs');
const LOG_FILE = path.resolve(LOG_DIR, 'scraper-diagnostics.log');
const MAX_LOG_BYTES = 512 * 1024;

const PORT = Number(process.env.PORT) || 3000;
const CACHE_TTL_MS = 5 * 60 * 1000;

const ALLOWED_SCRAPE_HOSTS = new Set([
  'apnetv.xyz',
  'www.apnetv.xyz',
  'movieapne.cc',
  'www.movieapne.cc',
  'watchapne.biz',
  'www.watchapne.biz',
]);

const ALLOWED_IMAGE_HOSTS = new Set([
  'apnetv.xyz',
  'www.apnetv.xyz',
  'movieapne.cc',
  'www.movieapne.cc',
  'watchapne.biz',
  'www.watchapne.biz',
  'cdn.justfingram.com',
]);

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
let importedWebSeries: MediaItem[] = [];

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T): void {
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function collectHtmlDiagnostics(html: string): {
  selectorCounts: Record<string, number>;
  domHints: string[];
} {
  if (!html) {
    return { selectorCounts: {}, domHints: ['empty_html'] };
  }

  const $ = cheerio.load(html);
  const selectorsToCheck = [
    'ul.carousel__content',
    'li.carousel__item',
    'li.serial-item',
    '.grid-thumb .item',
    '.shows-box',
    '#oneclick-episode option',
    '.flash_link',
    '.serial-main-data',
    '#single_player iframe',
    'video',
  ];

  const selectorCounts: Record<string, number> = {};
  for (const sel of selectorsToCheck) {
    selectorCounts[sel] = $(sel).length;
  }

  const domHints: string[] = [];
  const pageTitle = $('title').text().replace(/\s+/g, ' ').trim();
  if (pageTitle) domHints.push(`title: ${pageTitle.slice(0, 80)}`);

  const classSet = new Set<string>();
  $('main section, main div[class], .mainContainer div[class], .content-block')
    .slice(0, 40)
    .each((_, el) => {
      const cls = ($(el).attr('class') || '').trim();
      if (cls && !/ads|timer|notify/i.test(cls)) {
        classSet.add(cls.split(/\s+/).slice(0, 3).join('.'));
      }
    });
  if (classSet.size > 0) {
    domHints.push(`classes: ${Array.from(classSet).slice(0, 12).join(', ')}`);
  }

  const redirectMatches = html.match(/myRedirect\([^)]+\)/gi);
  if (redirectMatches?.length) {
    domHints.push(`myRedirect_calls: ${redirectMatches.slice(0, 3).join(' | ').slice(0, 180)}`);
  }

  const decodeMatch = html.match(/var\s+k\s*=\s*["'][^"']+["']|decodeUrl\(/gi);
  if (decodeMatch?.length) {
    domHints.push(`player_decoder_tokens: ${decodeMatch.slice(0, 4).join(', ')}`);
  }

  const iframeSrcs = $('iframe[src]')
    .toArray()
    .map((el) => $(el).attr('src') || '')
    .filter((s) => s && !/reyeshehad|acscdn|doubleclick/i.test(s))
    .slice(0, 4);
  if (iframeSrcs.length > 0) {
    domHints.push(`iframes: ${iframeSrcs.join(', ').slice(0, 180)}`);
  }

  return { selectorCounts, domHints };
}

function recordDiagnostic(entry: Omit<DiagnosticEntry, 'timestamp'>): void {
  try {
    if (!LOG_FILE.startsWith(LOG_DIR + path.sep)) return;
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    if (fs.existsSync(LOG_FILE)) {
      const stat = fs.statSync(LOG_FILE);
      if (stat.size > MAX_LOG_BYTES) {
        const existing = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
        const kept = existing.slice(-80).join('\n') + '\n';
        fs.writeFileSync(LOG_FILE, kept, 'utf8');
      }
    }
    const fullEntry: DiagnosticEntry = {
      timestamp: new Date().toISOString(),
      ...entry,
    };
    fs.appendFileSync(LOG_FILE, JSON.stringify(fullEntry) + '\n', 'utf8');
  } catch {
    // Non-fatal logging failure
  }
}

function readDiagnosticEntries(): DiagnosticEntry[] {
  try {
    if (!LOG_FILE.startsWith(LOG_DIR + path.sep) || !fs.existsSync(LOG_FILE)) {
      return [];
    }
    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    const parsed: DiagnosticEntry[] = [];
    for (const line of lines.slice(-100)) {
      try {
        parsed.push(JSON.parse(line) as DiagnosticEntry);
      } catch {
        // Ignore malformed lines
      }
    }
    return parsed.reverse();
  } catch {
    return [];
  }
}

function isSafeAllowedUrl(rawUrl: string, allowedHosts: Set<string>): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) return null;
  return parsed;
}

function sanitizeHref(rawHref: string | undefined, baseOrigin: string): string {
  if (!rawHref) return '';
  const cleaned = rawHref.trim();
  if (!cleaned || cleaned.startsWith('javascript:') || cleaned.startsWith('data:')) {
    return '';
  }
  try {
    const resolved = new URL(cleaned, baseOrigin);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

function isPrivateIpAddress(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/i, '');
  if (normalized === '::1' || normalized === '::') return true;
  if (/^(fc|fd)[0-9a-f]{2}:/i.test(normalized) || /^fe80:/i.test(normalized)) {
    return true;
  }
  if (isIP(normalized) === 6) {
    return false;
  }
  const parts = normalized.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function validatePublicHttpsUrl(rawUrl: string): Promise<URL | null> {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return null;
  }

  if (isIP(host) !== 0) {
    return isPrivateIpAddress(host) ? null : parsed;
  }

  try {
    const resolved = await lookup(host, { all: true });
    if (resolved.length === 0) return null;
    if (resolved.some((entry) => isPrivateIpAddress(entry.address))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function curlRequest(
  targetUrl: string,
  options?: { referer?: string; formBody?: Record<string, string> }
): Promise<FetchHtmlResult> {
  const safeUrl = await validatePublicHttpsUrl(targetUrl);
  if (!safeUrl) {
    return { ok: false, statusCode: 400, html: '', error: 'Disallowed or private URL' };
  }

  const args = [
    '-sS',
    '-L',
    '--max-redirs',
    '3',
    '--max-time',
    '10',
    '--proto',
    '=https',
    '-w',
    '\n__HTTP_CODE__:%{http_code}',
    '-A',
    CHROME_UA,
    '-H',
    'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    '-H',
    'Accept-Language: en-US,en;q=0.9',
  ];

  if (options?.referer) {
    const safeReferer = await validatePublicHttpsUrl(options.referer);
    if (safeReferer) {
      args.push('-H', `Referer: ${safeReferer.toString()}`);
    }
  }

  if (options?.formBody) {
    const params = new URLSearchParams(options.formBody).toString();
    args.push('-X', 'POST', '-d', params);
  }

  args.push(safeUrl.toString());

  try {
    const { stdout } = await execFileAsync('curl', args, {
      maxBuffer: 4 * 1024 * 1024,
    });
    const markerIndex = stdout.lastIndexOf('\n__HTTP_CODE__:');
    if (markerIndex === -1) {
      return { ok: false, statusCode: 500, html: '', error: 'Unexpected upstream response' };
    }
    const html = stdout.slice(0, markerIndex);
    const codeStr = stdout.slice(markerIndex + '\n__HTTP_CODE__:'.length).trim();
    const statusCode = Number.parseInt(codeStr, 10) || 0;
    if (statusCode >= 400 || html.includes('<title>Just a moment...</title>')) {
      return { ok: false, statusCode: statusCode || 403, html, error: `HTTP ${statusCode}` };
    }
    return { ok: true, statusCode, html };
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      html: '',
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

function decodeJustfingramUrl(encoded: string, key: string): string {
  if (!encoded || !key) return '';
  try {
    const decoded = Buffer.from(encoded, 'base64').toString('binary');
    let out = '';
    for (let i = 0; i < decoded.length; i += 1) {
      out += String.fromCharCode(decoded.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return out.trim();
  } catch {
    return '';
  }
}

function extractRedirectFormFromHtml(
  html: string,
  baseOrigin: string
): { nextUrl: string; fields: Record<string, string> } | null {
  const redirectMatch =
    html.match(/myRedirect\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\)/i) ||
    html.match(/\$\.redirect\(\s*["']([^"']+)["']/i);
  if (!redirectMatch?.[1]) return null;

  const nextUrl = sanitizeHref(redirectMatch[1], baseOrigin);
  if (!nextUrl) return null;

  const fields: Record<string, string> = {};
  if (redirectMatch[2] && redirectMatch[3]) {
    fields[redirectMatch[2]] = redirectMatch[3];
  }

  const inputMatches = html.matchAll(
    /<input[^>]+name=["']([^"']+)["'][^>]+value=["']([^"']*)["']/gi
  );
  for (const m of inputMatches) {
    if (m[1] && m[2] !== undefined && !m[2].includes("' +")) {
      fields[m[1]] = m[2];
    }
  }

  // Also capture concatenated hidden input values inside JS strings like name="channel" value="starplus1"
  const jsHiddenMatches = html.matchAll(
    /name=["']([a-zA-Z0-9_-]+)["']\s+value=["']([a-zA-Z0-9_-]+)["']/gi
  );
  for (const m of jsHiddenMatches) {
    if (m[1] && m[2]) {
      fields[m[1]] = m[2];
    }
  }

  return { nextUrl, fields };
}

async function resolveMirrorChain(
  mirrorHref: string,
  mirrorId: string,
  sourceOrigin: string
): Promise<{
  hlsUrl: string | null;
  mp4Url: string | null;
  embedUrl: string | null;
  blockedAdsCount: number;
}> {
  let currentUrl = mirrorHref;
  let currentReferer = `${sourceOrigin}/`;
  let formBody: Record<string, string> = { id: mirrorId };
  let blockedAdsCount = 0;

  for (let hop = 0; hop < 4; hop += 1) {
    const res = await curlRequest(currentUrl, {
      referer: currentReferer,
      formBody,
    });
    if (!res.ok || !res.html) {
      break;
    }

    const currentOrigin = new URL(currentUrl).origin;
    const $ = cheerio.load(res.html);

    // 1. Check for player iframe (skip ad iframes)
    let playerIframeSrc = '';
    const primaryFrame = $('#single_player iframe[src]').first().attr('src');
    if (primaryFrame) {
      playerIframeSrc = sanitizeHref(primaryFrame, currentOrigin);
    } else {
      $('iframe[src]').each((_, el) => {
        if (playerIframeSrc) return;
        const idAttr = ($(el).attr('id') || '').toLowerCase();
        const src = sanitizeHref($(el).attr('src'), currentOrigin);
        if (!src || idAttr.includes('ad') || /reyeshehad|acscdn|doubleclick/i.test(src)) {
          return;
        }
        playerIframeSrc = src;
      });
    }

    // Count stripped ad scripts/iframes from this wrapper page
    blockedAdsCount += stripAdsAndTrackers($);

    if (playerIframeSrc) {
      if (playerIframeSrc.includes('justfingram.com') || playerIframeSrc.includes('play.php')) {
        const playerRes = await curlRequest(playerIframeSrc, {
          referer: `${currentOrigin}/`,
        });
        if (playerRes.ok && playerRes.html) {
          const keyMatch = playerRes.html.match(/var\s+k\s*=\s*["']([^"']+)["']/);
          const videoMatch = playerRes.html.match(
            /var\s+videoUrl\s*=\s*decodeUrl\(\s*["']([^"']+)["']\s*\)/
          );
          const mp4Match = playerRes.html.match(
            /var\s+mp4FallbackUrl\s*=\s*["']([^"']+)["']\s*\?\s*decodeUrl/
          );

          const key = keyMatch?.[1] || '';
          const rawHls = videoMatch?.[1] ? decodeJustfingramUrl(videoMatch[1], key) : '';
          const rawMp4 = mp4Match?.[1] ? decodeJustfingramUrl(mp4Match[1], key) : '';

          const validHls = rawHls ? await validatePublicHttpsUrl(rawHls) : null;
          const validMp4 = rawMp4 ? await validatePublicHttpsUrl(rawMp4) : null;

          if (validHls || validMp4) {
            return {
              hlsUrl: validHls ? validHls.toString() : null,
              mp4Url: validMp4 ? validMp4.toString() : null,
              embedUrl: null,
              blockedAdsCount,
            };
          }
        }
      }

      const validEmbed = await validatePublicHttpsUrl(playerIframeSrc);
      return {
        hlsUrl: null,
        mp4Url: null,
        embedUrl: validEmbed ? validEmbed.toString() : null,
        blockedAdsCount,
      };
    }

    // 2. Check for direct video/hls URLs in page HTML
    const directMediaMatch = res.html.match(
      /https:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?/i
    );
    if (directMediaMatch?.[0]) {
      const validDirect = await validatePublicHttpsUrl(directMediaMatch[0]);
      if (validDirect) {
        const isHls = /\.m3u8(\?|$)/i.test(validDirect.toString());
        return {
          hlsUrl: isHls ? validDirect.toString() : null,
          mp4Url: isHls ? null : validDirect.toString(),
          embedUrl: null,
          blockedAdsCount,
        };
      }
    }

    // 3. Follow next myRedirect JS POST hop
    const nextHop = extractRedirectFormFromHtml(res.html, currentOrigin);
    if (!nextHop) break;

    currentReferer = `${currentOrigin}/`;
    currentUrl = nextHop.nextUrl;
    formBody = nextHop.fields;
  }

  return { hlsUrl: null, mp4Url: null, embedUrl: null, blockedAdsCount };
}

function extractBgImage(styleAttr: string | undefined, baseOrigin: string): string {
  if (!styleAttr) return '';
  const match = styleAttr.match(/url\(['"]?([^'")]+)['"]?\)/i);
  if (!match?.[1]) return '';
  return sanitizeHref(match[1], baseOrigin);
}

function toProxiedImage(rawImageUrl: string): string {
  if (!rawImageUrl) return '';
  const safe = isSafeAllowedUrl(rawImageUrl, ALLOWED_IMAGE_HOSTS);
  if (!safe) return '';
  return `/api/image?url=${encodeURIComponent(safe.toString())}`;
}

function stripAdsAndTrackers($: cheerio.CheerioAPI): number {
  let blockedCount = 0;

  const adSelectors = [
    'script',
    'noscript',
    'iframe',
    'ins',
    '.ads_part',
    '.timer_ads1',
    '.ad-container',
    '.advertisement',
    '.sharethis-inline-share-buttons',
    '[id*="adTimer"]',
    '[id*="nextAd"]',
    '[class*="ad_block"]',
    '[class*="ads-"]',
    'a[href*="acscdn.com"]',
    'a[href*="cloudfront.net"]',
    'a[href*="doubleclick"]',
  ];

  for (const selector of adSelectors) {
    const matched = $(selector);
    if (matched.length > 0) {
      blockedCount += matched.length;
      matched.remove();
    }
  }

  // Strip inline event handlers that trigger popunders or click hijacks
  const eventAttrs = [
    'onclick',
    'onmousedown',
    'onmouseup',
    'oncontextmenu',
    'onload',
    'onerror',
    'onmouseover',
  ];

  $('*').each((_, el) => {
    const node = $(el);
    for (const attr of eventAttrs) {
      if (node.attr(attr) !== undefined) {
        node.removeAttr(attr);
        blockedCount += 1;
      }
    }
    const href = node.attr('href');
    if (href && (href.startsWith('javascript:') || href.includes('popunder'))) {
      node.attr('href', '#');
      blockedCount += 1;
    }
  });

  return blockedCount;
}

interface FetchHtmlResult {
  ok: boolean;
  statusCode: number;
  html: string;
  error?: string;
}

async function fetchHtmlSafely(targetUrl: string, referer?: string): Promise<FetchHtmlResult> {
  const safeUrl = isSafeAllowedUrl(targetUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) {
    return { ok: false, statusCode: 400, html: '', error: 'URL host not in allowlist' };
  }

  const args = [
    '-sS',
    '-L',
    '--max-time',
    '12',
    '--proto',
    '=https',
    '-w',
    '\n__HTTP_CODE__:%{http_code}',
    '-A',
    CHROME_UA,
    '-H',
    'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    '-H',
    'Accept-Language: en-US,en;q=0.9',
  ];

  if (referer && isSafeAllowedUrl(referer, ALLOWED_SCRAPE_HOSTS)) {
    args.push('-H', `Referer: ${referer}`);
  }

  args.push(safeUrl.toString());

  try {
    const { stdout } = await execFileAsync('curl', args, {
      maxBuffer: 8 * 1024 * 1024,
    });
    const markerIndex = stdout.lastIndexOf('\n__HTTP_CODE__:');
    if (markerIndex === -1) {
      return { ok: false, statusCode: 500, html: '', error: 'Unexpected response format' };
    }
    const html = stdout.slice(0, markerIndex);
    const codeStr = stdout.slice(markerIndex + '\n__HTTP_CODE__:'.length).trim();
    const statusCode = Number.parseInt(codeStr, 10) || 0;
    const isCfBlock =
      statusCode === 403 ||
      html.includes('<title>Just a moment...</title>') ||
      html.includes('<title>Website Unavailable</title>');

    if (statusCode >= 400 || isCfBlock) {
      return {
        ok: false,
        statusCode: statusCode || 403,
        html,
        error: isCfBlock
          ? `Blocked by Cloudflare protection (HTTP ${statusCode || 403})`
          : `Upstream returned HTTP ${statusCode}`,
      };
    }

    return { ok: true, statusCode, html };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return { ok: false, statusCode: 502, html: '', error: message };
  }
}

function makeStableId(prefix: string, url: string, title: string): string {
  const slug = (url || title)
    .replace(/^https?:\/\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 64);
  return `${prefix}-${slug}`;
}

function inferChannelFromHeading(rawText: string): { name: string; slug: string } | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  const knownChannels: Array<{ match: RegExp; name: string; slug: string }> = [
    { match: /sony[\s-]*tv/i, name: 'Sony TV', slug: 'Sony-TV' },
    { match: /star\s*plus/i, name: 'StarPlus', slug: 'StarPlus' },
    { match: /\bcolors\b/i, name: 'Colors', slug: 'Colors' },
    { match: /sab[\s-]*tv/i, name: 'Sab TV', slug: 'Sab-TV' },
    { match: /mtv[\s-]*hindi/i, name: 'MTV Hindi', slug: 'MTV-Hindi' },
    { match: /star[\s-]*bharat/i, name: 'Star Bharat', slug: 'Star-Bharat' },
    { match: /zee[\s-]*tv/i, name: 'Zee TV', slug: 'Zee-TV' },
    { match: /and\s*tv|&tv/i, name: '&TV', slug: 'AndTV' },
  ];
  for (const ch of knownChannels) {
    if (ch.match.test(text)) {
      return { name: ch.name, slug: ch.slug };
    }
  }
  return null;
}

function parseApneTvHome(html: string): {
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

  // Extract channel menu links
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

  // Extract shows grouped by channel carousels on the homepage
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

  // Extract latest episodes
  const latestEpisodes: MediaItem[] = [];
  const seenEpisodes = new Set<string>();

  $('a[href*="/Hindi-Serial/show/"]').each((_, el) => {
    const anchor = $(el);
    const href = sanitizeHref(anchor.attr('href'), baseOrigin);
    if (!href || seenEpisodes.has(href)) return;

    // Skip notification dropdown duplicates if image/card isn't in main body
    const parentNotify = anchor.closest('.notify-item');
    if (parentNotify.length > 0 && latestEpisodes.length >= 12) return;

    seenEpisodes.add(href);
    const rawImg =
      extractBgImage(anchor.find('figure').attr('style'), baseOrigin) ||
      extractBgImage(anchor.closest('li, div').find('figure').attr('style'), baseOrigin);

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
    latestEpisodes: latestEpisodes.slice(0, 24),
    webSeriesFromHome,
    blockedAdsCount,
  };
}

function parseMovieApnePage(html: string): {
  movies: MediaItem[];
  trendingMovies: MediaItem[];
  blockedAdsCount: number;
} {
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

  return { movies, trendingMovies, blockedAdsCount };
}

function parseWatchApneWebSeries(html: string): {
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

  return { webSeries, blockedAdsCount };
}

function parseSerialListInBlock(
  $: cheerio.CheerioAPI,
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

const app = express();
app.use(express.json({ limit: '4mb' }));

// Image proxy endpoint strictly allowlisted to known media poster domains
app.get('/api/image', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const safeUrl = isSafeAllowedUrl(rawUrl, ALLOWED_IMAGE_HOSTS);
  if (!safeUrl) {
    res.status(400).send('Invalid image URL');
    return;
  }

  try {
    const referer =
      safeUrl.hostname.includes('movieapne')
        ? 'https://movieapne.cc/'
        : safeUrl.hostname.includes('watchapne')
          ? 'https://watchapne.biz/'
          : 'https://apnetv.xyz/';

    const { stdout } = await execFileAsync(
      'curl',
      [
        '-sS',
        '-L',
        '--max-time',
        '10',
        '--proto',
        '=https',
        '-A',
        CHROME_UA,
        '-H',
        `Referer: ${referer}`,
        safeUrl.toString(),
      ],
      { encoding: 'buffer', maxBuffer: 6 * 1024 * 1024 }
    );

    const lower = safeUrl.pathname.toLowerCase();
    const contentType = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(stdout);
  } catch {
    res.status(502).send('Image unavailable');
  }
});

// Unified catalog endpoint (apnetv.xyz + movieapne.cc + watchapne.biz)
app.get('/api/catalog', async (req: Request, res: Response) => {
  const forceRefresh = req.query.refresh === '1';
  if (!forceRefresh) {
    const cached = getCached<CatalogResponse>('catalog');
    if (cached) {
      res.json(cached);
      return;
    }
  }

  const nowIso = new Date().toISOString();
  const [apneRes, movieRes, watchRes] = await Promise.all([
    fetchHtmlSafely('https://apnetv.xyz/'),
    fetchHtmlSafely('https://movieapne.cc/Movies', 'https://apnetv.xyz/'),
    fetchHtmlSafely('https://watchapne.biz/web-series', 'https://apnetv.xyz/'),
  ]);

  let trending: MediaItem[] = [];
  let trendingMovies: MediaItem[] = [];
  let channels: ChannelSummary[] = [];
  let shows: MediaItem[] = [];
  let latestEpisodes: MediaItem[] = [];
  let webSeries: MediaItem[] = [...importedWebSeries];
  let movies: MediaItem[] = [];

  const sources: SourceHealth[] = [];

  if (apneRes.ok) {
    const parsed = parseApneTvHome(apneRes.html);
    trending = parsed.trending;
    channels = parsed.channels;
    shows = parsed.shows;
    latestEpisodes = parsed.latestEpisodes;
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
      blockedAdsCount: parsed.blockedAdsCount,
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

  const payload: CatalogResponse = {
    featured,
    trending,
    trendingTv,
    trendingMovies: resolvedTrendingMovies,
    trendingWebSeries,
    channels,
    shows,
    latestEpisodes,
    movies,
    webSeries,
    sources,
    totalBlockedAds,
  };

  setCached('catalog', payload);
  res.json(payload);
});

// Channel detail endpoint (Current + Archive shows for a channel)
app.get('/api/channel', async (req: Request, res: Response) => {
  const slug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
  if (!slug || !/^[a-zA-Z0-9_-]{2,40}$/.test(slug)) {
    res.status(400).json({ error: 'Invalid channel slug' });
    return;
  }

  const cacheKey = `channel:${slug}`;
  const cached = getCached<ChannelDetailResponse>(cacheKey);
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
    setCached(cacheKey, payload);
    res.json(payload);
    return;
  }

  const payload: ChannelDetailResponse = {
    channel: { slug, name: channelName, url: channelUrl },
    currentShows,
    archiveShows,
    blockedAdsCount,
  };
  setCached(cacheKey, payload);
  res.json(payload);
});

// Movies category endpoint (All / Hindi / Punjabi / Regional / Old)
app.get('/api/movies', async (req: Request, res: Response) => {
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
  const cached = getCached<{ movies: MediaItem[]; blockedAdsCount: number }>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const result = await fetchHtmlSafely(targetUrl, 'https://movieapne.cc/Movies');
  if (!result.ok) {
    res.status(result.statusCode || 502).json({ error: result.error || 'Failed to load movies' });
    return;
  }

  const parsed = parseMovieApnePage(result.html);
  const payload = { movies: parsed.movies, blockedAdsCount: parsed.blockedAdsCount };
  setCached(cacheKey, payload);
  res.json(payload);
});

// Show / Movie details & episode list scraper
app.get('/api/details', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  const safeUrl = isSafeAllowedUrl(rawUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) {
    res.status(400).json({ error: 'Invalid or disallowed media URL' });
    return;
  }

  const cacheKey = `details:${safeUrl.toString()}`;
  const cached = getCached<MediaDetailResponse>(cacheKey);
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

  // Collect episode thumbnails & labels from .shows-box cards on the show page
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

  // Fallback episode link extraction if dropdown isn't present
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

  const payload: MediaDetailResponse = {
    title,
    url: safeUrl.toString(),
    image: toProxiedImage(rawImg),
    kind,
    synopsis,
    episodeCount: episodes.length > 0 ? `${episodes.length} Listed Episodes` : undefined,
    episodes: episodes.slice(0, 60),
    related: [],
    blockedAdsCount,
  };

  setCached(cacheKey, payload);
  res.json(payload);
});

// Play-link extractor: extracts mirrors from episode/movie page and resolves direct HLS/MP4 stream
app.get('/api/play', async (req: Request, res: Response) => {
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
  const cached = getCached<PlayResolveResponse>(cacheKey);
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

  // If user clicked Play on a serial overview page, follow its latest episode automatically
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

  // Try requested mirror first, then fall back cleanly to remaining mirrors if needed
  const orderedIndices = [
    ...(mirrorIdx < rawMirrors.length ? [mirrorIdx] : [0]),
    ...rawMirrors.map((m) => m.index).filter((i) => i !== mirrorIdx),
  ];

  let resolvedStream: {
    hlsUrl: string | null;
    mp4Url: string | null;
    embedUrl: string | null;
    blockedAdsCount: number;
  } = { hlsUrl: null, mp4Url: null, embedUrl: null, blockedAdsCount: 0 };
  let activeMirrorIndex = orderedIndices[0];

  for (const idx of orderedIndices) {
    const mirror = rawMirrors[idx];
    const attempt = await resolveMirrorChain(mirror.href, mirror.id, baseOrigin);
    blockedAdsCount += attempt.blockedAdsCount;
    if (attempt.hlsUrl || attempt.mp4Url || attempt.embedUrl) {
      resolvedStream = attempt;
      activeMirrorIndex = idx;
      break;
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

  setCached(cacheKey, payload);
  res.json(payload);
});

async function checkStreamHead(streamUrl: string): Promise<{ ok: boolean; status: number }> {
  const safe = await validatePublicHttpsUrl(streamUrl);
  if (!safe) return { ok: false, status: 400 };
  try {
    const { stdout } = await execFileAsync(
      'curl',
      ['-sS', '-I', '--max-time', '8', '--proto', '=https', '-w', '\n%{http_code}', '-A', CHROME_UA, safe.toString()],
      { maxBuffer: 512 * 1024 }
    );
    const lines = stdout.trim().split('\n');
    const code = Number.parseInt(lines[lines.length - 1] || '0', 10) || 0;
    return { ok: code === 200 || code === 206, status: code };
  } catch {
    return { ok: false, status: 502 };
  }
}

// Synthetic end-to-end health probe across all scraping & playback stages
app.get('/api/health', async (_req: Request, res: Response) => {
  const checkedAt = new Date().toISOString();
  const checks: HealthCheckStage[] = [];

  // 1. ApneTV Catalog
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

  // 2. MovieApne Catalog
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

  // 3. WatchApne Web Series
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

  // 4. Show Details + Episode Thumbnails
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

  // 5. Episode Play Link + Stream HEAD check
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

  // 6. Movie Play Link + Stream HEAD check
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

// Diagnostic log reader & clearer for debugging upstream website changes
app.get('/api/diagnostics/log', (_req: Request, res: Response) => {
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

app.delete('/api/diagnostics/log', (_req: Request, res: Response) => {
  try {
    if (LOG_FILE.startsWith(LOG_DIR + path.sep) && fs.existsSync(LOG_FILE)) {
      fs.writeFileSync(LOG_FILE, '', 'utf8');
    }
    res.json({ cleared: true });
  } catch {
    res.status(500).json({ error: 'Unable to clear log file' });
  }
});

// Manual HTML import for watchapne.biz when Cloudflare blocks datacenter IPs
app.post('/api/import-webseries-html', (req: Request, res: Response) => {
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

  importedWebSeries = parsed.webSeries;
  cache.delete('catalog');
  res.json({
    importedCount: parsed.webSeries.length,
    blockedAdsCount: parsed.blockedAdsCount,
    webSeries: parsed.webSeries,
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CoMi TV server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
