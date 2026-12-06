import { useCallback, useEffect, useState } from 'react';
import type { MediaItem } from '../types.ts';

const STORAGE_KEY = 'comitv_watchlist_v1';
const MAX_WATCHLIST_ITEMS = 60;

function readStoredWatchlist(): MediaItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MediaItem[]) : [];
  } catch {
    return [];
  }
}

export function useWatchlist() {
  const [watchlist, setWatchlist] = useState<MediaItem[]>(() => readStoredWatchlist());

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(watchlist));
    } catch {
      // Ignore quota errors
    }
  }, [watchlist]);

  const isInWatchlist = useCallback(
    (url: string) => watchlist.some((item) => item.url === url),
    [watchlist]
  );

  const toggleWatchlist = useCallback((item: MediaItem) => {
    setWatchlist((prev) => {
      if (prev.some((existing) => existing.url === item.url)) {
        return prev.filter((existing) => existing.url !== item.url);
      }
      return [item, ...prev].slice(0, MAX_WATCHLIST_ITEMS);
    });
  }, []);

  const removeFromWatchlist = useCallback((url: string) => {
    setWatchlist((prev) => prev.filter((item) => item.url !== url));
  }, []);

  const clearWatchlist = useCallback(() => {
    setWatchlist([]);
  }, []);

  return {
    watchlist,
    isInWatchlist,
    toggleWatchlist,
    removeFromWatchlist,
    clearWatchlist,
  };
}
