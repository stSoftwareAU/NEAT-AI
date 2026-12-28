import { assertEquals, assertRejects } from "@std/assert";
import { dirname } from "@std/path/dirname";
import { join } from "@std/path/join";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import {
  DiscoveryRunner,
  type DiscoveryRunnerWorker,
} from "@discovery/DiscoveryRunner.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { makeBaseCreature } from "../fixtures/SimpleCreatures.ts";

/**
 * The failure cache as discovery reaches it, through the Rust library. The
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

/** Runs one discovery that suggests one synapse, which makes nothing better. */
async function discover(cacheDir: string): Promise<void> {
  const found: DiscoverResult = {
    ID: "FAILURE_CACHE",
    addHelpfulSynapses: [{
      fromNeuronUuid: "input-1",
      toNeuronUuid: "hidden-1",
      weight: 0.45,
      targetNeuronImpact: 1,
      expectedCreatureErrorReduction: 0,
      expectedCreatureScoreGain: 0.2,
      improvedCount: 5,
      totalCount: 6,
    }],
    addHelpfulNeurons: undefined,
    removeHarmfulSynapse: undefined,
    removeHarmfulNeurons: undefined,
    removalCandidates: undefined,
    candidateSquashes: undefined,
  };
  const worker: DiscoveryRunnerWorker = {
    discover: () =>
      Promise.resolve({ taskID: 1, duration: 1, discover: found }),
    evaluate: () =>
      Promise.resolve({ taskID: 2, duration: 1, evaluate: { error: 0.6 } }),
    terminate: () => {},
  };
  const runner = new DiscoveryRunner({
    rustDiscoveryEnabled: () => true,
    workerFactory: () => worker,
  });
  await runner.discoverDir({
    creature: makeBaseCreature(),
    dataDir: "unused",
    options: {
      discoveryRecordTimeOutMinutes: 0.05,
      discoveryAnalysisTimeoutMinutes: 0.05,
      threads: 1,
      discoveryFailureCacheDir: cacheDir,
    },
  });
}

/** Discovery must stop, naming `path` and saying `cause`. */
async function assertStops(cacheDir: string, path: string, cause: string) {
  const error = await assertRejects(
    () => discover(cacheDir),
    DiscoveryError,
    path,
  );
  assertEquals(error.reason, "CACHE_UNUSABLE");
  assertEquals(error.message.includes(cause), true, error.message);
}

Deno.test({
  name: "failure_cache_io_errors",
  // Discovery opens its own library when one is installed.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const folder = await Deno.makeTempDir();
    try {
      // Nothing there yet is an ordinary miss, so the failure is written down.
      const cacheDir = join(folder, "cache");
      await discover(cacheDir);
      const kind = join(cacheDir, "add-synapses");
      const files = (await Array.fromAsync(Deno.readDir(kind))).map((file) =>
        file.name
      );
      assertEquals(files.length, 1);
      const path = join(kind, files[0]);

      await Deno.writeTextFile(path, '{"wireSchemaVersion": 2');
      await assertStops(cacheDir, path, "not JSON");

      await Deno.writeTextFile(path, '{"wireSchemaVersion": 1}');
      await assertStops(cacheDir, path, "expected 2, found 1");

      await Deno.remove(path);
      await Deno.mkdir(path);
      await assertStops(cacheDir, path, "cannot read the cached failure");

      // A file where the folder should be: nothing can be read or written.
      const blocked = join(folder, "blocked");
      await Deno.writeTextFile(blocked, "");
      await assertStops(blocked, blocked, "cannot read the cached failure");
    } finally {
      await Deno.remove(folder, { recursive: true });
      closeNeatAiLibrary();
    }
  },
});
