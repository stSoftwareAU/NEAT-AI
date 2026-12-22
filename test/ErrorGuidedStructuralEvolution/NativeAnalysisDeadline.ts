/**
 * Issue #4280: the native path awaits the combined analysis and then loads
 * records per neuron for the squash analysis, so either call never settling
 * would hold the whole request forever. A discovery past its analysis deadline
 * must still answer. A stuck squash keeps the native candidates already mapped
 * for the chunk; a stuck combined analysis stops the loop before any mapping.
 * A squash that the deadline stops by itself, inside the race grace, must not
 * be reported as `completed`.
 */
import { assert, assertEquals, assertFalse, assertRejects } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { CandidateSynapse } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { runAnalysisLoop } from "@architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts";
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
      { uuid: "nad-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "nad-b", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "nad-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "nad-b", weight: -0.5 },
      { fromUUID: "nad-a", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "nad-b", toUUID: "output-0", weight: -0.25 },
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

type Squashes = DiscoverStructure["analyzeSelectedNeuronsSquashes"];
type Mapper = DiscoverStructure["mapRustAnalysisCandidates"];
type Ensure = DiscoverStructure["ensureRustCombinedAnalysis"];

/** The candidate the mapped native bundle carries, recognisable in the result. */
const MAPPED_CANDIDATE = {
  fromNeuronUuid: "input-0",
  toNeuronUuid: "nad-b",
  weight: 0.125,
  comment: "native-mapped-candidate-4280",
} as unknown as CandidateSynapse;

interface Outcome {
  readonly answered: boolean;
  readonly analysisOutcome?: string;
  readonly result?: DiscoverResult;
  readonly warnings: string[];
  readonly error?: unknown;
}

/** Hang bound for the whole call, not a measurement. */
const WATCHDOG_MS = 10_000;

interface RunHooks {
  readonly ensure?: () => ReturnType<Ensure>;
  /** Neuron uuids the first focus selection returns; defaults to runtime id 1. */
  readonly focusUuids?: string[];
  readonly readDiscoveryRecords?: DiscoverStructureDeps["readDiscoveryRecords"];
  /**
   * Run on the production clock: the loop reads the structure's own analysis
   * deadline, set this many seconds ahead, instead of the fixed test clock.
   */
  readonly analysisSeconds?: number;
  readonly perChunkGraceMs?: number;
}

/** `squash` of `undefined` runs the real squash analysis. */
async function run(
  squash: (() => ReturnType<Squashes>) | undefined,
  hooks: RunHooks = {},
): Promise<Outcome> {
  await initWasmForTests();
  const creature = makeTestCreature();
  const tempParquetPath = await Deno.makeTempFile({
    prefix: "native-analysis-deadline-",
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
    readDiscoveryRecords: hooks.readDiscoveryRecords ??
      (() => ({ success: true, records: [] })),
  };
  const structure = new DiscoverStructure(creature, 600, 100, deps);
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(), neuronPromises);
  await structure.flushRustRecording();

  // Runtime ids are derived from the uuid, so resolve them rather than guess.
  const focus = hooks.focusUuids?.map((uuid) => {
    const neuron = creature.neurons.find((n) => n.uuid === uuid);
    assert(neuron, `no neuron ${uuid}`);
    return neuron.id;
  }) ?? [1];
  let selections = 0;
  structure.selectNeuronsWeightedByError = () =>
    Promise.resolve(++selections === 1 ? focus : []);
  structure.ensureRustCombinedAnalysis =
    (hooks.ensure ?? (() =>
      Promise.resolve({
        success: true,
        truncated: false,
      }))) as unknown as Ensure;
  structure.mapRustAnalysisCandidates = (() => ({
    helpfulSynapses: [MAPPED_CANDIDATE],
    helpfulNeurons: [],
    coordinatedStructuralCandidates: [],
  })) as unknown as Mapper;
  if (squash) {
    structure.analyzeSelectedNeuronsSquashes = squash as unknown as Squashes;
  }

  const config = createNeatConfig({
    discoveryAnalysisTimeoutMinutes: 10,
    discoveryMaxNeurons: 3,
    discoveryAnalysisChunkSize: 1,
    discoveryAnalysisPerChunkMaxMs: 0,
  });
  const perfStats = new DiscoveryPerformanceStats();
  const phaseDiagnostics = new PhaseDiagnostics("analysis");
  const deadlineAheadMs = 50;
  const productionClock = hooks.analysisSeconds !== undefined;
  structure.extendTimeoutForAnalysis(hooks.analysisSeconds ?? 600);
  const clock = productionClock ? {} : {
    now: () => 1_000,
    getTimeoutTS: () => 1_000 + deadlineAheadMs,
  };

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
          ID: "T-4280-squash",
          config,
          discoveryMaxNeurons: 3,
          costOfGrowth: 0,
          analysisChunkSize: 1,
          perChunkMaxMs: 0,
          perChunkGraceMs: hooks.perChunkGraceMs ?? 10,
          getTimeoutTS: () => structure.getTimeoutTS(),
          ...clock,
          refreshAnalysisTimeout: () => {},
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
      result: result.r,
      warnings,
    };
  } finally {
    clearTimeout(watchdog);
    setLogger(original);
    await structure.cleanUp();
    try {
      await Deno.remove(tempParquetPath);
    } catch {
      // Ignore cleanup failures
    }
  }
}

const squashWarn = (o: Outcome) =>
  o.warnings.filter((m) => m.includes("squash analysis still running"));

Deno.test("runAnalysisLoop answers past the deadline when the native squash analysis never settles", async () => {
  const outcome = await run(() => new Promise(() => {}));
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(outcome.analysisOutcome, "stalled");
  assert(
    squashWarn(outcome).length > 0,
    `expected a 'squash analysis still running' WARN: ${
      JSON.stringify(outcome.warnings)
    }`,
  );
  assert(
    outcome.result?.addHelpfulSynapses?.includes(MAPPED_CANDIDATE),
    "the native candidates already mapped were dropped",
  );
});

Deno.test("runAnalysisLoop completes without a squash WARN when the native squash analysis settles", async () => {
  const outcome = await run(() => Promise.resolve([]));
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(squashWarn(outcome), []);
  assert(
    outcome.analysisOutcome !== "stalled",
    `a settled squash must not stall, got ${outcome.analysisOutcome}`,
  );
  assertEquals(outcome.analysisOutcome, "completed");
});

Deno.test("runAnalysisLoop still rejects with the squash error when it fails before the deadline", async () => {
  const outcome = await run(() => Promise.reject(new Error("squash exploded")));
  assert(outcome.answered, "runAnalysisLoop never answered");
  await assertRejects(
    () => Promise.reject(outcome.error),
    Error,
    "squash exploded",
  );
  assertFalse(
    squashWarn(outcome).length > 0,
    "a rejection must not be reported as a timeout",
  );
});

Deno.test("runAnalysisLoop answers past the deadline when the native combined analysis never settles", async () => {
  const outcome = await run(() => Promise.resolve([]), {
    ensure: () => new Promise(() => {}) as ReturnType<Ensure>,
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(outcome.analysisOutcome, "stalled");
  assert(
    outcome.warnings.some((m) =>
      m.includes("native combined analysis still running")
    ),
    `expected a 'native combined analysis still running' WARN: ${
      JSON.stringify(outcome.warnings)
    }`,
  );
  // The abandoned chunk contributes nothing: no mapped native candidate and
  // no squash candidate.
  assertEquals(outcome.result?.addHelpfulSynapses, undefined);
  assertEquals(outcome.result?.candidateSquashes, undefined);
});

Deno.test("runAnalysisLoop reports analysis-timeout when the native-path squash analysis stops itself at the deadline", async () => {
  // Real squash analysis on hidden neuron `nad-a`. Its record
  // read settles after the analysis deadline (2 s ahead) but well inside the
  // grace, so the squash stops itself at the deadline rather than being
  // abandoned by the race.
  let reads = 0;
  const outcome = await run(undefined, {
    focusUuids: ["nad-a"],
    analysisSeconds: 2,
    perChunkGraceMs: 10_000,
    readDiscoveryRecords: async () => {
      reads++;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      return { success: true, records: [] };
    },
  });
  assert(outcome.answered, "runAnalysisLoop never answered");
  assertEquals(outcome.error, undefined);
  assert(reads > 0, "the squash analysis never read its records");
  assertEquals(
    squashWarn(outcome),
    [],
    "the squash settled inside the grace, so the race must not fire",
  );
  assertEquals(
    outcome.analysisOutcome,
    "analysis-timeout",
    "a squash cut by the deadline must not be reported as completed",
  );
  assert(
    outcome.result?.addHelpfulSynapses?.includes(MAPPED_CANDIDATE),
    "the native candidates already mapped were dropped",
  );
});
