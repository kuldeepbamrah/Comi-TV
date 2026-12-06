# CoMi TV `/api/*` JSON Contract

All endpoints are served under `/api` and return JSON (except `/api/image`, which streams proxied image bytes).

## Endpoints

### `GET /api/catalog`
Returns the unified media catalog (`CatalogResponse`).
- **Query:** `refresh=1` (optional) — bypasses cache and forces an immediate scrape.
- **Behavior:** Uses stale-while-revalidate with `logs/catalog-snapshot.json` and a 10-minute background refresh loop.

### `GET /api/channel?slug=<ChannelSlug>`
Returns `ChannelDetailResponse` (`channel`, `currentShows`, `archiveShows`, `blockedAdsCount`) for an ApneTV channel slug (e.g. `StarPlus`, `Zee-TV`, `Colors`).

### `GET /api/movies?lang=<all|hindi|punjabi|regional|old>`
Returns `{ movies: MediaItem[], blockedAdsCount: number }`.

### `GET /api/details?url=<EncodedMediaUrl>`
Returns `MediaDetailResponse` (`title`, `url`, `image`, `kind`, `synopsis`, `episodeCount`, `episodes`, `related`, `blockedAdsCount`).
Only allowlisted HTTPS URLs (`apnetv.xyz`, `movieapne.cc`, `watchapne.biz`) are accepted.

### `GET /api/play?url=<EncodedEpisodeOrMovieUrl>&mirror=<Index>`
Resolves ad-free video streams (`PlayResolveResponse`: `hlsUrl`, `mp4Url`, `embedUrl`, `mirrors`, `activeMirrorIndex`, `posterUrl`, `blockedAdsCount`).
Prioritizes direct `.m3u8` / `.mp4` extraction over `embedUrl` and races fallback mirrors in parallel.

### `POST /api/posters`
Batch-resolves missing poster URLs for up to 24 allowlisted URLs at once.
- **Body:** `{ "urls": ["https://..."] }`
- **Response:** `{ "posters": { "<url>": "/api/image?url=..." } }`

### `GET /api/image?url=<EncodedImageUrl>`
Proxies poster images from `ALLOWED_IMAGE_HOSTS` with upstream `Referer` headers and a 5 MB size cap.

### `GET /api/health`
Runs synthetic end-to-end checks across catalog, details, and stream HEAD verification (`HealthReportResponse`).

### `GET /api/diagnostics/log` & `DELETE /api/diagnostics/log`
Reads or clears `logs/scraper-diagnostics.log`.

### `POST /api/import-webseries-html`
Accepts `{ "html": "..." }` from `watchapne.biz/web-series` as a manual fallback when running on datacenter IPs blocked by Cloudflare.
