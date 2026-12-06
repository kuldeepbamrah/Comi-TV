import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { imageCache, type CachedImage } from './cache.ts';
import { ALLOWED_IMAGE_HOSTS, ALLOWED_SCRAPE_HOSTS, CHROME_UA, UPSTREAM_PROXY_URL } from './config.ts';
import { isSafeAllowedUrl, validatePublicHttpsUrl } from './security.ts';

const execFileAsync = promisify(execFile);
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Polite per-domain throttling & circuit breaker to prevent upstream IP blocks
const MIN_DOMAIN_GAP_MS = 450;
const CIRCUIT_COOLDOWN_MS = 30 * 60 * 1000;

const domainLastRequestAt = new Map<string, number>();
const domainQueueTail = new Map<string, Promise<void>>();
const domainFailures = new Map<string, number>();
const domainCooldownUntil = new Map<string, number>();

export function getDomainCooldownUntil(hostname: string): number | null {
  const until = domainCooldownUntil.get(hostname.toLowerCase());
  if (!until) return null;
  if (Date.now() > until) {
    domainCooldownUntil.delete(hostname.toLowerCase());
    domainFailures.delete(hostname.toLowerCase());
    return null;
  }
  return until;
}

function recordDomainOutcome(hostname: string, statusCode: number): void {
  const key = hostname.toLowerCase();
  if (statusCode === 403 || statusCode === 429) {
    const fails = (domainFailures.get(key) || 0) + 1;
    domainFailures.set(key, fails);
    if (fails >= 2) {
      domainCooldownUntil.set(key, Date.now() + CIRCUIT_COOLDOWN_MS);
    }
  } else if (statusCode >= 200 && statusCode < 400) {
    domainFailures.delete(key);
    domainCooldownUntil.delete(key);
  }
}

async function scheduleDomainSlot(hostname: string): Promise<void> {
  const key = hostname.toLowerCase();
  const prev = domainQueueTail.get(key) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  domainQueueTail.set(key, prev.then(() => next));

  await prev;
  try {
    const last = domainLastRequestAt.get(key) || 0;
    const waitMs = Math.max(0, last + MIN_DOMAIN_GAP_MS - Date.now());
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    domainLastRequestAt.set(key, Date.now());
  } finally {
    release();
  }
}

export interface FetchHtmlResult {
  ok: boolean;
  statusCode: number;
  html: string;
  error?: string;
}

function buildCurlResolveArgs(hostname: string, resolvedIp: string | null): string[] {
  if (!resolvedIp) return [];
  const formattedIp = resolvedIp.includes(':') ? `[${resolvedIp}]` : resolvedIp;
  return ['--resolve', `${hostname}:443:${formattedIp}`];
}

function detectCfOrError(statusCode: number, html: string): { ok: boolean; error?: string } {
  const isCfBlock =
    statusCode === 403 ||
    html.includes('<title>Just a moment...</title>') ||
    html.includes('<title>Website Unavailable</title>');

  if (statusCode >= 400 || isCfBlock) {
    return {
      ok: false,
      error: isCfBlock
        ? `Blocked by Cloudflare protection (HTTP ${statusCode || 403})`
        : `Upstream returned HTTP ${statusCode}`,
    };
  }
  return { ok: true };
}

export async function curlRequest(
  targetUrl: string,
  options?: { referer?: string; formBody?: Record<string, string>; timeoutMs?: number }
): Promise<FetchHtmlResult> {
  const validated = await validatePublicHttpsUrl(targetUrl);
  if (!validated) {
    return { ok: false, statusCode: 400, html: '', error: 'Disallowed or private URL' };
  }

  const timeoutMs = options?.timeoutMs ?? 8000;
  let safeRefererUrl: URL | null = null;
  if (options?.referer) {
    const refCheck = await validatePublicHttpsUrl(options.referer);
    if (refCheck) safeRefererUrl = refCheck.url;
  }

  const cooldownUntil = getDomainCooldownUntil(validated.url.hostname);
  if (cooldownUntil) {
    return {
      ok: false,
      statusCode: 429,
      html: '',
      error: `Domain cooldown active until ${new Date(cooldownUntil).toLocaleTimeString()}`,
    };
  }

  await scheduleDomainSlot(validated.url.hostname);

  if (!UPSTREAM_PROXY_URL) {
    try {
      const headers: Record<string, string> = {
        'User-Agent': CHROME_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (safeRefererUrl) {
        headers.Referer = safeRefererUrl.toString();
      }
      if (options?.formBody) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }

      const res = await fetch(validated.url.toString(), {
        method: options?.formBody ? 'POST' : 'GET',
        headers,
        body: options?.formBody ? new URLSearchParams(options.formBody).toString() : undefined,
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const html = await res.text();
      if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
        return { ok: false, statusCode: 413, html: '', error: 'Upstream response exceeded 2 MB limit' };
      }
      const check = detectCfOrError(res.status, html);
      if (check.ok) {
        recordDomainOutcome(validated.url.hostname, res.status);
        return { ok: true, statusCode: res.status, html };
      }
      if (res.status !== 403 && !html.includes('Just a moment')) {
        recordDomainOutcome(validated.url.hostname, res.status || 403);
        return { ok: false, statusCode: res.status || 403, html, error: `HTTP ${res.status}` };
      }
    } catch {
      // Fall through to curl fallback
    }
  }

  const args = [
    '-sS',
    '-L',
    '--max-redirs',
    '3',
    '--max-time',
    String(Math.ceil(timeoutMs / 1000)),
    '--proto',
    '=https',
    ...(UPSTREAM_PROXY_URL ? ['--proxy', UPSTREAM_PROXY_URL] : buildCurlResolveArgs(validated.url.hostname, validated.resolvedIp)),
    '-w',
    '\n__HTTP_CODE__:%{http_code}',
    '-A',
    CHROME_UA,
    '-H',
    'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    '-H',
    'Accept-Language: en-US,en;q=0.9',
  ];

  if (safeRefererUrl) {
    args.push('-H', `Referer: ${safeRefererUrl.toString()}`);
  }

  if (options?.formBody) {
    const params = new URLSearchParams(options.formBody).toString();
    args.push('-X', 'POST', '-d', params);
  }

  args.push(validated.url.toString());

  try {
    const { stdout } = await execFileAsync('curl', args, {
      maxBuffer: MAX_HTML_BYTES,
    });
    const markerIndex = stdout.lastIndexOf('\n__HTTP_CODE__:');
    if (markerIndex === -1) {
      return { ok: false, statusCode: 500, html: '', error: 'Unexpected upstream response' };
    }
    const html = stdout.slice(0, markerIndex);
    const codeStr = stdout.slice(markerIndex + '\n__HTTP_CODE__:'.length).trim();
    const statusCode = Number.parseInt(codeStr, 10) || 0;
    const check = detectCfOrError(statusCode, html);
    recordDomainOutcome(validated.url.hostname, statusCode || 403);
    if (!check.ok) {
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

export async function fetchHtmlSafely(
  targetUrl: string,
  referer?: string,
  options?: { bypassCooldown?: boolean }
): Promise<FetchHtmlResult> {
  const safeUrl = isSafeAllowedUrl(targetUrl, ALLOWED_SCRAPE_HOSTS);
  if (!safeUrl) {
    return { ok: false, statusCode: 400, html: '', error: 'URL host not in allowlist' };
  }

  if (!options?.bypassCooldown) {
    const cooldownUntil = getDomainCooldownUntil(safeUrl.hostname);
    if (cooldownUntil) {
      return {
        ok: false,
        statusCode: 429,
        html: '',
        error: `Domain cooldown active until ${new Date(cooldownUntil).toLocaleTimeString()}`,
      };
    }
  }

  await scheduleDomainSlot(safeUrl.hostname);

  const safeReferer = referer && isSafeAllowedUrl(referer, ALLOWED_SCRAPE_HOSTS) ? referer : undefined;
  const skipNativeFetch = Boolean(UPSTREAM_PROXY_URL) || safeUrl.hostname.includes('watchapne');

  if (!skipNativeFetch) {
    try {
      const headers: Record<string, string> = {
        'User-Agent': CHROME_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };
      if (safeReferer) headers.Referer = safeReferer;

      const res = await fetch(safeUrl.toString(), {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
      });
      const html = await res.text();
      if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
        return { ok: false, statusCode: 413, html: '', error: 'Upstream response exceeded 2 MB limit' };
      }
      const check = detectCfOrError(res.status, html);
      if (check.ok) {
        recordDomainOutcome(safeUrl.hostname, res.status);
        return { ok: true, statusCode: res.status, html };
      }
    } catch {
      // Fall through to curl fallback
    }
  }

  const validated = await validatePublicHttpsUrl(safeUrl.toString());
  const args = [
    '-sS',
    '-L',
    '--max-time',
    '12',
    '--proto',
    '=https',
    ...(UPSTREAM_PROXY_URL ? ['--proxy', UPSTREAM_PROXY_URL] : buildCurlResolveArgs(safeUrl.hostname, validated?.resolvedIp ?? null)),
    '-w',
    '\n__HTTP_CODE__:%{http_code}',
    '-A',
    CHROME_UA,
    '-H',
    'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    '-H',
    'Accept-Language: en-US,en;q=0.9',
    '-H',
    'Upgrade-Insecure-Requests: 1',
    '-H',
    'Sec-Fetch-Dest: document',
    '-H',
    'Sec-Fetch-Mode: navigate',
    '-H',
    'Sec-Fetch-Site: cross-site',
  ];

  if (safeReferer) {
    args.push('-H', `Referer: ${safeReferer}`);
  }

  args.push(safeUrl.toString());

  try {
    const { stdout } = await execFileAsync('curl', args, {
      maxBuffer: MAX_HTML_BYTES,
    });
    const markerIndex = stdout.lastIndexOf('\n__HTTP_CODE__:');
    if (markerIndex === -1) {
      return { ok: false, statusCode: 500, html: '', error: 'Unexpected response format' };
    }
    const html = stdout.slice(0, markerIndex);
    const codeStr = stdout.slice(markerIndex + '\n__HTTP_CODE__:'.length).trim();
    const statusCode = Number.parseInt(codeStr, 10) || 0;
    const check = detectCfOrError(statusCode, html);

    recordDomainOutcome(safeUrl.hostname, statusCode || 403);

    if (!check.ok) {
      return {
        ok: false,
        statusCode: statusCode || 403,
        html,
        error: check.error,
      };
    }

    return { ok: true, statusCode, html };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    return { ok: false, statusCode: 502, html: '', error: message };
  }
}

export async function fetchImageBuffer(rawUrl: string): Promise<CachedImage | null> {
  const safeUrl = isSafeAllowedUrl(rawUrl, ALLOWED_IMAGE_HOSTS);
  if (!safeUrl) return null;

  const cacheKey = safeUrl.toString();
  const cached = imageCache.get(cacheKey);
  if (cached) return cached;

  const referer = safeUrl.hostname.includes('movieapne')
    ? 'https://movieapne.cc/'
    : safeUrl.hostname.includes('watchapne')
      ? 'https://watchapne.biz/'
      : 'https://apnetv.xyz/';

  const lower = safeUrl.pathname.toLowerCase();
  const fallbackContentType = lower.endsWith('.png')
    ? 'image/png'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg';

  try {
    const res = await fetch(cacheKey, {
      headers: {
        'User-Agent': CHROME_UA,
        Referer: referer,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > 0 && arrayBuf.byteLength <= MAX_IMAGE_BYTES) {
        const result: CachedImage = {
          buffer: Buffer.from(arrayBuf),
          contentType: res.headers.get('content-type') || fallbackContentType,
        };
        if (result.buffer.byteLength <= 2 * 1024 * 1024) {
          imageCache.set(cacheKey, result);
        }
        return result;
      }
    }
  } catch {
    // Fall through to curl
  }

  try {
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
        cacheKey,
      ],
      { encoding: 'buffer', maxBuffer: MAX_IMAGE_BYTES }
    );
    if (stdout.byteLength > 0) {
      const result: CachedImage = {
        buffer: stdout,
        contentType: fallbackContentType,
      };
      if (result.buffer.byteLength <= 2 * 1024 * 1024) {
        imageCache.set(cacheKey, result);
      }
      return result;
    }
  } catch {
    // Image unavailable
  }

  return null;
}

export async function checkStreamHead(streamUrl: string): Promise<{ ok: boolean; status: number }> {
  const safe = await validatePublicHttpsUrl(streamUrl);
  if (!safe) return { ok: false, status: 400 };

  try {
    const res = await fetch(safe.url.toString(), {
      method: 'HEAD',
      headers: { 'User-Agent': CHROME_UA },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 200 || res.status === 206) {
      return { ok: true, status: res.status };
    }
  } catch {
    // Fall through to curl
  }

  try {
    const { stdout } = await execFileAsync(
      'curl',
      [
        '-sS',
        '-I',
        '--max-time',
        '8',
        '--proto',
        '=https',
        ...buildCurlResolveArgs(safe.url.hostname, safe.resolvedIp),
        '-w',
        '\n%{http_code}',
        '-A',
        CHROME_UA,
        safe.url.toString(),
      ],
      { maxBuffer: 512 * 1024 }
    );
    const lines = stdout.trim().split('\n');
    const code = Number.parseInt(lines[lines.length - 1] || '0', 10) || 0;
    return { ok: code === 200 || code === 206, status: code };
  } catch {
    return { ok: false, status: 502 };
  }
}
