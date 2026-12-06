import * as cheerio from 'cheerio';
import { curlRequest } from './fetcher.ts';
import {
  decodeJustfingramUrl,
  extractRedirectFormFromHtml,
  stripAdsAndTrackers,
} from './parsers/common.ts';
import { sanitizeHref, validatePublicHttpsUrl } from './security.ts';

export interface ResolvedStream {
  hlsUrl: string | null;
  mp4Url: string | null;
  embedUrl: string | null;
  blockedAdsCount: number;
}

export async function resolveMirrorChain(
  mirrorHref: string,
  mirrorId: string,
  sourceOrigin: string
): Promise<ResolvedStream> {
  let currentUrl = mirrorHref;
  let currentReferer = `${sourceOrigin}/`;
  let formBody: Record<string, string> = { id: mirrorId };
  let blockedAdsCount = 0;

  for (let hop = 0; hop < 4; hop += 1) {
    const res = await curlRequest(currentUrl, {
      referer: currentReferer,
      formBody,
      timeoutMs: 6500,
    });
    if (!res.ok || !res.html) {
      break;
    }

    const currentOrigin = new URL(currentUrl).origin;
    const $ = cheerio.load(res.html);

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

    blockedAdsCount += stripAdsAndTrackers($);

    if (playerIframeSrc) {
      const validIframe = await validatePublicHttpsUrl(playerIframeSrc);
      if (validIframe) {
        const playerRes = await curlRequest(validIframe.url.toString(), {
          referer: `${currentOrigin}/`,
          timeoutMs: 6500,
        });
        if (playerRes.ok && playerRes.html) {
          // 1a. Justfingram XOR + Base64 decoder
          if (playerIframeSrc.includes('justfingram.com') || playerIframeSrc.includes('play.php')) {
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
                hlsUrl: validHls ? validHls.url.toString() : null,
                mp4Url: validMp4 ? validMp4.url.toString() : null,
                embedUrl: null,
                blockedAdsCount,
              };
            }
          }

          // 1b. Generic direct .m3u8 / .mp4 extraction from any embed iframe HTML
          const directPatterns = [
            /(?:file|src|source|hlsUrl|videoUrl)\s*[:=]\s*["'](https:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?)["']/i,
            /<source[^>]+src=["'](https:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?)["']/i,
            /(https:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?)/i,
          ];
          for (const pattern of directPatterns) {
            const match = playerRes.html.match(pattern);
            if (match?.[1]) {
              const validStream = await validatePublicHttpsUrl(match[1]);
              if (validStream) {
                const str = validStream.url.toString();
                const isHls = /\.m3u8(\?|$)/i.test(str);
                return {
                  hlsUrl: isHls ? str : null,
                  mp4Url: isHls ? null : str,
                  embedUrl: null,
                  blockedAdsCount,
                };
              }
            }
          }
        }
      }

      return {
        hlsUrl: null,
        mp4Url: null,
        embedUrl: validIframe ? validIframe.url.toString() : null,
        blockedAdsCount,
      };
    }

    const directMediaMatch = res.html.match(
      /https:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?/i
    );
    if (directMediaMatch?.[0]) {
      const validDirect = await validatePublicHttpsUrl(directMediaMatch[0]);
      if (validDirect) {
        const str = validDirect.url.toString();
        const isHls = /\.m3u8(\?|$)/i.test(str);
        return {
          hlsUrl: isHls ? str : null,
          mp4Url: isHls ? null : str,
          embedUrl: null,
          blockedAdsCount,
        };
      }
    }

    const nextHop = extractRedirectFormFromHtml(res.html, currentOrigin);
    if (!nextHop) break;

    currentReferer = `${currentOrigin}/`;
    currentUrl = nextHop.nextUrl;
    formBody = nextHop.fields;
  }

  return { hlsUrl: null, mp4Url: null, embedUrl: null, blockedAdsCount };
}
