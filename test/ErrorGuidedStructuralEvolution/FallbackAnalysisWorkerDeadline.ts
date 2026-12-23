/**
 * A discovery Worker on the native-analysis-unavailable path answers by its
 * analysis deadline plus grace, and terminates cleanly (Issue #4280).
 *
 * On GRQ-7 (`NEAT_AI_DISCOVERY_GPU=off`) a discovery worker went quiet in the
 * squash / harmful-neuron analysis, never answered, and was terminated at
 * teardown with "their results are lost" and "could not be stopped". This test
 * runs the real analysis loop inside a real Deno Worker, behind the production
 * message loop, with one focus neuron whose synchronous squash / harmful
 * compute outlasts the deadline (see the fixture for the fake clock). It then
 * terminates the worker the way teardown does and asserts it could be stopped.
 * A `discover` request that is never answered fails the test at the hang bound.
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  RequestData,
  ResponseData,
} from "@multithreading/workers/WorkerHandler.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import {
  type FallbackDeadlineReport,
  FIXTURE_GRACE_MS,
  FIXTURE_RECORD_COUNT,
} from "./fixtures/FallbackAnalysisDeadlineWorker.ts";
import { makeDeepLayeredCreature } from "../fixtures/DeepLayeredCreature.ts";

class FixtureHandler extends WorkerHandlerBase<RequestData, ResponseData> {
  constructor(worker: Worker) {
    super(worker, Promise.resolve({ taskID: 0, duration: 0 }));
  }
  send(data: Omit<RequestData, "taskID">): Promise<ResponseData> {
    const taskID = this.taskID++;
    return this.makePromise({ ...data, taskID } as RequestData);
  }
}

/**
 * Spawn the fixture worker and wait for its `loaded` heartbeat: a request
 * posted before the message loop is installed is never seen.
 */
async function spawnFixtureWorker(): Promise<FixtureHandler> {
  const worker = new Worker(
    new URL("./fixtures/FallbackAnalysisDeadlineWorker.ts", import.meta.url)
      .href,
    { type: "module" },
  );
  const loaded = Promise.withResolvers<void>();
  worker.addEventListener("message", (event) => {
    if (event.data?.neatAiWorkerHeartbeat?.phase === "loaded") {
      loaded.resolve();
    }
  });
  const handler = new FixtureHandler(worker);
  await loaded.promise;
  return handler;
}

/**
 * Real-time bound on a fixture worker's answer. A hang bound, not a
 * measurement: an answered request takes seconds, so only a worker that has
 * gone silent reaches it. It stays inside the repository's 120 s per-test
 * budget (CONTRIBUTING.md).
 */
const HANG_BOUND_MS = 90_000;

/**
 * Send a `discover` request and return the worker's report. Throws once the
 * hang bound passes, so a worker stuck in synchronous code fails the test
 * instead of hanging it.
 */
async function discoverReport(
  handler: FixtureHandler,
  creature: NonNullable<RequestData["discover"]>["creature"],
): Promise<FallbackDeadlineReport> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      handler.send({
        discover: {
          creature,
          config: {} as NonNullable<RequestData["discover"]>["config"],
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `the discovery worker never answered its request within ${HANG_BOUND_MS} ms (Issue #4280)`,
            ),
          );
        }, HANG_BOUND_MS);
      }),
    ]);
    assertEquals(response.error, undefined);
    return JSON.parse(response.echo!.message) as FallbackDeadlineReport;
  } finally {
    clearTimeout(timer);
  }
}

function captureWarnings(): { warnings: string[]; restore: () => void } {
  const warnings: string[] = [];
  const original = getLogger();
  const logger: Logger = {
    ...original,
    warn: (...args: unknown[]) => warnings.push(args.map(String).join(" ")),
  };
  setLogger(logger);
  return { warnings, restore: () => setLogger(original) };
}

Deno.test("discovery Worker with native analysis unavailable answers by the analysis deadline plus grace when a focus neuron's squash/harmful compute outlasts it, and terminates cleanly (Issue #4280)", async () => {
  const { warnings, restore } = captureWarnings();
  const handler = await spawnFixtureWorker();
  try {
    const report = await discoverReport(handler, {
      input: 2,
      output: 1,
      neurons: [],
      synapses: [],
    });

    // The fallback path really ran and reached the slow neuron's records.
    assert(
      report.nativeAttempted,
      `native analysis must have been refused; worker trace: ${
        JSON.stringify(report.traceLines)
      }; worker log: ${JSON.stringify(report.logLines)}`,
    );
    assert(
      report.armedReads >= 1,
      `the focus neuron's records must have been read, got ${report.armedReads}`,
    );
    // The compute really outlasted the deadline: without the in-compute
    // check it would run 20,000 fake ms past its start.
    assert(
      report.settledAtMs >= report.deadlineMs,
      `the compute must have outlasted the deadline (settled ${
        report.deadlineMs - report.settledAtMs
      } ms early)`,
    );
    assert(
      report.settledAtMs - report.deadlineMs <= FIXTURE_GRACE_MS,
      `the request must settle by the deadline plus its ${FIXTURE_GRACE_MS} ms grace, overran by ${
        report.settledAtMs - report.deadlineMs
      } ms of ${FIXTURE_RECORD_COUNT} ms of work`,
    );
    // Each analysis logged its entry and exit for the neuron.
    for (const kind of ["squash", "harmful-neuron"]) {
      const lines = report.traceLines.filter((line) =>
        line.includes(`analysis=${kind}`) && line.includes("neuron=hidden-a")
      );
      assert(
        lines.some((line) => line.includes("phase=entered")),
        `${kind} must log its entry: ${JSON.stringify(report.traceLines)}`,
      );
      assert(
        lines.some((line) =>
          line.includes("phase=exited") &&
          line.includes("outcome=skipped-deadline")
        ),
        `${kind} must log a deadline exit: ${
          JSON.stringify(report.traceLines)
        }`,
      );
    }
    assert(
      report.traceLines.some((line) => line.includes("stage=compute")),
      `one analysis must have been stopped inside its compute: ${
        JSON.stringify(report.traceLines)
      }`,
    );

    // Teardown: the answered worker terminates cleanly.
    handler.terminate();
    assertFalse(
      handler.couldNotBeStopped(),
      "an answered worker must terminate cleanly",
    );
    assertFalse(
      warnings.some((line) => line.includes("results are lost")),
      `no in-flight result may be lost: ${JSON.stringify(warnings)}`,
    );
  } finally {
    handler.terminate();
    restore();
  }
});

Deno.test("discovery Worker with native analysis unavailable finds a better squash on a deep layered creature, answers by the analysis deadline, and terminates cleanly (Issue #4280)", async () => {
  const { warnings, restore } = captureWarnings();
  const handler = await spawnFixtureWorker();
  try {
    const report = await discoverReport(
      handler,
      makeDeepLayeredCreature().exportJSON() as NonNullable<
        RequestData["discover"]
      >["creature"],
    );

    assert(
      report.nativeAttempted,
      `native analysis must have been refused; worker trace: ${
        JSON.stringify(report.traceLines)
      }; worker log: ${JSON.stringify(report.logLines)}`,
    );
    assert(
      report.armedReads >= 1,
      `the focus neuron's records must have been read, got ${report.armedReads}`,
    );
    // The candidate branch ran: the squash analysis exited with a candidate,
    // which it can only do after building the real neuron-impact estimator.
    assert(
      report.traceLines.some((line) =>
        line.includes("analysis=squash") && line.includes("phase=exited") &&
        line.includes("outcome=candidate")
      ),
      `the squash analysis must exit with a candidate: ${
        JSON.stringify(report.traceLines)
      }`,
    );
    assert(
      report.settledAtMs <= report.deadlineMs,
      `the request must settle by its analysis deadline, overran by ${
        report.settledAtMs - report.deadlineMs
      } ms`,
    );

    handler.terminate();
    assertFalse(
      handler.couldNotBeStopped(),
      "an answered worker must terminate cleanly",
    );
    assertFalse(
      warnings.some((line) => line.includes("results are lost")),
      `no in-flight result may be lost: ${JSON.stringify(warnings)}`,
    );
  } finally {
    handler.terminate();
    restore();
  }
});

Deno.test("discovery Worker terminated with an unanswered request cannot be stopped cleanly (control for Issue #4280)", async () => {
  const { warnings, restore } = captureWarnings();
  const handler = await spawnFixtureWorker();
  try {
    // The fixture never answers an echo request; settle it once dropped.
    const unanswered = handler.send({ echo: { message: "hang", ms: 0 } });
    unanswered.catch(() => {});
    handler.terminate();
    assert(
      handler.couldNotBeStopped(),
      "a worker terminated with a request in flight must report it",
    );
    assert(
      warnings.some((line) => line.includes("results are lost")),
      `the lost request must be named: ${JSON.stringify(warnings)}`,
    );
  } finally {
    restore();
  }
});
