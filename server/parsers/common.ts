import * as cheerio from 'cheerio';
import { ALLOWED_IMAGE_HOSTS } from '../config.ts';
import { isSafeAllowedUrl, sanitizeHref } from '../security.ts';

export function decodeJustfingramUrl(encoded: string, key: string): string {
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

export function extractRedirectFormFromHtml(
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

export function extractBgImage(styleAttr: string | undefined, baseOrigin: string): string {
  if (!styleAttr) return '';
  const match = styleAttr.match(/url\(['"]?([^'")]+)['"]?\)/i);
  if (!match?.[1]) return '';
  return sanitizeHref(match[1], baseOrigin);
}

export function toProxiedImage(rawImageUrl: string): string {
  if (!rawImageUrl) return '';
  const safe = isSafeAllowedUrl(rawImageUrl, ALLOWED_IMAGE_HOSTS);
  if (!safe) return '';
  return `/api/image?url=${encodeURIComponent(safe.toString())}`;
}

export function stripAdsAndTrackers($: cheerio.CheerioAPI): number {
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

export function makeStableId(prefix: string, url: string, title: string): string {
  const slug = (url || title)
    .replace(/^https?:\/\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 64);
  return `${prefix}-${slug}`;
}

export function inferChannelFromHeading(rawText: string): { name: string; slug: string } | null {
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
