import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import {
  decodeJustfingramUrl,
  extractRedirectFormFromHtml,
  stripAdsAndTrackers,
} from '../parsers/common.ts';
import { parseApneTvHome } from '../parsers/apnetv.ts';
import { parseMovieApnePage } from '../parsers/movieapne.ts';
import { parseWatchApneWebSeries } from '../parsers/watchapne.ts';

describe('decodeJustfingramUrl', () => {
  it('decodes XOR + Base64 encoded stream URLs', () => {
    const original = 'https://cdn.justfingram.com/hls/sample/master.m3u8';
    const key = 'secretkey';
    let xored = '';
    for (let i = 0; i < original.length; i += 1) {
      xored += String.fromCharCode(original.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    const encoded = Buffer.from(xored, 'binary').toString('base64');
    expect(decodeJustfingramUrl(encoded, key)).toBe(original);
  });

  it('returns empty string for missing input', () => {
    expect(decodeJustfingramUrl('', 'k')).toBe('');
    expect(decodeJustfingramUrl('abc', '')).toBe('');
  });
});

describe('extractRedirectFormFromHtml', () => {
  it('extracts myRedirect target URL and hidden form fields', () => {
    const html = `
      <html>
        <script>
          myRedirect("https://apnetv.xyz/player/hop2", "id", "98765");
          var h = '<input type="hidden" name="channel" value="starplus1">';
        </script>
      </html>
    `;
    const result = extractRedirectFormFromHtml(html, 'https://apnetv.xyz');
    expect(result).toEqual({
      nextUrl: 'https://apnetv.xyz/player/hop2',
      fields: {
        id: '98765',
        channel: 'starplus1',
      },
    });
  });

  it('rejects javascript: redirect targets', () => {
    const html = `<script>myRedirect("javascript:alert(1)", "id", "1");</script>`;
    expect(extractRedirectFormFromHtml(html, 'https://apnetv.xyz')).toBeNull();
  });
});

describe('stripAdsAndTrackers', () => {
  it('removes ad containers, scripts, iframes, and inline event handlers', () => {
    const $ = cheerio.load(`
      <div>
        <script>evil()</script>
        <iframe src="https://ads.example.com"></iframe>
        <div class="ads_part">Ad</div>
        <a href="javascript:popunder()" onclick="track()">Watch</a>
      </div>
    `);
    const blocked = stripAdsAndTrackers($);
    expect(blocked).toBeGreaterThanOrEqual(5);
    expect($('script').length).toBe(0);
    expect($('iframe').length).toBe(0);
    expect($('.ads_part').length).toBe(0);
    expect($('a').attr('href')).toBe('#');
    expect($('a').attr('onclick')).toBeUndefined();
  });
});

describe('parseApneTvHome', () => {
  it('parses trending, channels, shows, and latest episodes', () => {
    const html = `
      <html>
        <body>
          <nav>
            <a href="https://apnetv.xyz/Channels/StarPlus">StarPlus</a>
          </nav>
          <div class="trendings">
            <div class="trend">
              <a class="anch" href="/Hindi-Serial/Anupamaa" title="Anupamaa">
                <figure style="background-image: url('https://apnetv.xyz/images/anupamaa.jpg')"></figure>
              </a>
            </div>
          </div>
          <section>
            <a href="/Channels/StarPlus"><h2>StarPlus</h2><img src="https://apnetv.xyz/images/starplus.png"></a>
            <ul class="carousel__content">
              <li class="carousel__item">
                <a href="/Hindi-Serial/Anupamaa" title="Anupamaa">
                  <figure style="background-image: url('https://apnetv.xyz/images/anupamaa.jpg')"></figure>
                  <h3>Anupamaa</h3>
                </a>
                <span class="total_episodes">1500 Episodes</span>
                <div class="carousel__description"><p>Today</p></div>
              </li>
            </ul>
          </section>
          <a href="/Hindi-Serial/show/123/Anupamaa"><strong>Anupamaa Ep 1500</strong></a>
        </body>
      </html>
    `;
    const res = parseApneTvHome(html);
    expect(res.trending).toHaveLength(1);
    expect(res.trending[0].title).toBe('Anupamaa');
    expect(res.channels).toHaveLength(1);
    expect(res.channels[0].slug).toBe('StarPlus');
    expect(res.shows).toHaveLength(1);
    expect(res.shows[0].channel).toBe('StarPlus');
    expect(res.shows[0].image).toContain('/api/image?url=');
    expect(res.latestEpisodes).toHaveLength(1);
    expect(res.latestEpisodes[0].kind).toBe('episode');
  });
});

describe('parseMovieApnePage', () => {
  it('parses movies, normalizes low quality tags, and includes A-Z index items', () => {
    const html = `
      <div id="movies_container">
        <div class="grid-thumb">
          <div class="item">
            <a href="/movie/Sample-Movie" title="Sample Movie (Low Quality)">
              <figure style="background-image: url('https://movieapne.cc/posters/sample.jpg')"></figure>
            </a>
            <div class="titlename">Sample Movie (Low Quality)</div>
          </div>
        </div>
      </div>
      <div class="serial_listing">
        <ul>
          <li><a href="https://movieapne.cc/movie/Archive-Film" title="Archive Film">Archive Film</a></li>
        </ul>
      </div>
    `;
    const res = parseMovieApnePage(html);
    expect(res.movies).toHaveLength(2);
    expect(res.movies[0].title).toBe('Sample Movie');
    expect(res.movies[0].category).toBe('CAM / Early Release');
    expect(res.movies[0].sourceDomain).toBe('movieapne.cc');
    expect(res.movies[1].title).toBe('Archive Film');
    expect(res.movies[1].category).toBe('Movie Index');
  });
});

describe('parseWatchApneWebSeries', () => {
  it('parses web series cards and A-Z index items', () => {
    const html = `
      <ul>
        <li class="serial-item">
          <a href="https://watchapne.biz/web-series/Mirzapur" title="Mirzapur">
            <figure style="background-image: url('https://watchapne.biz/img/mirzapur.jpg')"></figure>
            <h3>Mirzapur</h3>
          </a>
          <span class="total_episodes">3 Seasons</span>
        </li>
      </ul>
      <div class="serial_listing">
        <ul>
          <li><a href="https://watchapne.biz/web-series/Panchayat" title="Panchayat">Panchayat</a></li>
        </ul>
      </div>
    `;
    const res = parseWatchApneWebSeries(html);
    expect(res.webSeries).toHaveLength(2);
    expect(res.webSeries[0].title).toBe('Mirzapur');
    expect(res.webSeries[0].kind).toBe('web-series');
    expect(res.webSeries[0].episodeCount).toBe('3 Seasons');
    expect(res.webSeries[1].title).toBe('Panchayat');
  });
});
