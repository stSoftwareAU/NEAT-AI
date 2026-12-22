/**
 * `recordDirectory` reports why a discovery pass produced no candidates
 * (the discovery analysis outcome carried to `discoveryDir` callers). These tests pin the labels for the record-phase
 * early exits, so a caller can tell a skipped pass from a genuine empty search.
 */
import { assertEquals } from "@std/assert";
import { join } from "@std/path/join";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type {
  RustMergeParquetInput,
  RustMergeParquetResult,
  RustParallelAnalysisResult,
  RustReadResult,
  RustRecordInput,
  RustRecordResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { buildDiscoverResponsePayload } from "@multithreading/workers/WorkerProcessor.ts";
import { chooseDiscoveryCompleteOutcome } from "@neat/DiscoveryOutcome.ts";
import { initWasmForTests } from "../_initWasm.ts";

/**
 * Await the recorder's cleanup so no temp-dir removal outlives the test.
 * Injected rather than set on the process (Issue #4034).
 */
const awaitCleanupEnv = {
  get: (key: string) =>
    key === "NEAT_DISCOVERY_AWAIT_CLEANUP" ? "1" : undefined,
};

function makeCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 0.5 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.5 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** Write `fileCount` binary files of `recordCount` (input, output) records. */
async function writeDataFiles(
  dir: string,
  fileCount: number,
  recordCount: number,
): Promise<void> {
  for (let f = 0; f < fileCount; f++) {
    const buffer = new Float32Array(recordCount * 2);
    for (let i = 0; i < recordCount; i++) {
      buffer[i * 2] = i;
      buffer[i * 2 + 1] = i * 2;
    }
    // deno-lint-ignore no-await-in-loop
    await Deno.writeFile(
      join(dir, `sample-${f}.bin`),
      new Uint8Array(buffer.buffer),
    );
  }
}

function makeDeps(
  overrides: Partial<DiscoverStructureDeps> = {},
): Partial<DiscoverStructureDeps> {
  return {
    env: awaitCleanupEnv,
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: (input: RustRecordInput): RustRecordResult => {
      const file = `chunk-${crypto.randomUUID()}.parquet`;
      Deno.writeTextFileSync(join(input.temp_dir, file), "placeholder");
      return { success: true, temp_dir: input.temp_dir, file };
    },
    mergeDiscoveryParquet: (
      input: RustMergeParquetInput,
    ): RustMergeParquetResult => {
      Deno.writeTextFileSync(input.outputFile, "merged");
      return { success: true, outputFile: input.outputFile };
    },
    analyzeParallel: (): RustParallelAnalysisResult => ({
      success: true,
      helpfulNeurons: [],
      helpfulSynapses: [],
      harmfulSynapses: [],
    }),
    readDiscoveryRecords: (): RustReadResult => ({
      success: true,
      records: [],
    }),
    ...overrides,
  };
}

async function runRecordDirectory(
  fileCount: number,
  recordCount: number,
  options: NeatOptions,
  deps: Partial<DiscoverStructureDeps>,
) {
  await initWasmForTests();
  const tempDir = await Deno.makeTempDir({ prefix: "discovery-outcome-" });
  try {
    await writeDataFiles(tempDir, fileCount, recordCount);
    const config = createNeatConfig({
      costName: "MSE",
      costOfGrowth: 0,
      discoverySampleRate: 1,
      discoveryBatchSize: 1,
      discoveryRustFlushRecords: 2,
      discoveryMaxNeurons: 1,
      threads: 1,
      log: 0,
      // Own directory: parallel test files share the working directory, and
      // the same creature always maps to the same discovery directory name.
      discoveryBaseDirectory: join(tempDir, "discovery"),
      ...options,
    });
    return await recordDirectory(makeCreature(), tempDir, config, deps);
  } finally {
    try {
      // deno-lint-ignore no-sync-fn-in-async-fn
      Deno.removeSync(tempDir, { recursive: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

Deno.test("recordDirectory labels a failed recording flush as skipped-recording-failed", async () => {
  const result = await runRecordDirectory(
    1,
    4,
    {
      discoveryRecordTimeOutMinutes: 1,
      discoveryAnalysisTimeoutMinutes: 1,
    },
    makeDeps({
      mergeDiscoveryParquet: () => ({
        success: false,
        error: "merge refused",
      }),
    }),
  );

  assertEquals(result.analysisOutcome, "skipped-recording-failed");
  assertEquals(
    chooseDiscoveryCompleteOutcome(buildDiscoverResponsePayload(result)),
    "analysis_incomplete",
  );
});

Deno.test("recordDirectory labels a record timeout with too little coverage as skipped-record-coverage", async () => {
  let blocked = false;
  const result = await runRecordDirectory(
    3,
    20,
    {
      // A 0.6 s record budget, spent before the first file is read.
      discoveryRecordTimeOutMinutes: 0.01,
      discoveryAnalysisTimeoutMinutes: 1,
      discoveryMinRecordCoverage: 0.5,
    },
    makeDeps({
      isRustDiscoveryEnabled: () => {
        if (blocked) return true;
        blocked = true;
        // The recorder fixes its record deadline when it is constructed and
        // consults this before it builds the discovery structure, which starts
        // its own clock afterwards. Blocking here past the budget means the
        // recorder's deadline has passed by the first read while the
        // structure's has not: one grace record, then recording stops with one
        // of the three files read.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 650);
        return true;
      },
    }),
  );

  assertEquals(result.analysisOutcome, "skipped-record-coverage");
  // GRQ #5914: the skip carries what recording achieved, across the worker
  // payload too.
  assertEquals(result.recordCoverage?.filesProcessed, 1);
  assertEquals(result.recordCoverage?.totalFiles, 3);
  assertEquals(result.recordCoverage?.fileSetSize, 3);
  assertEquals(
    buildDiscoverResponsePayload(result).recordCoverage,
    result.recordCoverage,
  );
  assertEquals(
    chooseDiscoveryCompleteOutcome(buildDiscoverResponsePayload(result)),
    "analysis_incomplete",
  );
});

Deno.test("recordDirectory labels a pass that searched to the end as completed", async () => {
  const result = await runRecordDirectory(
    1,
    4,
    {
      discoveryRecordTimeOutMinutes: 1,
      discoveryAnalysisTimeoutMinutes: 1,
    },
    makeDeps(),
  );

  assertEquals(result.analysisOutcome, "completed");
  assertEquals(
    chooseDiscoveryCompleteOutcome(buildDiscoverResponsePayload(result)),
    "no_change",
  );
});
