/**
 * Tests for the mid-flight per-chunk timeout and the defence-in-depth
 * overall wall-clock cap introduced in Issue #2420.
 *
 * Background: Issue #2380 added a per-chunk budget, but the check only
 * fired AFTER `runParallelAnalysis` returned. A single Rust FFI chunk
 * could therefore burn the entire discovery budget before the JS side
 * noticed. These tests verify that:
 *
 * 1. `runParallelAnalysis` is raced against `perChunkMaxMs + grace` so a
 *    never-returning driver aborts mid-flight and sets `analysisStalled`.
 * 2. A defence-in-depth wall-clock cap of `perChunkMaxMs * chunks.length`
 *    prevents further chunks even when a chunk-sized stall is barely
 *    under the per-chunk budget on each individual call.
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import {
  analysisRaceBudgetMs,
  type ParallelAnalysisFn,
  runAnalysisLoop,
} from "@architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { initWasmForTests } from "../_initWasm.ts";

function makeTestCreature(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "hidden-b", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "hidden-c", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.5 },
      { fromUUID: "input-0", toUUID: "hidden-b", weight: 0.25 },
      { fromUUID: "input-1", toUUID: "hidden-b", weight: -0.5 },
      { fromUUID: "input-1", toUUID: "hidden-c", weight: 0.75 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: -0.25 },
      { fromUUID: "hidden-c", toUUID: "output-0", weight: 0.3 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

function makeTrainingData(): DataRecordInterface[] {
  const samples: DataRecordInterface[] = [];
  for (let i = 0; i < 20; i++) {
    samples.push({
      input: Float32Array.from([i / 20, (i + 1) / 20]),
      output: Float32Array.from([i / 10]),
    });
  }
  return samples;
}

interface RunOptions {
  /** Stub parallel driver. Omit to run the real fallback `runParallelAnalysis`. */
  readonly runParallelAnalysis?: ParallelAnalysisFn;
  /** Stub native `analyzeParallel`. Defaults to returning no result. */
  readonly analyzeParallel?: DiscoverStructureDeps["analyzeParallel"];
  readonly analysisChunkSize: number;
  readonly perChunkMaxMs: number;
  readonly perChunkGraceMs?: number;
  readonly discoveryMaxNeurons?: number;
  readonly now?: () => number;
  /** Analysis deadline the loop reads. Defaults to `now + 10 minutes`. */
  readonly getTimeoutTS?: () => number;
  /** Stub Parquet reader. Defaults to an immediate empty successful read. */
  readonly readDiscoveryRecords?: DiscoverStructureDeps["readDiscoveryRecords"];
  /** Runs in the `finally`, after the loop returns and before `cleanUp()`. */
  readonly beforeCleanUp?: () => void;
}

async function runAnalysisLoopWithStub(
  options: RunOptions,
): Promise<{ perfStats: DiscoveryPerformanceStats; callCount: number }> {
  await initWasmForTests();

  const creature = makeTestCreature();

  const tempParquetPath = await Deno.makeTempFile({
    prefix: "discover-analysis-timeout-",
    suffix: ".parquet",
  });

  // Force the fallback `runParallelAnalysis` branch by making the Rust
  // combined-analysis call report "no result" (null) — this causes
  // collectRustAnalysisCandidates() to return undefined so the loop
  // falls through to the parallel driver, which is stubbed by the caller.
  const deps: Partial<DiscoverStructureDeps> = {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: () => ({ success: true, file: tempParquetPath }),
    mergeDiscoveryParquet: () => ({
      success: true,
      outputFile: tempParquetPath,
    }),
    analyzeParallel: options.analyzeParallel ?? (() => null),
    readDiscoveryRecords: options.readDiscoveryRecords ??
      (() => ({ success: true, records: [] })),
  };

  // Issue #4369: this file and its sibling build the same creature, so a
  // shared `.discovery/<uuid>` directory lets one file's cleanup delete the
  // other's files under `deno test --parallel`.
  const baseDirectory = await Deno.makeTempDir({
    prefix: "discover-analysis-timeout-discovery-",
  });
  const structure = new DiscoverStructure(creature, 600, 100, deps, {
    baseDirectory,
  });
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(), neuronPromises);
  await structure.flushRustRecording();

  const config = createNeatConfig({
    discoveryAnalysisTimeoutMinutes: 10,
    discoveryMaxNeurons: options.discoveryMaxNeurons ?? 6,
    discoveryAnalysisChunkSize: options.analysisChunkSize,
    discoveryAnalysisPerChunkMaxMs: options.perChunkMaxMs,
  });

  const perfStats = new DiscoveryPerformanceStats();
  const phaseDiagnostics = new PhaseDiagnostics("analysis");

  const deadlineMs = (options.now ?? Date.now)() + 10 * 60 * 1000;
  structure.extendTimeoutForAnalysis(600);

  let callCount = 0;
  const stubDriver = options.runParallelAnalysis;
  const wrapped: ParallelAnalysisFn = (
    ctx,
    ds,
    ps,
    pd,
    focus,
    chunkDeadlineMs,
  ) => {
    callCount++;
    return stubDriver!(ctx, ds, ps, pd, focus, chunkDeadlineMs);
  };

  try {
    await runAnalysisLoop(
      {
        ID: "T-2420",
        config,
        discoveryMaxNeurons: options.discoveryMaxNeurons ?? 6,
        costOfGrowth: 0,
        analysisChunkSize: options.analysisChunkSize,
        perChunkMaxMs: options.perChunkMaxMs,
        perChunkGraceMs: options.perChunkGraceMs,
        now: options.now,
        getTimeoutTS: options.getTimeoutTS ?? (() => deadlineMs),
        refreshAnalysisTimeout: () => {},
        runParallelAnalysis: stubDriver ? wrapped : undefined,
        // Issue #2735: exercises the per-chunk timeout, not the heap guard; opt
        // out so the test process heap ratio does not trip the in-loop abort.
        heapCriticalProbe: () => false,
      },
      structure,
      perfStats,
      phaseDiagnostics,
    );
  } finally {
    options.beforeCleanUp?.();
    await structure.cleanUp();
    await Deno.remove(baseDirectory, { recursive: true });
    try {
      await Deno.remove(tempParquetPath);
    } catch {
      // Ignore cleanup failures
    }
  }

  return { perfStats, callCount };
}

Deno.test("runAnalysisLoop aborts runParallelAnalysis mid-flight when it never resolves", async () => {
  const { perfStats, callCount } = await runAnalysisLoopWithStub({
    // Stub driver that never resolves — simulates a hung Rust FFI call.
    runParallelAnalysis: () => new Promise(() => {}),
    analysisChunkSize: 1,
    perChunkMaxMs: 100,
    perChunkGraceMs: 50,
    discoveryMaxNeurons: 3,
  });

  // The observable contract: the never-resolving driver was aborted
  // mid-flight and the stall was recorded. No wall-clock measurement —
  // that would be a machine-dependent HOW-test (see Issue #3365).
  assert(
    perfStats.analysisStalled,
    "analysisStalled must be set when runParallelAnalysis times out mid-flight",
  );
  // The stub is invoked at most once per iteration before the timeout
  // aborts the chunk loop. One call is expected.
  assert(
    callCount >= 1,
    `expected runParallelAnalysis to be invoked at least once, got ${callCount}`,
  );
});

Deno.test("runAnalysisLoop records no stall when runParallelAnalysis resolves within budget", async () => {
  const { perfStats } = await runAnalysisLoopWithStub({
    runParallelAnalysis: () =>
      Promise.resolve([undefined, undefined, undefined, undefined, undefined]),
    analysisChunkSize: 2,
    perChunkMaxMs: 60_000,
    discoveryMaxNeurons: 6,
  });

  assertFalse(
    perfStats.analysisStalled,
    "analysisStalled must stay false when the parallel driver resolves within budget",
  );
});

Deno.test("runAnalysisLoop defence-in-depth cap aborts remaining chunks when iteration wall-clock exceeds perChunkMaxMs * chunks", async () => {
  // Fake clock advancing by 1500ms on every read. With perChunkMaxMs = 1000
  // and analysisChunkSize = 1 (expect 3 chunks from 3 hidden neurons), the
  // iteration cap is 3000ms. After a few clock reads, iteration elapsed
  // exceeds the cap and subsequent chunks must be skipped.
  let tick = 1_000_000;
  const advanceNow = () => {
    tick += 1_500;
    return tick;
  };

  const { perfStats, callCount } = await runAnalysisLoopWithStub({
    // Resolve immediately — stall isn't from the driver but from the clock.
    runParallelAnalysis: () =>
      Promise.resolve([undefined, undefined, undefined, undefined, undefined]),
    analysisChunkSize: 1,
    perChunkMaxMs: 1_000,
    discoveryMaxNeurons: 6,
    now: advanceNow,
  });

  assert(
    perfStats.analysisStalled,
    "analysisStalled must be set when the per-chunk stall guard or overall cap fires",
  );
  // The loop must NOT submit every chunk — at least one chunk is skipped
  // by the pre-flight cap or the per-chunk stall guard.
  assert(
    callCount < 3,
    `expected early abort to limit parallel calls, got ${callCount}`,
  );
});

Deno.test("runAnalysisLoop never re-runs a failed chunk's native analysis without the per-chunk deadline (Issue #4141)", async () => {
  // Fixed clock: the per-chunk deadline is exactly now + perChunkMaxMs + grace.
  const nowMs = 1_000;
  const perChunkMaxMs = 5_000;
  const perChunkGraceMs = 500;
  const chunkDeadlineMs = nowMs + perChunkMaxMs + perChunkGraceMs;

  const calls: { analysisDeadlineMs: number | undefined; combined: boolean }[] =
    [];

  await runAnalysisLoopWithStub({
    // No `runParallelAnalysis`: the real fallback driver runs, so every native
    // call it makes goes through this recording `analyzeParallel` double.
    analyzeParallel: (input) => {
      calls.push({
        analysisDeadlineMs: input.analysisDeadlineMs,
        // The combined chunk analysis requests both candidate kinds; the two
        // fallback analyses each request only one.
        combined: input.maxSynapseCandidates !== undefined &&
          input.maxNeuronCandidates !== undefined,
      });
      return { success: false, error: "gpu failure" };
    },
    analysisChunkSize: 1,
    perChunkMaxMs,
    perChunkGraceMs,
    discoveryMaxNeurons: 3,
    now: () => nowMs,
  });

  assert(
    calls.length > 0,
    `expected at least one analyzeParallel call, got ${calls.length}`,
  );

  const deadlines = calls.map((call) => call.analysisDeadlineMs);
  assert(
    deadlines.every((deadline) => deadline === chunkDeadlineMs),
    `every analyzeParallel call must carry the per-chunk deadline ${chunkDeadlineMs}, got [${
      deadlines.join(", ")
    }]`,
  );

  // Each chunk makes four native calls, all bounded by the chunk deadline:
  // the combined chunk analysis, then the fallbacks analyzeMissingNeurons,
  // analyzeSelectedNeurons and analyzeSelectedNeuronsForRemoval. The combined
  // call is the first call per chunk, so it identifies the chunks processed.
  // A redundant collect re-run would add a fifth call per chunk.
  const chunks = calls.filter((call) => call.combined).length;
  assert(chunks > 0, `expected at least one combined chunk analysis, got 0`);
  assertEquals(
    calls.length,
    4 * chunks,
    `expected 4 analyzeParallel calls per chunk (combined + analyzeMissingNeurons + analyzeSelectedNeurons + analyzeSelectedNeuronsForRemoval), got ${calls.length} across ${chunks} chunk(s)`,
  );
});

Deno.test("runAnalysisLoop answers by the analysis deadline when native analysis is unavailable and a neuron's squash/harmful analysis outlasts it (Issue #4280)", async () => {
  // Native analysis is unavailable, so the real fallback driver runs. The
  // Parquet read stands in for one slow squash/harmful analysis of a neuron: it
  // stays unresolved until beforeCleanUp, after the loop has returned.
  const gate = Promise.withResolvers<{ success: true; records: [] }>();
  // The injected clock sits at a far-future epoch with a 200 ms remaining budget.
  // The per-neuron squash/harmful deadline check reads the real Date.now()
  // against the deadline it is handed, so an injected epoch near 0 would already
  // be past and skip every neuron before its read. A far-future epoch keeps that
  // check open while the race still sees 200 ms remaining. The wider window
  // (with a 50 ms grace) keeps the read reachable before the race fires.
  const farFutureMs = 4_000_000_000_000;
  // Focus selection also reads Parquet (measureMaxOutputError) before the chunk
  // loop, outside the race, so the gate arms only once the chunk's native
  // analysis has been attempted. Reads before that return immediately.
  let gateArmed = false;
  let readCalls = 0;
  let readCallsAtLoopReturn = -1;

  const { perfStats } = await runAnalysisLoopWithStub({
    analysisChunkSize: 1,
    perChunkMaxMs: 0, // stall guard disabled: only the analysis deadline bounds it
    perChunkGraceMs: 50,
    discoveryMaxNeurons: 1,
    now: () => farFutureMs,
    getTimeoutTS: () => farFutureMs + 200,
    analyzeParallel: () => {
      gateArmed = true;
      return null;
    },
    readDiscoveryRecords: () => {
      if (!gateArmed) return { success: true, records: [] };
      readCalls++;
      return gate.promise;
    },
    beforeCleanUp: () => {
      // Runs in the finally right after the loop returned, so these capture
      // the state at the moment the loop answered.
      readCallsAtLoopReturn = readCalls;
      // Releasing the gate here lets the harness's cleanUp() settle; that
      // clean termination is the check that the released read finishes.
      gate.resolve({ success: true, records: [] });
    },
  });

  assert(
    perfStats.analysisStalled,
    "analysisStalled must be set when the analysis outlasts the analysis deadline",
  );
  // Positive control: the analysis really reached the slow neuron's read before
  // the loop answered, so the deadline (not a skipped analysis) ended the wait.
  assert(
    readCallsAtLoopReturn >= 1,
    `expected the gated read to be reached before the loop returned, got ${readCallsAtLoopReturn}`,
  );
});

Deno.test("runAnalysisLoop forwards the analysis deadline to the fallback squash and harmful-neuron analyses so a neuron past it is skipped before its read (Issue #4280)", async () => {
  // Native analysis is unavailable, so the real fallback driver runs (no stub).
  // The loop's injected clock reads 1_000 with a 2_000 analysis deadline, so the
  // race sees 1 s remaining and does not fire. That deadline is an epoch in the
  // real past, so once it is forwarded to the squash and harmful-neuron analyses
  // their per-neuron check, which reads the real Date.now(), finds it past and
  // skips each neuron before its Parquet read. The sibling far-future test is the
  // positive control where those reads are reached.
  let armed = false;
  let armedReads = 0;

  const { perfStats } = await runAnalysisLoopWithStub({
    analyzeParallel: () => {
      armed = true;
      return null;
    },
    readDiscoveryRecords: () => {
      // Focus selection also reads Parquet before the chunk loop, so only count
      // reads once the chunk's native analysis has been attempted.
      if (!armed) return { success: true, records: [] };
      armedReads++;
      return { success: true, records: [] };
    },
    analysisChunkSize: 1,
    perChunkMaxMs: 0, // stall guard disabled: only the analysis deadline bounds it
    perChunkGraceMs: 50,
    discoveryMaxNeurons: 1,
    now: () => 1_000,
    getTimeoutTS: () => 2_000,
  });

  // Guard against a vacuous pass: the fallback driver must have been reached.
  assert(
    armed,
    "expected the native analysis to be attempted before the fallback",
  );
  assertEquals(
    armedReads,
    0,
    "every neuron past the forwarded analysis deadline must be skipped before its Parquet read",
  );
  assertFalse(
    perfStats.analysisStalled,
    "analysisStalled must stay false when the analysis finishes by skipping past its deadline",
  );
});

Deno.test("analysisRaceBudgetMs takes the earlier of the per-chunk cap and the analysis deadline (Issue #4280)", () => {
  assertEquals(analysisRaceBudgetMs(120_000, 1_000, 14_800), 15_800);
  assertEquals(analysisRaceBudgetMs(100, 50, 600_000), 150);
  assertEquals(analysisRaceBudgetMs(0, 1_000, 500), 1_500);
  assertEquals(analysisRaceBudgetMs(0, 1_000, Infinity), 0);
  assertEquals(analysisRaceBudgetMs(120_000, 1_000, -5), 1_000);
  assertEquals(analysisRaceBudgetMs(120_000, 1_000, NaN), 121_000);
  assertEquals(analysisRaceBudgetMs(120_000, -7, 14_800), 14_800);
  // An expired deadline with zero grace still races, firing at once, rather
  // than returning 0 which means "no race".
  assertEquals(analysisRaceBudgetMs(120_000, 0, -5), 1);
  assertEquals(analysisRaceBudgetMs(0, 0, -5), 1);
});
