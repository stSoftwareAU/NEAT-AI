/**
 * Worker fixture for `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
 * (Issue #4280).
 *
 * Runs inside a real Deno Worker behind the production message loop
 * (`setupWorkerMessageLoop`). A `discover` request runs the real
 * `runAnalysisLoop` with native analysis unavailable, so the squash analysis is
 * the only one that does anything. It answers with a JSON report in
 * `echo.message`.
 *
 * A `discover` request without neurons has a squash analysis that never comes
 * back. One with a creature runs that creature, from a real recording through
 * the Rust library.
 *
 * An `echo` request never answers. The test uses it as a control: a worker
 * terminated with that request in flight could not be stopped cleanly.
 */
import { setupWorkerMessageLoop } from "@workers/workerEntryPoint.ts";
import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import type {
  RequestData,
  ResponseData,
} from "@multithreading/workers/WorkerHandler.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { runAnalysisLoop } from "@architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts";
import { analyseSquashes } from "@architecture/ErrorGuidedStructuralEvolution/SquashAnalysis.ts";
import { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** How long the analysis may take, when it never comes back. */
const BUDGET_MS = 1_000;
/** Grace past the analysis deadline. */
const GRACE_MS = 200;

/** What the worker reports back for a `discover` request. */
export interface FallbackDeadlineReport {
  /** Whether native analysis was attempted (and refused). */
  nativeAttempted: boolean;
  /** Whether the squash analysis began. */
  squashesBegan: boolean;
  /** Whether the loop gave the analysis up at its deadline. */
  stalled: boolean;
  /** The worker's `[discovery-analysis]` trace lines. */
  traceLines: string[];
  /**
   * Every other log line the worker emitted (capped at `MAX_LOG_LINES`), so a
   * run that never reaches native analysis shows why.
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

async function runFallbackAnalysis(
  supplied?: CreatureExport,
): Promise<FallbackDeadlineReport> {
  await initWasmForTests();
  const creature = supplied ? Creature.fromJSON(supplied) : makeCreature();
  creature.validate();
  CreatureUtil.makeUUID(creature);
  const traceLines: string[] = [];
  const logLines: string[] = [];
  const keep = (...args: unknown[]) => {
    const line = args.map(String).join(" ");
    if (line.includes("[discovery-analysis]")) traceLines.push(line);
    else if (logLines.length < MAX_LOG_LINES) logLines.push(line);
  };
  const logger: Logger = { debug: keep, info: keep, warn: keep, error: keep };

  let nativeAttempted = false;
  let squashesBegan = false;
  const gate = Promise.withResolvers<void>();
  const baseDirectory = await Deno.makeTempDir({
    prefix: "fallback-analysis-worker-",
  });
  const structure = new DiscoverStructure(creature, 600, 100, {
    // Native analysis is unavailable: every native analysis returns no result.
    analyzeParallel: () => {
      nativeAttempted = true;
      return null;
    },
    rankFocusNeurons: () => null,
    analyseSquashes: async (...how) => {
      squashesBegan = true;
      if (!supplied) await gate.promise;
      return await analyseSquashes(...how);
    },
  }, { baseDirectory });
  structure.configureLogging({ verbose: true, discoveryID: "worker-4280" });
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(creature.input), neuronPromises);
  await Promise.all(neuronPromises.values());
  await structure.flushRustRecording();

  const config = createNeatConfig({
    discoveryAnalysisTimeoutMinutes: 10,
    discoveryMaxNeurons: 1,
    discoveryAnalysisChunkSize: 1,
    discoveryAnalysisPerChunkMaxMs: 0,
  });
  structure.extendTimeoutForAnalysis(600);
  // Installed last: building the config also installs a logger.
  setLogger(logger);
  const perfStats = new DiscoveryPerformanceStats();
  // A loaded machine can need a while to choose the focus neurons, so the
  // short budget begins when the squash analysis does.
  const now = Date.now();
  try {
    await runAnalysisLoop(
      {
        ID: "worker-4280",
        config,
        discoveryMaxNeurons: 1,
        costOfGrowth: 0,
        analysisChunkSize: 1,
        perChunkMaxMs: 0,
        perChunkGraceMs: GRACE_MS,
        getTimeoutTS: () =>
          now + (nativeAttempted && !supplied ? BUDGET_MS : 60_000),
        refreshAnalysisTimeout: () => {},
        heapCriticalProbe: () => false,
      },
      structure,
      perfStats,
      new PhaseDiagnostics("analysis"),
    );
  } finally {
    gate.resolve();
    await structure.cleanUp();
    await Deno.remove(baseDirectory, { recursive: true });
  }
  return {
    nativeAttempted,
    squashesBegan,
    stalled: perfStats.analysisStalled,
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
