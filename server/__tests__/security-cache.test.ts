import { describe, expect, it, vi } from 'vitest';
import { LruTtlCache } from '../cache.ts';
import { ALLOWED_SCRAPE_HOSTS } from '../config.ts';
import { isPrivateIpAddress, isSafeAllowedUrl, sanitizeHref } from '../security.ts';

describe('security helpers', () => {
  it('allows only allowlisted HTTPS URLs without credentials or custom ports', () => {
    expect(isSafeAllowedUrl('https://apnetv.xyz/Hindi-Serial/Anupamaa', ALLOWED_SCRAPE_HOSTS)).not.toBeNull();
    expect(isSafeAllowedUrl('http://apnetv.xyz/', ALLOWED_SCRAPE_HOSTS)).toBeNull();
    expect(isSafeAllowedUrl('https://evil.com/', ALLOWED_SCRAPE_HOSTS)).toBeNull();
    expect(isSafeAllowedUrl('https://apnetv.xyz:8443/', ALLOWED_SCRAPE_HOSTS)).toBeNull();
    expect(isSafeAllowedUrl('https://user:pass@apnetv.xyz/', ALLOWED_SCRAPE_HOSTS)).toBeNull();
  });

  it('sanitizes hrefs and blocks javascript:, data:, file:, and intent: URIs', () => {
    expect(sanitizeHref('/Hindi-Serial/Test', 'https://apnetv.xyz')).toBe('https://apnetv.xyz/Hindi-Serial/Test');
    expect(sanitizeHref('javascript:alert(1)', 'https://apnetv.xyz')).toBe('');
    expect(sanitizeHref('data:text/html,hi', 'https://apnetv.xyz')).toBe('');
    expect(sanitizeHref('file:///etc/passwd', 'https://apnetv.xyz')).toBe('');
    expect(sanitizeHref('intent://scan/#Intent;scheme=zxing;end', 'https://apnetv.xyz')).toBe('');
  });

  it('detects private and loopback IP addresses', () => {
    expect(isPrivateIpAddress('127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('10.0.0.5')).toBe(true);
    expect(isPrivateIpAddress('192.168.1.1')).toBe(true);
    expect(isPrivateIpAddress('172.16.0.1')).toBe(true);
    expect(isPrivateIpAddress('169.254.169.254')).toBe(true);
    expect(isPrivateIpAddress('::1')).toBe(true);
    expect(isPrivateIpAddress('1.1.1.1')).toBe(false);
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false);
  });
});

describe('LruTtlCache', () => {
  it('evicts least recently used entry when exceeding maxEntries', () => {
    const cache = new LruTtlCache<string>(2, 60_000);
    cache.set('a', '1');
    cache.set('b', '2');
    // Touch 'a' so 'b' becomes LRU
    expect(cache.get('a')).toBe('1');
    cache.set('c', '3');
    expect(cache.get('b')).toBeNull();
    expect(cache.get('a')).toBe('1');
    expect(cache.get('c')).toBe('3');
  });

  it('expires entries after TTL and sweeps them', () => {
    vi.useFakeTimers();
    const cache = new LruTtlCache<string>(10, 1000);
    cache.set('k', 'val');
    expect(cache.get('k')).toBe('val');
    vi.advanceTimersByTime(1500);
    expect(cache.sweepExpired()).toBe(1);
    expect(cache.get('k')).toBeNull();
    vi.useRealTimers();
  });
});
