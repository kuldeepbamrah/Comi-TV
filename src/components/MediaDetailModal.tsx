import { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  Play,
  Tv,
  X,
} from 'lucide-react';
import { apiUrl, resolveMediaUrl } from '../lib/api.ts';
import type { EpisodeEntry, MediaDetailResponse, MediaItem } from '../types.ts';

interface MediaDetailModalProps {
  item: MediaItem;
  inWatchlist?: boolean;
  onToggleWatchlist?: (item: MediaItem) => void;
  onPlay: (
    url: string,
    title: string,
    episodes?: EpisodeEntry[],
    activeEpisodeIndex?: number
  ) => void;
  onClose: () => void;
}

export function MediaDetailModal({
  item,
  inWatchlist = false,
  onToggleWatchlist,
  onPlay,
  onClose,
}: MediaDetailModalProps) {
  const [details, setDetails] = useState<MediaDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const episodeRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    if (item.kind === 'episode') {
      setDetails({
        title: item.title,
        url: item.url,
        image: item.image,
        kind: 'episode',
        episodes: [
          {
            id: item.id,
            title: item.title,
            dateLabel: 'Latest Episode',
            image: item.image || undefined,
            url: item.url,
          },
        ],
        related: [],
        blockedAdsCount: 0,
      });
      setLoading(false);
      return;
    }

    fetch(apiUrl(`/api/details?url=${encodeURIComponent(item.url)}`))
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Failed to load details (${res.status})`);
        }
        return res.json() as Promise<MediaDetailResponse>;
      })
      .then((data) => {
        if (!cancelled) {
          setDetails(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to fetch details');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [item]);

  const displayImage = resolveMediaUrl(item.image || details?.image || '');
  const displayTitle = details?.title || item.title;
  const metaParts = [
    item.channel || item.category || (item.kind === 'movie' ? 'Movie' : 'Serial'),
    details?.episodeCount || item.episodeCount,
    item.sourceDomain,
  ].filter(Boolean);

  const primaryEpisode = details?.episodes[0];
  const canPlayDirect =
    item.kind === 'movie' || item.kind === 'episode' || Boolean(primaryEpisode);

  const handlePrimaryPlay = () => {
    if (primaryEpisode && details) {
      onPlay(primaryEpisode.url, primaryEpisode.title, details.episodes, 0);
    } else {
      onPlay(item.url, displayTitle);
    }
  };

  const scrollEpisodes = (dir: -1 | 1) => {
    const el = episodeRowRef.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(el.clientWidth * 0.75, 280),
      behavior: 'smooth',
    });
  };

  return (
    <div
      data-tv-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#11131B] shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close details"
          className="tv-focusable absolute right-4 top-4 z-30 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/75 text-zinc-100 transition-colors hover:bg-white hover:text-black"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="flex flex-col overflow-y-auto">
          {/* Top Show / Movie Overview Split */}
          <div className="grid grid-cols-1 md:grid-cols-[240px_1fr]">
            <div className="relative aspect-[3/4] w-full bg-[#191C28] md:aspect-auto md:min-h-[300px]">
              {displayImage ? (
                <img
                  src={displayImage}
                  alt={displayTitle}
                  referrerPolicy="no-referrer"
                  className="h-full w-full bg-[#13151E] object-contain"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  {item.kind === 'movie' ? (
                    <Film className="h-14 w-14 text-zinc-600" aria-hidden="true" />
                  ) : (
                    <Tv className="h-14 w-14 text-zinc-600" aria-hidden="true" />
                  )}
                </div>
              )}
              <div
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#11131B] via-transparent to-transparent md:bg-gradient-to-r md:from-transparent md:to-[#11131B]/60"
                aria-hidden="true"
              />
            </div>

            <div className="flex flex-col justify-center gap-5 p-6 sm:p-8">
              <div className="space-y-2 pr-8">
                <p className="text-xs font-medium text-zinc-400 tabular-nums">
                  {metaParts.join(' · ')}
                </p>
                <h2 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                  {displayTitle}
                </h2>
                {details?.synopsis && (
                  <p className="line-clamp-4 text-sm leading-relaxed text-zinc-300">
                    {details.synopsis}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {canPlayDirect && (
                  <button
                    type="button"
                    autoFocus
                    onClick={handlePrimaryPlay}
                    className="tv-focusable inline-flex items-center gap-2.5 rounded-lg bg-[#E50914] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#F42432] whitespace-nowrap shrink-0"
                  >
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    <span>
                      {primaryEpisode
                        ? primaryEpisode.episodeName
                          ? `Play Latest (${primaryEpisode.episodeName})`
                          : `Play Latest (${primaryEpisode.dateLabel})`
                        : item.kind === 'movie'
                          ? 'Play Movie'
                          : 'Play Now'}
                    </span>
                  </button>
                )}
                {onToggleWatchlist && (
                  <button
                    type="button"
                    onClick={() =>
                      onToggleWatchlist({
                        ...item,
                        title: displayTitle,
                        image: displayImage,
                      })
                    }
                    className={`tv-focusable inline-flex items-center gap-2 rounded-lg border px-5 py-3 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      inWatchlist
                        ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                        : 'border-white/15 bg-white/5 text-zinc-100 hover:bg-white/15'
                    }`}
                  >
                    {inWatchlist ? (
                      <Check className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Bookmark className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{inWatchlist ? 'In My List' : '+ My List'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Bottom Episode Card Carousel */}
          <div className="border-t border-white/10 bg-[#0D0F16] p-6 sm:px-8 sm:py-6">
            {loading ? (
              <div className="flex items-center gap-3 py-6 text-sm text-zinc-400">
                <Loader2 className="h-5 w-5 animate-spin text-zinc-300" aria-hidden="true" />
                <span>Loading episodes &amp; thumbnails...</span>
              </div>
            ) : error ? (
              <div className="flex flex-col items-start justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 p-4 sm:flex-row sm:items-center">
                <p className="text-sm text-red-200">{error}</p>
                <button
                  type="button"
                  onClick={() => onPlay(item.url, displayTitle)}
                  className="tv-focusable inline-flex items-center gap-2 rounded-lg bg-[#E50914] px-4 py-2 text-xs font-semibold text-white hover:bg-[#F42432] shrink-0"
                >
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  <span>Try Playing Direct URL</span>
                </button>
              </div>
            ) : details && details.episodes.length > 0 ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h3 className="font-display text-base font-semibold text-zinc-100">
                      Episodes
                    </h3>
                    <p className="text-xs text-zinc-400 tabular-nums">
                      {details.episodes.length} episodes available · Select a card to play
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Scroll episodes left"
                      onClick={() => scrollEpisodes(-1)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#171A25] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label="Scroll episodes right"
                      onClick={() => scrollEpisodes(1)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-[#171A25] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div
                  ref={episodeRowRef}
                  data-tv-carousel="true"
                  className="no-scrollbar -mx-4 flex gap-4 overflow-x-auto px-4 py-4 scroll-smooth"
                >
                  {details.episodes.map((ep, idx) => {
                    const cardThumb = resolveMediaUrl(ep.image || displayImage);
                    const primaryText = ep.episodeName || ep.dateLabel;
                    const secondaryText = ep.episodeName
                      ? ep.dateLabel
                      : displayTitle;

                    return (
                      <button
                        key={ep.id}
                        type="button"
                        onClick={() =>
                          onPlay(ep.url, ep.title, details.episodes, idx)
                        }
                        className="tv-focusable group flex w-[220px] shrink-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#161924] text-left transition-all duration-150 ease-out sm:w-[240px]"
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-[#1D2030]">
                          {cardThumb ? (
                            <img
                              src={cardThumb}
                              alt={ep.title}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="tv-focus-zoom h-full w-full object-cover transition-transform duration-200"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1C1F2E] to-[#11131B]">
                              <Tv className="h-7 w-7 text-zinc-500" aria-hidden="true" />
                            </div>
                          )}

                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent"
                          />

                          <div className="tv-focus-reveal pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-150">
                            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#E50914] text-white shadow-lg">
                              <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-col gap-0.5 p-3">
                          <span className="line-clamp-1 font-display text-sm font-semibold text-zinc-100">
                            {primaryText}
                          </span>
                          <span className="line-clamp-1 text-xs text-zinc-400 tabular-nums">
                            {secondaryText}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="py-2 text-xs text-zinc-400">
                {item.kind === 'movie'
                  ? 'Ready to stream — click Play Movie above to start playback.'
                  : 'No playable episodes are currently listed upstream for this title.'}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
