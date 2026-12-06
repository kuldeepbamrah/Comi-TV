import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export function isSafeAllowedUrl(rawUrl: string, allowedHosts: Set<string>): URL | null {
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

export function sanitizeHref(rawHref: string | undefined, baseOrigin: string): string {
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

export function isPrivateIpAddress(ip: string): boolean {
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

export interface ValidatedPublicUrl {
  url: URL;
  resolvedIp: string | null;
}

/**
 * Validates that a URL is HTTPS, has no credentials/custom port, and resolves
 * exclusively to public IP addresses. Returns the resolved IP for pinning.
 */
export async function validatePublicHttpsUrl(rawUrl: string): Promise<ValidatedPublicUrl | null> {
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
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }

  if (isIP(host)) {
    return isPrivateIpAddress(host) ? null : { url: parsed, resolvedIp: host };
  }

  try {
    const records = await lookup(host, { all: true });
    if (!records || records.length === 0) return null;
    if (records.some((r) => isPrivateIpAddress(r.address))) {
      return null;
    }
    const ipv4 = records.find((r) => r.family === 4);
    return {
      url: parsed,
      resolvedIp: ipv4 ? ipv4.address : records[0].address,
    };
  } catch {
    return null;
  }
}
