/**
 * Issue #4280: focus selection inside `runAnalysisLoop` can wait on native
 * ranking whose promise never settles. A discovery past its analysis deadline
 * must still answer, so the selection is raced against the deadline + grace.
 */
import { assert, assertEquals, assertFalse, assertRejects } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import {
  type ParallelAnalysisFn,
  runAnalysisLoop,
} from "@architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

// Hidden neuron uuids are file-unique so the content-derived .discovery/<uuid> directory is not shared with other test files under --parallel (Issue #4280).
function makeTestCreature(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "fsd-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "fsd-b", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "fsd-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "fsd-b", weight: -0.5 },
      { fromUUID: "fsd-a", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "fsd-b", toUUID: "output-0", weight: -0.25 },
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

type Selection = DiscoverStructure["selectNeuronsWeightedByError"];

interface Outcome {
  readonly answered: boolean;
  readonly analysisOutcome?: string;
  readonly warnings: string[];
  readonly error?: unknown;
}

/** Hang bound for the whole call, not a measurement. */
const WATCHDOG_MS = 10_000;

async function run(options: {
  readonly selection: (call: number) => ReturnType<Selection>;
  readonly deadlineAheadMs: number;
  readonly runParallelAnalysis?: ParallelAnalysisFn;
}): Promise<Outcome> {
  await initWasmForTests();
  const creature = makeTestCreature();
  const tempParquetPath = await Deno.makeTempFile({
    prefix: "focus-selection-deadline-",
    suffix: ".parquet",
  });
  const deps: Partial<DiscoverStructureDeps> = {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: () => ({ success: true, file: tempParquetPath }),
    mergeDiscoveryParquet: () => ({
      success: true,
      outputFile: tempParquetPath,
    }),
    analyzeParallel: () => null,
    readDiscoveryRecords: () => ({ success: true, records: [] }),
  };
  const structure = new DiscoverStructure(creature, 600, 100, deps);
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(), neuronPromises);
  await structure.flushRustRecording();

  let calls = 0;
  structure.selectNeuronsWeightedByError = () => options.selection(++calls);

  const config = createNeatConfig({
    discoveryAnalysisTimeoutMinutes: 10,
    discoveryMaxNeurons: 3,
    discoveryAnalysisChunkSize: 1,
    discoveryAnalysisPerChunkMaxMs: 0,
  });
  const perfStats = new DiscoveryPerformanceStats();
  const phaseDiagnostics = new PhaseDiagnostics("analysis");
  // A fixed clock keeps the deadline from drifting with real time.
  const deadlineMs = 1_000 + options.deadlineAheadMs;
  structure.extendTimeoutForAnalysis(600);

  const warnings: string[] = [];
  const original = getLogger();
  const capturing: Logger = {
    debug: () => {},
    info: () => {},
    warn: (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    },
    error: () => {},
  };
  setLogger(capturing);

  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      runAnalysisLoop(
        {
          ID: "T-4280-focus",
          config,
          discoveryMaxNeurons: 3,
          costOfGrowth: 0,
          analysisChunkSize: 1,
          perChunkMaxMs: 0,
          perChunkGraceMs: 10,
          now: () => 1_000,
          getTimeoutTS: () => deadlineMs,
          refreshAnalysisTimeout: () => {},
          runParallelAnalysis: options.runParallelAnalysis,
          heapCriticalProbe: () => false,
        },
        structure,
        perfStats,
        phaseDiagnostics,
      ).then(
        (r) => ({ r }),
        (error: unknown) => ({ error }),
      ),
      new Promise<"watchdog">((resolve) => {
        watchdog = setTimeout(() => resolve("watchdog"), WATCHDOG_MS);
      }),
    ]);
    if (result === "watchdog") return { answered: false, warnings };
    if ("error" in result) {
      return { answered: true, warnings, error: result.error };
    }
    return {
      answered: true,
      analysisOutcome: result.r.analysisOutcome,
      warnings,
    };
  } finally {
    clearTimeout(watchdog);
    setLogger(original);
    // Cleanup could wait on abandoned work; the selections here hold none.
    await structure.cleanUp();
    try {
      await Deno.remove(tempParquetPath);
    } catch {
      // Ignore cleanup failures
    }
  }
}

const focusWarn = (o: Outcome) =>
  o.warnings.filter((m) => m.includes("focus selection"));

Deno.test("runAnalysisLoop answers past the deadline when focus selection never settles", async () => {
  const outcome = await run({
    selection: () => new Promise(() => {}),
    deadlineAheadMs: 50,
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(outcome.analysisOutcome, "analysis-timeout");
  assert(
    focusWarn(outcome).length > 0,
    `expected a 'focus selection' WARN: ${JSON.stringify(outcome.warnings)}`,
  );
});

Deno.test("runAnalysisLoop completes without a focus selection WARN when selection settles", async () => {
  const outcome = await run({
    selection: () => Promise.resolve([]),
    deadlineAheadMs: 50,
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(outcome.analysisOutcome, "completed");
  assertEquals(focusWarn(outcome), []);
});

Deno.test("runAnalysisLoop still rejects with the selection error when selection fails before the deadline", async () => {
  const outcome = await run({
    selection: () => Promise.reject(new Error("selection exploded")),
    deadlineAheadMs: 5_000,
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  await assertRejects(
    () => Promise.reject(outcome.error),
    Error,
    "selection exploded",
  );
  assertFalse(
    focusWarn(outcome).some((m) => m.includes("still running")),
    "a rejection must not be reported as a timeout",
  );
});

Deno.test("runAnalysisLoop answers when a retry pass's focus selection never settles", async () => {
  const outcome = await run({
    selection: (call) =>
      call === 1 ? Promise.resolve([1]) : new Promise(() => {}),
    runParallelAnalysis: () =>
      Promise.resolve([undefined, undefined, undefined, undefined, undefined]),
    deadlineAheadMs: 300,
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  assert(
    focusWarn(outcome).length > 0,
    `expected a 'focus selection' WARN: ${JSON.stringify(outcome.warnings)}`,
  );
  assert(
    outcome.analysisOutcome !== "analysis-timeout",
    `the first pass ran to its end, got ${outcome.analysisOutcome}`,
  );
});
