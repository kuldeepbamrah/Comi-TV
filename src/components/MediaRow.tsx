import { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { MediaItem } from '../types.ts';
import { MediaCard } from './MediaCard.tsx';

interface MediaRowProps {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  onRemoveItem?: (item: MediaItem) => void;
  onClearAll?: () => void;
  progressByUrl?: Record<string, number>;
  onViewAll?: () => void;
  variant?: 'poster' | 'landscape';
}

export function MediaRow({
  title,
  subtitle,
  items,
  onSelect,
  onRemoveItem,
  onClearAll,
  progressByUrl,
  onViewAll,
  variant = 'poster',
}: MediaRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  if (items.length === 0) return null;

  const scrollByAmount = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(el.clientWidth * 0.75, 360), behavior: 'smooth' });
  };

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-display text-xl font-semibold tracking-tight text-zinc-50 sm:text-2xl">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-0.5 text-sm text-zinc-400 tabular-nums">{subtitle}</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onClearAll && (
            <button
              type="button"
              data-tv-utility="true"
              onClick={onClearAll}
              className="tv-focusable rounded-lg border border-white/10 bg-[#13151E] px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-200 whitespace-nowrap shrink-0"
            >
              Clear All
            </button>
          )}
          {onViewAll && (
            <button
              type="button"
              data-tv-utility="true"
              onClick={onViewAll}
              className="tv-focusable rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
            >
              Browse All
            </button>
          )}
          <button
            type="button"
            aria-label={`Scroll ${title} left`}
            onClick={() => scrollByAmount(-1)}
            className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#13151E] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Scroll ${title} right`}
            onClick={() => scrollByAmount(1)}
            className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#13151E] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        data-tv-carousel="true"
        className="no-scrollbar -mx-4 flex gap-4 overflow-x-auto px-4 py-4 scroll-smooth"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={
              variant === 'landscape'
                ? 'w-[260px] shrink-0 sm:w-[290px]'
                : 'w-[168px] shrink-0 sm:w-[196px] lg:w-[210px]'
            }
          >
            <MediaCard
              item={item}
              onSelect={onSelect}
              onRemove={onRemoveItem ? () => onRemoveItem(item) : undefined}
              progressPercent={progressByUrl?.[item.url]}
              variant={variant}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
