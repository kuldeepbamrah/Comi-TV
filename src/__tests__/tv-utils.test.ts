import { describe, expect, it } from 'vitest';
import { matchesAlphabetFilter } from '../components/AlphabetFilterBar.tsx';
import { deduplicateHistory, getSeriesKey } from '../hooks/useWatchHistory.ts';
import type { MediaItem } from '../types.ts';

describe('matchesAlphabetFilter', () => {
  it('matches ALL for any title', () => {
    expect(matchesAlphabetFilter('Anupamaa', 'ALL')).toBe(true);
    expect(matchesAlphabetFilter('100 Days', 'ALL')).toBe(true);
  });

  it('matches # for numeric and non-A-Z titles', () => {
    expect(matchesAlphabetFilter('100 Days', '#')).toBe(true);
    expect(matchesAlphabetFilter('&TV Special', '#')).toBe(true);
    expect(matchesAlphabetFilter('Anupamaa', '#')).toBe(false);
  });

  it('matches uppercase A-Z letters case-insensitively', () => {
    expect(matchesAlphabetFilter('anupamaa', 'A')).toBe(true);
    expect(matchesAlphabetFilter('  mirzapur', 'M')).toBe(true);
    expect(matchesAlphabetFilter('Mirzapur', 'S')).toBe(false);
  });
});

describe('Continue Watching series deduplication', () => {
  it('maps different episodes of the same serial to the same series key', () => {
    const ep1: MediaItem = {
      id: '1',
      title: 'Anupamaa — 5th Dec',
      url: 'https://apnetv.xyz/Hindi-Serial/show/289100/Anupamaa',
      image: '',
      kind: 'episode',
      sourceDomain: 'apnetv.xyz',
    };
    const ep2: MediaItem = {
      id: '2',
      title: 'Anupamaa — 6th Dec',
      url: 'https://apnetv.xyz/Hindi-Serial/show/289200/Anupamaa',
      image: '',
      kind: 'episode',
      sourceDomain: 'apnetv.xyz',
    };
    const show: MediaItem = {
      id: '3',
      title: 'Anupamaa',
      url: 'https://apnetv.xyz/Hindi-Serial/Anupamaa',
      image: '',
      kind: 'serial',
      sourceDomain: 'apnetv.xyz',
    };
    expect(getSeriesKey(ep1)).toBe(getSeriesKey(ep2));
    expect(getSeriesKey(ep1)).toBe(getSeriesKey(show));

    const deduped = deduplicateHistory([
      { item: ep2, playedAt: '2026-12-06T11:00:00Z' },
      { item: ep1, playedAt: '2026-12-05T11:00:00Z' },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].item.id).toBe('2');
  });
});
