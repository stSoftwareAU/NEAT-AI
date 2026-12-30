/**
 * `recordDirectory` reports why a discovery pass produced no candidates
 * (the discovery analysis outcome carried to `discoveryDir` callers). These tests pin the labels for the record-phase
 * early exits, so a caller can tell a skipped pass from a genuine empty search.
 */
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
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
import { noSquashes } from "./_noSquashes.ts";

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
    analyseSquashes: noSquashes,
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

/**
 * Run `recordDirectory` against a fake clock. `Date.now` is moved forward by
 * the fake `recordDiscovery`, which is called once per one-record file, so the
 * Nth file takes `msForFile(N)` of fake time. Tests run in their own isolate
 * and this one runs the clock to completion before restoring it.
 */
async function runWithFileClock(
  fileCount: number,
  recordTimeOutMinutes: number,
  msForFile: (fileNumber: number) => number,
) {
  const realNow = Date.now.bind(Date);
  let offset = 0;
  let filesRecorded = 0;
  Date.now = () => realNow() + offset;
  try {
    const result = await runRecordDirectory(
      fileCount,
      1,
      {
        discoveryRecordTimeOutMinutes: recordTimeOutMinutes,
        discoveryAnalysisTimeoutMinutes: 1,
        discoveryMinRecordCoverage: 0.5,
        // One chunk flush (one recordDiscovery call) per file.
        discoveryRustFlushRecords: 1,
      },
      makeDeps({
        recordDiscovery: (input: RustRecordInput): RustRecordResult => {
          filesRecorded++;
          offset += msForFile(filesRecorded);
          const file = `chunk-${crypto.randomUUID()}.parquet`;
          Deno.writeTextFileSync(join(input.temp_dir, file), "placeholder");
          return { success: true, temp_dir: input.temp_dir, file };
        },
      }),
    );
    return { result, filesRecorded };
  } finally {
    Date.now = realNow;
  }
}

Deno.test("recordDirectory narrows a corpus its rate cannot cover and still reaches analysis (#5914)", async () => {
  // 200 files at 40 s each in a 60-minute budget: after 5 files (200 s) the
  // whole list projects to (5 + 85) / 200 = 45% < the 50% floor, which the
  // base code answered by aborting with skipped-record-coverage. Narrowed to
  // the 81 files the rate can finish (3 240 s), the set is recorded in full.
  const { result, filesRecorded } = await runWithFileClock(
    200,
    60,
    () => 40_000,
  );

  assertEquals(filesRecorded, 81);
  assertEquals(result.analysisOutcome, "completed");
  assertEquals(result.recordCoverage, undefined);
});

Deno.test("recordDirectory skips a narrowed set whose rate collapses after planning (#5914)", async () => {
  // Same plan (81 of 200 files), but files after the fifth take 200 s each, so
  // the 60-minute budget fires with 22 of the 81 planned files recorded.
  const { result, filesRecorded } = await runWithFileClock(
    200,
    60,
    (n) => n <= 5 ? 40_000 : 200_000,
  );

  assertEquals(filesRecorded, 22);
  assertEquals(result.analysisOutcome, "skipped-record-coverage");
  const report = result.recordCoverage;
  assert(report !== undefined);
  assertEquals(report.filesProcessed, 22);
  assertEquals(report.fileSetSize, 81);
  assertEquals(report.totalFiles, 200);
  assertEquals(report.recordsProcessed, 22);
  assertAlmostEquals(report.coverageFraction, 22 / 81, 1e-9);
  // Full-list projection at the fifth file: (5 + 0.025 * 3400) / 200.
  assertAlmostEquals(report.projectedCoverageFraction ?? NaN, 0.45, 0.01);
  // 22 records over 200 s + 17 * 200 s of fake time.
  assertAlmostEquals(report.recordsPerSec ?? NaN, 22 / 3600, 22 / 3600 * 0.02);
});

Deno.test("recordDirectory skips a narrowed set that times out below the minimum sample (#5914)", async () => {
  // 30 files at 60 s each in a 5-minute budget: the fifth file ends at the
  // deadline, the plan is raised to the 10-file minimum, and 5 of 10 would
  // clear the 50% floor. A 5-file sample must not pass as complete.
  const { result, filesRecorded } = await runWithFileClock(30, 5, () => 60_000);

  assertEquals(filesRecorded, 5);
  assertEquals(result.analysisOutcome, "skipped-record-coverage");
  assertEquals(result.recordCoverage?.filesProcessed, 5);
  assertEquals(result.recordCoverage?.fileSetSize, 10);
  assertEquals(result.recordCoverage?.totalFiles, 30);
  assertEquals(result.recordCoverage?.coverageFraction, 0.5);
});
