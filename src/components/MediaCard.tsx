import { useState } from 'react';
import { Film, Play, Tv } from 'lucide-react';
import type { MediaItem } from '../types.ts';

interface MediaCardProps {
  item: MediaItem;
  onSelect: (item: MediaItem) => void;
  variant?: 'poster' | 'landscape';
}

export function MediaCard({ item, onSelect, variant = 'poster' }: MediaCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const aspectClass = variant === 'landscape' ? 'aspect-video' : 'aspect-[3/4]';
  const FallbackIcon = item.kind === 'movie' ? Film : item.kind === 'episode' ? Play : Tv;

  const subtitleParts: string[] = [];
  if (item.channel) subtitleParts.push(item.channel);
  else if (item.category) subtitleParts.push(item.category);
  if (item.episodeCount) subtitleParts.push(item.episodeCount);
  else if (item.updatedAt) subtitleParts.push(item.updatedAt);

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="tv-focusable group relative flex w-full flex-col overflow-hidden rounded-xl bg-[#13151E] border border-white/[0.08] text-left transition-all duration-150 ease-out"
    >
      <div className={`relative w-full overflow-hidden bg-[#191C28] ${aspectClass}`}>
        {item.image && !imgFailed ? (
          <img
            src={item.image}
            alt={item.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="tv-focus-zoom h-full w-full object-cover transition-transform duration-200 ease-out"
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
  );
}
