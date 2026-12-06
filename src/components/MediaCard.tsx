import { useState } from 'react';
import { Film, Play, Tv, X } from 'lucide-react';
import { resolveMediaUrl } from '../lib/api.ts';
import type { MediaItem } from '../types.ts';

interface MediaCardProps {
  item: MediaItem;
  onSelect: (item: MediaItem) => void;
  onRemove?: () => void;
  progressPercent?: number;
  variant?: 'poster' | 'landscape';
}

export function MediaCard({
  item,
  onSelect,
  onRemove,
  progressPercent,
  variant = 'poster',
}: MediaCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const aspectClass = variant === 'landscape' ? 'aspect-video' : 'aspect-[3/4]';
  const FallbackIcon = item.kind === 'movie' ? Film : item.kind === 'episode' ? Play : Tv;

  const subtitleParts: string[] = [];
  if (item.channel) subtitleParts.push(item.channel);
  else if (item.category) subtitleParts.push(item.category);
  if (item.episodeCount) subtitleParts.push(item.episodeCount);
  else if (item.updatedAt) subtitleParts.push(item.updatedAt);

  const badge = (() => {
    if (item.category === 'CAM / Early Release') {
      return {
        label: 'CAM · Low Quality',
        className: 'border-amber-400/40 bg-amber-500/20 text-amber-200',
      };
    }
    if (item.category === 'HD Movie' || item.category === 'Trending Movie') {
      return {
        label: 'HD',
        className: 'border-emerald-400/30 bg-emerald-500/20 text-emerald-200',
      };
    }
    if (item.category === 'Archive Show') {
      return {
        label: 'Archive',
        className: 'border-zinc-400/30 bg-zinc-800/80 text-zinc-300',
      };
    }
    if (item.kind === 'episode') {
      return {
        label: 'NEW',
        className: 'border-red-400/40 bg-[#E50914]/90 text-white',
      };
    }
    return null;
  })();

  return (
    <div className="group relative w-full">
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`Remove ${item.title}`}
          title="Remove"
          className="tv-focusable absolute right-2 top-2 z-20 flex h-7 w-7 items-center justify-center rounded-full border border-white/20 bg-black/80 text-zinc-200 opacity-90 transition-colors hover:bg-[#E50914] hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="tv-focusable relative flex w-full flex-col overflow-hidden rounded-xl bg-[#13151E] border border-white/[0.08] text-left transition-all duration-150 ease-out"
      >
      <div className={`relative w-full overflow-hidden bg-[#191C28] ${aspectClass}`}>
        {badge && (
          <span
            className={`pointer-events-none absolute left-2.5 top-2.5 z-10 rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wide backdrop-blur-sm ${badge.className}`}
          >
            {badge.label}
          </span>
        )}
        {item.image && !imgFailed ? (
          <img
            src={resolveMediaUrl(item.image)}
            alt={item.title}
            loading="eager"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="tv-focus-zoom h-full w-full bg-[#13151E] object-contain transition-transform duration-200 ease-out"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#1C1F2E] via-[#13151E] to-[#0D0E14] p-4 text-center">
            <FallbackIcon className="h-8 w-8 text-zinc-500" aria-hidden="true" />
            <span className="line-clamp-2 text-xs font-medium text-zinc-400">
              {item.title}
            </span>
          </div>
        )}

        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090A0F]/90 via-transparent to-transparent opacity-80"
          aria-hidden="true"
        />

        <div className="tv-focus-reveal pointer-events-none absolute bottom-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-black/75 text-white opacity-0 transition-opacity duration-150">
          <Play className="h-4 w-4 fill-current" aria-hidden="true" />
        </div>

        {typeof progressPercent === 'number' && progressPercent > 0 && (
          <div
            aria-label={`${Math.round(progressPercent)}% watched`}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/20"
          >
            <div
              className="h-full bg-[#E50914]"
              style={{ width: `${Math.min(100, Math.max(4, progressPercent))}%` }}
            />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1 p-3.5">
        <h3 className="line-clamp-1 font-display text-sm font-semibold tracking-tight text-zinc-100">
          {item.title}
        </h3>
        {subtitleParts.length > 0 && (
          <p className="line-clamp-1 text-xs text-zinc-400 tabular-nums">
            {subtitleParts.join(' · ')}
          </p>
        )}
      </div>
      </button>
    </div>
  );
}
