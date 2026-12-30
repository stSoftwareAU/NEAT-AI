/**
 * The worker's result checkpoint must survive the discovery cleanup that owns
 * its directory (GRQ #4609).
 *
 * Source logs `GRQ-11-nigel-*.log` / `GRQ-26-sloth.log` carried, one line
 * apart:
 *
 * ```
 * Discovery <uuid> cleanup complete.
 * Worker processing error: NotFound: No such file or directory (os error 2):
 *   writefile '.discovery/<uuid>/worker-result-checkpoint.json'
 *     at async persistDiscoverResultCheckpoint (WorkerProcessor.ts:98:3)
 * ```
 *
 * The search had left `.discovery/<uuid>/` being removed in the background, and
 * `WorkerProcessor.process` wrote the checkpoint into it. Every completed
 * Discovery task lost the analysis it had just paid minutes for. A search now
 * removes its folder before it answers.
 *
 * These tests assert the **artefact** — the checkpoint file and its contents —
 * not the absence of a throw.
 */

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import {
  buildDiscoverResponsePayload,
  discoverResultCheckpointPath,
  persistDiscoverResultCheckpointOrReport,
} from "@multithreading/workers/WorkerProcessor.ts";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";

/** A completed analysis of the shape the source logs lost: 17 squashes, 21 removals. */
function completedDiscoverResult(id: string): DiscoverResult {
  return {
    ID: id,
    candidateSquashes: Array.from({ length: 17 }, (_, i) => ({
      neuronUuid: `squash-${i}`,
      squash: "IDENTITY",
      improvement: i / 100,
    })),
    removalCandidates: Array.from({ length: 21 }, (_, i) => ({
      neuronUuid: `removal-${i}`,
      totalError: 1,
      impact: i / 100,
      reason: "low-impact",
    })),
  } as unknown as DiscoverResult;
}

async function namesIn(folder: string): Promise<string[]> {
  const entries = await Array.fromAsync(Deno.readDir(folder));
  return entries.map(({ name }) => name);
}

Deno.test({
  name:
    "a checkpoint written right after a search stays, and is all that the search leaves (GRQ #4609/#3790)",
  // The library may hold a handle that outlives a test.
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const base = await Deno.makeTempDir({ prefix: "grq-4609-discovery-" });
    const samples = Array.from({ length: 40 }, (_, i) => ({
      input: new Float32Array([i / 40, 1 - i / 40]),
      output: new Float32Array([(i % 4) / 4]),
    }));
    const dataDir = makeDataDir(samples, samples.length);
    try {
      const { ID: uuid, analysisOutcome } = await recordDirectory(
        new Creature(2, 1, { layers: [{ count: 2 }] }),
        dataDir,
        createNeatConfig({
          discoveryBaseDirectory: base,
          discoverySampleRate: 1,
          discoveryRecordTimeOutMinutes: 0.5,
          discoveryAnalysisTimeoutMinutes: 0.05,
          log: 0,
        }),
      );
      assert(
        ["completed", "native-analysis-unavailable"].includes(
          analysisOutcome!,
        ),
        `the search recorded, so it had a folder: ${analysisOutcome}`,
      );
      assertEquals(await namesIn(base), [], "the search has cleaned up");

      const checkpointPath = discoverResultCheckpointPath(uuid, base);
      assertEquals(
        await persistDiscoverResultCheckpointOrReport(
          completedDiscoverResult(uuid),
          checkpointPath,
        ),
        checkpointPath,
      );

      // A second top-level directory here fails GRQ's snapshot (Issue #3790).
      assertEquals(await namesIn(base), [uuid]);
      assertEquals(await namesIn(join(base, uuid)), [
        "worker-result-checkpoint.json",
      ]);
      const roundTrip = JSON.parse(await Deno.readTextFile(checkpointPath));
      assertEquals(roundTrip.ID, uuid);
      assertEquals(roundTrip.candidateSquashes.length, 17);
      assertEquals(roundTrip.removalCandidates.length, 21);
    } finally {
      await Deno.remove(base, { recursive: true });
      await Deno.remove(dataDir, { recursive: true });
    }
  },
});

Deno.test(
  "a checkpoint that cannot be written is reported loudly and keeps the analysis (GRQ #4609)",
  async () => {
    const uuid = "302e5edb-53f5-5634-b422-9f8b2576ff29";
    const base = await Deno.makeTempDir({ prefix: "grq-4609-unwritable-" });
    const logs: string[] = [];
    const original = getLogger();
    const capturing: Logger = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
    };
    setLogger(capturing);
    try {
      // A file where the run directory should be: `mkdir` cannot succeed.
      await Deno.writeTextFile(join(base, uuid), "not a directory");
      const checkpointPath = discoverResultCheckpointPath(uuid, base);
      const result = completedDiscoverResult(uuid);

      const persisted = await persistDiscoverResultCheckpointOrReport(
        result,
        checkpointPath,
      );

      assertEquals(
        persisted,
        undefined,
        "no path is reported when nothing was written",
      );
      assert(
        logs.some((line) => line.includes("checkpoint NOT written")),
        `expected a loud checkpoint failure, got: ${JSON.stringify(logs)}`,
      );

      // The completed analysis still crosses the wire, and no reader is told
      // about a checkpoint that does not exist.
      const payload = buildDiscoverResponsePayload(result, {
        resultCheckpointPath: persisted,
      });
      assertEquals(payload.resultCheckpointPath, undefined);
      assertEquals(payload.candidateSquashes?.length, 17);
      assertEquals(payload.removalCandidates?.length, 21);
    } finally {
      setLogger(original);
      await Deno.remove(base, { recursive: true });
    }
  },
);
