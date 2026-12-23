/**
 * Worker fixture for `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
 * (Issue #4280).
 *
 * Runs inside a real Deno Worker behind the production message loop
 * (`setupWorkerMessageLoop`). A `discover` request runs the real
 * `runAnalysisLoop` with native analysis unavailable, so the JavaScript squash
 * and harmful-neuron fallback analyses run. Their synchronous compute is the
 * slow part: the worker's clock is a fake one that each `Date.now()` read
 * (the deadline checks inside the compute) moves forward, so one focus
 * neuron's compute outlasts the analysis deadline. The worker answers with a JSON report in `echo.message`.
 *
 * A `discover` request carrying a creature with neurons runs that creature
 * instead, with a clock that moves 1 fake ms per read: the deep layered
 * creature, where a better squash exists, so the candidate branch builds the
 * real neuron-impact estimator inside the worker.
 *
 * An `echo` request never answers. The test uses it as a control: a worker
 * terminated with that request in flight could not be stopped cleanly.
 */
import { stub } from "@std/testing/mock";
import { setupWorkerMessageLoop } from "@workers/workerEntryPoint.ts";
import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import type {
  RequestData,
  ResponseData,
} from "@multithreading/workers/WorkerHandler.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { runAnalysisLoop } from "@architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts";
import { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** Records the focus neuron's analyses read: 20,000 records, one deadline check per 1,024. */
export const FIXTURE_RECORD_COUNT = 20_000;
/** Analysis budget on the fake clock. */
export const FIXTURE_BUDGET_MS = 5_000;
/**
 * Fake milliseconds one clock read costs. Each analysis makes 20 deadline
 * checks over the 20,000 records, each costing several reads, so even one
 * analysis alone outlasts the 5,000 ms budget (as the base fixture's
 * per-squash-call clock did), while a single check's cost stays below the grace.
 */
const CHECK_STEP_MS = 250;
/** Grace past the analysis deadline: above one check's clock cost. */
export const FIXTURE_GRACE_MS = 2_000;

/** What the worker reports back for a `discover` request. */
export interface FallbackDeadlineReport {
  /** Fake-clock analysis deadline. */
  deadlineMs: number;
  /** Fake clock when the analysis loop returned. */
  settledAtMs: number;
  /** Parquet reads made once native analysis had been attempted. */
  armedReads: number;
  /** Whether native analysis was attempted (and refused). */
  nativeAttempted: boolean;
  /** The worker's `[discovery-analysis]` trace lines. */
  traceLines: string[];
  /**
   * Every other log line the worker emitted (capped at `MAX_LOG_LINES`), so a
   * run that never reaches native analysis shows why: the analysis loop logs
   * "focus selection still running" or "native combined analysis still
   * running" before it gives up, and those carry no `[discovery-analysis]`
   * prefix.
   */
  logLines: string[];
}

/** Cap on `logLines`, so a noisy run cannot flood the assertion message. */
const MAX_LOG_LINES = 100;

function makeCreature(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-a", weight: -0.5 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 0.5 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

function makeTrainingData(inputs: number): DataRecordInterface[] {
  const samples: DataRecordInterface[] = [];
  for (let i = 0; i < 20; i++) {
    samples.push({
      input: Float32Array.from(
        { length: inputs },
        (_, k) => ((i + k) % 20) / 20,
      ),
      output: Float32Array.from([i / 10]),
    });
  }
  return samples;
}

/** Fake milliseconds one clock read costs when the request supplies its creature. */
const SUPPLIED_CREATURE_STEP_MS = 1;
/**
 * Analysis budget on the fake clock for a supplied creature. The loop races
 * focus selection and the combined analysis with a real `setTimeout` of the
 * remaining budget plus grace, and this fixture's fake clock does not move
 * before the first armed read, so the budget is also real time. A loaded
 * runner can need longer than a 5 s budget to select focus on the deep
 * creature, which would answer before native analysis is attempted. Ten
 * minutes keeps the real-time race from firing first; the settle-by-deadline
 * assertion still holds because the fake clock advances 1 ms per read.
 */
const SUPPLIED_CREATURE_BUDGET_MS = 600_000;

async function runFallbackAnalysis(
  supplied?: CreatureExport,
): Promise<FallbackDeadlineReport> {
  await initWasmForTests();
  const creature = supplied ? Creature.fromJSON(supplied) : makeCreature();
  if (supplied) {
    creature.validate();
    CreatureUtil.makeUUID(creature);
  }
  const stepMs = supplied ? SUPPLIED_CREATURE_STEP_MS : CHECK_STEP_MS;
  const traceLines: string[] = [];
  const logLines: string[] = [];
  const keep = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    if (line.includes("[discovery-analysis]")) traceLines.push(line);
    else if (logLines.length < MAX_LOG_LINES) logLines.push(line);
  };
  const logger: Logger = { debug: keep, info: keep, warn: keep, error: keep };

  const records = Array.from({ length: FIXTURE_RECORD_COUNT }, (_, i) => ({
    "neuron_uuid": "hidden-a",
    "obs_index": i,
    activation: (i % 100) / 100,
    value: (i % 100) / 100,
    errors: [0.05],
  }));

  const tempParquetPath = await Deno.makeTempFile({
    prefix: "fallback-analysis-worker-",
    suffix: ".parquet",
  });
  let nativeAttempted = false;
  let armedReads = 0;
  const structure = new DiscoverStructure(creature, 600, 100, {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: () => ({ success: true, file: tempParquetPath }),
    mergeDiscoveryParquet: () => ({
      success: true,
      outputFile: tempParquetPath,
    }),
    // Native analysis is unavailable: every native analysis returns no result.
    analyzeParallel: () => {
      nativeAttempted = true;
      return null;
    },
    // Native ranking is refused too, as the real one does with no library
    // loaded (it returns null). Otherwise an installed Discovery library ranks
    // focus itself and picks output-0, not the slow neuron the test asserts on.
    rankFocusNeurons: () => null,
    readDiscoveryRecords: () => {
      // Focus selection reads before the chunk loop; keep those empty.
      if (!nativeAttempted) return { success: true, records: [] };
      armedReads++;
      return { success: true, records };
    },
  });
  structure.configureLogging({ verbose: true, discoveryID: "worker-4280" });
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(creature.input), neuronPromises);
  await structure.flushRustRecording();

  const config = createNeatConfig({
    discoveryAnalysisTimeoutMinutes: 10,
    discoveryMaxNeurons: 1,
    discoveryAnalysisChunkSize: 1,
    discoveryAnalysisPerChunkMaxMs: 0,
  });

  // From here on the worker's clock is fake. Squash maths runs inside WASM
  // and cannot be stubbed, so the synchronous compute is modelled by the
  // deadline checks themselves: each Date.now() read once the
  // focus neuron's records are loaded (one per
  // DEADLINE_CHECK_INTERVAL_RECORDS records) advances the clock by
  // CHECK_STEP_MS. A compute that never checked would not advance it at all.
  const startMs = 4_000_000_000_000;
  const deadlineMs = startMs +
    (supplied ? SUPPLIED_CREATURE_BUDGET_MS : FIXTURE_BUDGET_MS);
  let clock = startMs;
  const nowStub = stub(Date, "now", () => {
    // Only reads after the focus neuron's records were loaded are compute.
    if (armedReads > 0) clock += stepMs;
    return clock;
  });
  // The structure's own analysis timeout is read on the same fake clock.
  structure.extendTimeoutForAnalysis(600);
  let settledAtMs: number;
  // Installed last: building the config also installs a logger.
  setLogger(logger);
  try {
    await runAnalysisLoop(
      {
        ID: "worker-4280",
        config,
        discoveryMaxNeurons: 1,
        costOfGrowth: 0,
        analysisChunkSize: 1,
        perChunkMaxMs: 0,
        perChunkGraceMs: FIXTURE_GRACE_MS,
        now: () => clock,
        getTimeoutTS: () => deadlineMs,
        refreshAnalysisTimeout: () => {},
        heapCriticalProbe: () => false,
      },
      structure,
      new DiscoveryPerformanceStats(),
      new PhaseDiagnostics("analysis"),
    );
    settledAtMs = clock;
  } finally {
    nowStub.restore();
    await structure.cleanUp();
    await Deno.remove(tempParquetPath).catch(() => {});
  }
  return {
    deadlineMs,
    settledAtMs,
    armedReads,
    nativeAttempted,
    traceLines,
    logLines,
  };
}

if (import.meta.main) {
  setupWorkerMessageLoop<RequestData, ResponseData>({
    async process(data: RequestData): Promise<ResponseData> {
      if (data.discover) {
        const supplied = data.discover.creature as CreatureExport;
        const report = await runFallbackAnalysis(
          supplied.neurons.length > 0 ? supplied : undefined,
        );
        return {
          taskID: data.taskID,
          duration: 0,
          echo: { message: JSON.stringify(report) },
        };
      }
      // Control: a request that never answers.
      return await new Promise<ResponseData>(() => {});
    },
  }, buildWorkerErrorResponse);
}
