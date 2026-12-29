/**
 * The calls that evict old cache entries (Issue #1701), and the log line about
 * them. Which entries go is Rust's: `neat-ai/tests/failure_cache.rs`.
 */

import { assertEquals } from "@std/assert";
import { join } from "@std/path/join";
import {
  logCacheStatistics,
  pruneArchiveSync,
  pruneCacheSync,
} from "@discovery/DiscoveryCacheEviction.ts";

/** Helper to write a fake cache entry file. */
function writeCacheEntry(
  cacheDir: string,
  changeType: string,
  key: string,
  content?: string,
): string {
  const dir = join(cacheDir, changeType);
  Deno.mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${key}.json`);
  Deno.writeTextFileSync(
    filePath,
    content ??
      JSON.stringify({ key, changeType, timestamp: new Date().toISOString() }),
  );
  return filePath;
}

/** Helper to set a file's mtime to a specific age in ms. */
function setFileAge(filePath: string, ageMs: number): void {
  const now = new Date();
  const past = new Date(now.getTime() - ageMs);
  Deno.utimeSync(filePath, now, past);
}

Deno.test("pruneArchiveSync removes old archived entries", () => {
  const folder = Deno.makeTempDirSync({
    prefix: "neat-ai-eviction-obsolete-",
  });
  const successCacheDir = join(folder, "success-cache");
  const obsoleteDir = join(folder, "obsolete");

  try {
    const old = writeCacheEntry(obsoleteDir, "add-synapses", "archived-old");
    const _recent = writeCacheEntry(
      obsoleteDir,
      "add-synapses",
      "archived-recent",
    );

    const fiveDaysMs = 5 * 24 * 60 * 60 * 1000;
    setFileAge(old, fiveDaysMs);

    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    const evicted = pruneArchiveSync(successCacheDir, threeDaysMs);

    assertEquals(evicted, 1, "Should evict 1 old archived entry");

    // Verify recent entry still exists.
    const remaining = Array.from(
      Deno.readDirSync(join(obsoleteDir, "add-synapses")),
    ).filter((e) => e.isFile && e.name.endsWith(".json"));
    assertEquals(remaining.length, 1, "Should retain 1 recent archived entry");
  } finally {
    Deno.removeSync(folder, { recursive: true });
  }
});

Deno.test("logCacheStatistics does not throw on empty stats", () => {
  // Should not throw for zero entries.
  logCacheStatistics("Test", { entryCount: 0, totalBytes: 0, evictedCount: 0 });

  // Should not throw for non-zero entries.
  logCacheStatistics("Test", {
    entryCount: 5,
    totalBytes: 1024,
    evictedCount: 2,
  });
});

Deno.test("pruneCacheSync combines TTL and size eviction", async () => {
  const cacheDir = await Deno.makeTempDir({
    prefix: "neat-ai-eviction-combined-",
  });

  try {
    // Create 4 entries: 1 old (TTL), 3 recent.
    const old = writeCacheEntry(cacheDir, "type-a", "old-entry");
    setFileAge(old, 2 * 24 * 60 * 60 * 1000);

    for (let i = 0; i < 3; i++) {
      const path = writeCacheEntry(cacheDir, "type-a", `recent-${i}`);
      // Stagger slightly so oldest-first ordering works.
      setFileAge(path, (3 - i) * 1000);
    }

    // TTL removes 1, then maxEntries=2 removes 1 more (oldest remaining).
    const oneDayMs = 24 * 60 * 60 * 1000;
    const stats = pruneCacheSync(cacheDir, 2, oneDayMs);

    assertEquals(stats.evictedCount, 2, "Should evict 1 by TTL + 1 by size");
    assertEquals(stats.entryCount, 2, "Should retain 2 entries");
  } finally {
    await Deno.remove(cacheDir, { recursive: true });
  }
});
