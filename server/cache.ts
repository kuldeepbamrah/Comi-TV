import { CACHE_TTL_MS, IMAGE_CACHE_TTL_MS } from './config.ts';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

/**
 * Bounded LRU + TTL in-memory cache to prevent unbounded memory growth.
 */
export class LruTtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;

  constructor(maxEntries = 250, defaultTtlMs = CACHE_TTL_MS) {
    this.maxEntries = maxEntries;
    this.defaultTtlMs = defaultTtlMs;
  }

  get<V = T>(key: string): V | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // Refresh recency for LRU
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.data as unknown as V;
  }

  set<V = T>(key: string, data: V, ttlMs = this.defaultTtlMs): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      this.sweepExpired();
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
      }
    }
    this.store.set(key, {
      data: data as unknown as T,
      expiresAt: Date.now() + ttlMs,
    });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export interface CachedImage {
  buffer: Buffer;
  contentType: string;
}

export const apiCache = new LruTtlCache<unknown>(250, CACHE_TTL_MS);
export const imageCache = new LruTtlCache<CachedImage>(150, IMAGE_CACHE_TTL_MS);
