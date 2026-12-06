import { useCallback, useEffect, useState } from 'react';
import type { MediaItem } from '../types.ts';

const STORAGE_KEY = 'comitv_watch_history_v1';
const MAX_HISTORY_ITEMS = 16;

export interface WatchHistoryEntry {
  item: MediaItem;
  playedAt: string;
  positionSeconds?: number;
  durationSeconds?: number;
}

/**
 * Produces a stable key per show/movie/series so watching multiple episodes
 * of the same show updates one Continue Watching card instead of duplicating it.
 */
export function getSeriesKey(item: MediaItem): string {
  try {
    const u = new URL(item.url);
    const parts = u.pathname.split('/').filter(Boolean);
    // e.g. /Hindi-Serial/show/289174/Yeh-Rishta-Kya-Kehlata-Hai -> yeh-rishta-kya-kehlata-hai
    const showIdx = parts.findIndex((p) => p.toLowerCase() === 'show');
    if (showIdx !== -1 && parts[showIdx + 2]) {
      return `${u.hostname}:show:${parts[showIdx + 2].toLowerCase()}`;
    }
    // e.g. /Hindi-Serial/Yeh-Rishta-Kya-Kehlata-Hai -> yeh-rishta-kya-kehlata-hai
    if (parts.length >= 2 && /hindi-serial|web-series/i.test(parts[0])) {
      return `${u.hostname}:show:${parts[1].toLowerCase()}`;
    }
    return `${u.hostname}:${u.pathname.toLowerCase()}`;
  } catch {
    return item.title.split('—')[0].trim().toLowerCase() || item.url;
  }
}

export function deduplicateHistory(entries: WatchHistoryEntry[]): WatchHistoryEntry[] {
  const seen = new Set<string>();
  const result: WatchHistoryEntry[] = [];
  for (const entry of entries) {
    const key = getSeriesKey(entry.item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result.slice(0, MAX_HISTORY_ITEMS);
}

function readStoredHistory(): WatchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? deduplicateHistory(parsed as WatchHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function useWatchHistory() {
  const [history, setHistory] = useState<WatchHistoryEntry[]>(() => readStoredHistory());

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Ignore quota errors
    }
  }, [history]);

  const recordPlay = useCallback((item: MediaItem) => {
    setHistory((prev) => {
      const seriesKey = getSeriesKey(item);
      const existing = prev.find(
        (e) => e.item.url === item.url || getSeriesKey(e.item) === seriesKey
      );
      const nextEntry: WatchHistoryEntry = {
        item,
        playedAt: new Date().toISOString(),
        positionSeconds: existing?.item.url === item.url ? existing.positionSeconds : undefined,
        durationSeconds: existing?.item.url === item.url ? existing.durationSeconds : undefined,
      };
      const filtered = prev.filter(
        (e) => e.item.url !== item.url && getSeriesKey(e.item) !== seriesKey
      );
      return [nextEntry, ...filtered].slice(0, MAX_HISTORY_ITEMS);
    });
  }, []);

  const updateProgress = useCallback(
    (url: string, positionSeconds: number, durationSeconds: number) => {
      if (!Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds)) return;
      setHistory((prev) =>
        prev.map((entry) =>
          entry.item.url === url
            ? { ...entry, positionSeconds, durationSeconds, playedAt: new Date().toISOString() }
            : entry
        )
      );
    },
    []
  );

  const getSavedPosition = useCallback(
    (url: string): number => {
      const found = history.find((e) => e.item.url === url);
      if (!found?.positionSeconds || !found.durationSeconds) return 0;
      // Don't resume if already >95% finished
      if (found.positionSeconds / found.durationSeconds > 0.95) return 0;
      return found.positionSeconds;
    },
    [history]
  );

  const removeHistoryItem = useCallback((url: string) => {
    setHistory((prev) => prev.filter((e) => e.item.url !== url));
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
  }, []);

  return {
    history,
    recordPlay,
    updateProgress,
    getSavedPosition,
    removeHistoryItem,
    clearHistory,
  };
}
