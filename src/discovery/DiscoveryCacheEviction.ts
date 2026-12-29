/**
 * Keeps the discovery success and failure caches from growing without end. The
 * work is in Rust: `neat-ai/src/discovery/cache_eviction.rs`.
 *
 * @module DiscoveryCacheEviction
 */

import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** What a cache holds after it was pruned. */
export interface CacheStatistics {
  /** How many entries there are. */
  entryCount: number;
  /** Their size together, in bytes. */
  totalBytes: number;
  /** How many entries were just removed. */
  evictedCount: number;
}

/**
 * Removes the entries of `cacheDir` older than `ttlMs` milliseconds, then the
 * oldest ones until `maxEntries` are left.
 */
export function pruneCacheSync(
  cacheDir: string,
  maxEntries: number,
  ttlMs: number,
): CacheStatistics {
  return callNeatAi("discovery.pruneCache", { cacheDir, maxEntries, ttlMs });
}

/**
 * Removes what was archived from the success cache at `successCacheDir` more
 * than `ttlMs` milliseconds ago, and returns how many entries that were.
 */
export function pruneArchiveSync(
  successCacheDir: string,
  ttlMs: number,
): number {
  const { evictedCount } = callNeatAi<{ evictedCount: number }>(
    "discovery.pruneArchive",
    { cacheDir: successCacheDir, ttlMs },
  );
  return evictedCount;
}

/**
 * Logs cache statistics if there are entries worth reporting.
 *
 * @param label - Human-readable label for the cache (e.g. "Success", "Failure").
 * @param stats - The statistics to log.
 */
export function logCacheStatistics(
  label: string,
  stats: CacheStatistics,
): void {
  if (stats.entryCount === 0 && stats.evictedCount === 0) return;

  const sizeMB = (stats.totalBytes / (1024 * 1024)).toFixed(2);
  const parts = [
    `[DiscoveryCache] ${label}: ${stats.entryCount} entries (${sizeMB} MB)`,
  ];
  if (stats.evictedCount > 0) {
    parts.push(`evicted ${stats.evictedCount}`);
  }

  getLogger().info(parts.join(", "));
}
