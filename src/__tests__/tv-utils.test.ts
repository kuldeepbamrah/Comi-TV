import { describe, expect, it } from 'vitest';
import { matchesAlphabetFilter } from '../components/AlphabetFilterBar.tsx';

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
