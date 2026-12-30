import { assert, assertEquals, assertThrows } from "@std/assert";
import { dirname } from "@std/path/dirname";
import { join } from "@std/path/join";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/**
 * The failure cache through the Rust library. The
 * parity gate runs these by name (Issue #4467). `neat-ai/tests/failure_cache.rs`
 * checks the parts that need a fixed clock.
 */

interface RecordedEntry {
  name: string;
  change: unknown;
  creature: unknown;
  base: unknown;
  metadata: unknown;
  discoveryVersion: string | null;
  rustRequest: unknown;
  key: string;
  path: string;
  cached: boolean;
  entry: string | null;
}

const recorded: { entries: RecordedEntry[] } = JSON.parse(
  Deno.readTextFileSync("test/fixtures/discovery/failure-cache/cases.json"),
);

/** The entry without the time it was written at. */
function timeless(entry: string): string {
  return entry.replace(/"timestamp": "[^"]+"/, '"timestamp": ""');
}

Deno.test("failure_cache_disk_compatibility", async () => {
  const folder = await Deno.makeTempDir();
  try {
    await Promise.all(recorded.entries.map(async (sample, index) => {
      const { name, change, creature, metadata, path, entry } = sample;
      const candidate = { change, creature };
      const { key } = callNeatAi<{ key: string }>(
        "discovery.cacheKey",
        candidate,
      );
      assertEquals(key, sample.key, name);

      const isCached = (cacheDir: string) =>
        callNeatAi<{ cached: boolean }>("discovery.isFailureCached", {
          cacheDir,
          ...candidate,
        }).cached;

      // Rust finds what TypeScript wrote.
      const old = join(folder, `typescript-${index}`);
      assertEquals(isCached(old), false, name);
      if (entry !== null) {
        await Deno.mkdir(dirname(join(old, path)), { recursive: true });
        await Deno.writeTextFile(join(old, path), entry);
      }
      assertEquals(isCached(old), sample.cached, name);

      // Rust writes what TypeScript would have written.
      const cacheDir = join(folder, `rust-${index}`);
      callNeatAi("discovery.recordFailure", {
        cacheDir,
        ...candidate,
        base: sample.base,
        metadata,
        discoveryVersion: sample.discoveryVersion,
        rustRequest: sample.rustRequest,
        trace: false,
      });
      assertEquals(isCached(cacheDir), sample.cached, name);
      if (entry !== null) {
        const written = await Deno.readTextFile(join(cacheDir, path));
        assertEquals(timeless(written), timeless(entry), name);
      }
    }));
  } finally {
    await Deno.remove(folder, { recursive: true });
    closeNeatAiLibrary();
  }
});

/** `call` must stop, naming `path` and saying `cause`. */
function assertStops(call: () => unknown, path: string, cause: string): void {
  const error = assertThrows(call, DiscoveryError, path);
  assertEquals(error.reason, "CACHE_UNUSABLE");
  assert(error.message.includes(cause), error.message);
}

Deno.test("failure_cache_io_errors", () => {
  const folder = Deno.makeTempDirSync();
  const { change, creature, base, metadata, path } = recorded.entries.find((
    { entry },
  ) => entry !== null)!;
  const cacheDir = join(folder, "cache");
  const isCached = (cacheDir: string) =>
    callNeatAi<{ cached: boolean }>("discovery.isFailureCached", {
      cacheDir,
      change,
      creature,
    }).cached;
  const record = (cacheDir: string) =>
    callNeatAi("discovery.recordFailure", {
      cacheDir,
      change,
      creature,
      base,
      metadata,
      trace: false,
    });
  try {
    // Nothing there yet is an ordinary miss.
    assertEquals(isCached(cacheDir), false);
    record(cacheDir);
    assertEquals(isCached(cacheDir), true);
    const file = join(cacheDir, path);

    Deno.writeTextFileSync(file, '{"wireSchemaVersion": 2');
    assertStops(() => isCached(cacheDir), file, "not JSON");

    Deno.writeTextFileSync(file, '{"wireSchemaVersion": 1}');
    assertStops(() => isCached(cacheDir), file, "expected 2, found 1");

    Deno.removeSync(file);
    Deno.mkdirSync(file);
    assertStops(() => isCached(cacheDir), file, "cannot read the cache entry");

    // A file where the folder should be: nothing can be read or written.
    const blocked = join(folder, "blocked");
    Deno.writeTextFileSync(blocked, "");
    assertStops(
      () => isCached(blocked),
      blocked,
      "cannot read the cache entry",
    );
    assertStops(() => record(blocked), blocked, "cannot");
  } finally {
    Deno.removeSync(folder, { recursive: true });
    closeNeatAiLibrary();
  }
});
