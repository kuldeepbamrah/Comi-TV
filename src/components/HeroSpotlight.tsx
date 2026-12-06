import { Bookmark, Check, Play, Sparkles } from 'lucide-react';
import { resolveMediaUrl } from '../lib/api.ts';
import type { MediaItem } from '../types.ts';

interface HeroSpotlightProps {
  item: MediaItem;
  inWatchlist: boolean;
  onSelect: (item: MediaItem) => void;
  onToggleWatchlist: (item: MediaItem) => void;
}

export function HeroSpotlight({
  item,
  inWatchlist,
  onSelect,
  onToggleWatchlist,
}: HeroSpotlightProps) {
  const metaParts = [
    item.channel || item.category || 'Featured',
    item.episodeCount,
    item.updatedAt,
  ].filter(Boolean);

  return (
    <section
      aria-label={`Featured: ${item.title}`}
      className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#11131C] shadow-2xl"
    >
      {item.image && (
        <img
          src={resolveMediaUrl(item.image)}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-20 blur-2xl"
        />
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090A0F] via-[#090A0F]/85 to-[#090A0F]/40"
      />

      <div className="relative z-10 flex flex-col items-start justify-between gap-6 p-6 sm:flex-row sm:items-center sm:p-8 lg:p-10">
        <div className="max-w-2xl space-y-4">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-zinc-200">
            <Sparkles className="h-3.5 w-3.5 text-[#E50914]" aria-hidden="true" />
            <span>Featured Spotlight</span>
            {metaParts.length > 0 && (
              <span className="text-zinc-400">· {metaParts.join(' · ')}</span>
            )}
          </div>

          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-4xl">
            {item.title}
          </h1>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => onSelect(item)}
              className="tv-focusable inline-flex items-center gap-2 rounded-xl bg-[#E50914] px-6 py-3 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-[#F42432]"
            >
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
              <span>{item.kind === 'movie' ? 'Watch Movie' : 'Watch Now'}</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleWatchlist(item)}
              className={`tv-focusable inline-flex items-center gap-2 rounded-xl border px-5 py-3 text-sm font-semibold transition-colors ${
                inWatchlist
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'border-white/15 bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              {inWatchlist ? (
                <Check className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Bookmark className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{inWatchlist ? 'In My List' : '+ My List'}</span>
            </button>
          </div>
        </div>

        {item.image && (
          <div className="hidden aspect-[3/4] w-40 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-[#13151E] shadow-2xl sm:block lg:w-44">
            <img
              src={resolveMediaUrl(item.image)}
              alt={item.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-contain"
            />
          </div>
        )}
      </div>
    </section>
  );
}
