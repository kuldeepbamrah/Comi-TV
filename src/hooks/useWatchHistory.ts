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

function readStoredHistory(): WatchHistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WatchHistoryEntry[]) : [];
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
      const existing = prev.find((e) => e.item.url === item.url);
      const nextEntry: WatchHistoryEntry = {
        item,
        playedAt: new Date().toISOString(),
        positionSeconds: existing?.positionSeconds,
        durationSeconds: existing?.durationSeconds,
      };
      const filtered = prev.filter((e) => e.item.url !== item.url);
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
