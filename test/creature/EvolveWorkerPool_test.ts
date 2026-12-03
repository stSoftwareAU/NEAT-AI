/**
 * GRQ #5815 — one slow worker init must not kill the evolveDir run.
 *
 * On an 8 GB swap-backed host, workers 1-4 initialised and worker-5 missed the
 * 60 s init handshake, although it had sent its start heartbeat. The evolveDir
 * loop re-threw that error, so one slow slot killed the whole run. The pool now
 * retires the failed slot and continues with the rest. Only when no slot
 * initialises does it throw the typed {@link WorkerInitFailedError}.
 */
import {
  assert,
  assertEquals,
  assertIsError,
  assertRejects,
  assertStrictEquals,
} from "@std/assert";
import type { Logger } from "@utils/Logger.ts";
import { SILENT_LOGGER } from "@utils/Logger.ts";
import {
  type EvolveWorkerHandle,
  initEvolveWorkers,
} from "@creature/EvolveWorkerPool.ts";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import type {
  BaseRequestData,
  BaseResponseData,
  WorkerInterface,
} from "@workers/WorkerInterface.ts";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import { buildWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";
import { resetWasmActivationInitDiagnostics } from "@wasm/WasmInitDiagnostics.ts";

/** The worker-5 failure quoted in the GRQ #5815 issue, verbatim in shape. */
const REAL_INIT_ERROR =
  "[WasmWorkerInit] Worker init: no response after 60s (worker=worker-5). " +
  "Parent-observed: handshakeMs=60000 parentStallMs=1099 loopBlockedMs=1389 " +
  "spawnToInitMs=280 workerError=none heartbeat=received heartbeatMs=54581";

/** A handle whose init either succeeds or rejects with a fixed error. */
class FakeWorker implements EvolveWorkerHandle {
  terminations = 0;

  constructor(
    readonly direct: boolean,
    private readonly initError: Error | undefined,
  ) {}

  waitUntilReady(): Promise<void> {
    return this.initError ? Promise.reject(this.initError) : Promise.resolve();
  }

  terminate(): void {
    this.terminations++;
  }
}

/** A logger that keeps `warn` calls and stays silent otherwise. */
function recordingLogger(): { logger: Logger; warnings: unknown[][] } {
  const warnings: unknown[][] = [];
  return {
    warnings,
    logger: {
      ...SILENT_LOGGER,
      warn: (...args: unknown[]) => {
        warnings.push(args);
      },
    },
  };
}

interface TestRequest extends BaseRequestData {
  initialize?: { payload: string };
}
interface TestResponse extends BaseResponseData {
  initialize?: { status: string };
}

/**
 * A worker that posts its start heartbeat (Issue #3771), then accepts the init
 * request and never answers it.
 */
class SilentWorker implements WorkerInterface<TestRequest> {
  private callBack: EventListener | null = null;

  addEventListener(
    _type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    this.callBack = listener as EventListener;
    // The child posts the heartbeat once its module has loaded, before any
    // init work, so the parent records receipt and the timeout reports it.
    queueMicrotask(() => {
      this.callBack?.(
        { data: buildWorkerHeartbeatMessage() } as unknown as Event,
      );
    });
  }

  postMessage(_data: TestRequest): void {
    // Never answers, so the real init handshake times out.
  }

  terminate(): void {
    this.callBack = null;
  }
}

/** The real init-handshake code path, driven by a worker that never answers. */
class SilentHandler extends WorkerHandlerBase<TestRequest, TestResponse> {
  runInit(timeoutMs: number, label: string): Promise<TestResponse> {
    return this.createInitSequence(
      { taskID: 1, initialize: { payload: "x" } },
      new Promise<never>(() => {}),
      timeoutMs,
      label,
    );
  }
}

/**
 * An evolve handle backed by the real handshake against a silent worker, with
 * a short timeout (the env floor is 1000 ms).
 */
class SilentInitHandle implements EvolveWorkerHandle {
  terminated = false;
  private readonly handler = new SilentHandler(
    new SilentWorker(),
    new Promise<never>(() => {}),
  );

  async waitUntilReady(): Promise<void> {
    await this.handler.runInit(1000, "worker-5");
  }

  terminate(): void {
    this.terminated = true;
    this.handler.terminate();
  }
}

Deno.test(
  "GRQ #5815: a slot whose init times out is retired and the healthy workers are kept",
  async () => {
    const initError = new Error(REAL_INIT_ERROR);
    const created: FakeWorker[] = [];
    const { logger, warnings } = recordingLogger();

    const ready = await initEvolveWorkers({
      threads: 5,
      nativeTrainingEnabled: true,
      preferDirect: false,
      logger,
      createWorker: () => {
        const failing = created.length === 4;
        const w = new FakeWorker(false, failing ? initError : undefined);
        created.push(w);
        return w;
      },
    });

    assertEquals(ready.length, 4);
    assertEquals(ready, created.slice(0, 4));
    assertEquals(created[4].terminations, 1);
    assertEquals(warnings.length, 1);
    assertStrictEquals(warnings[0][1], initError);
  },
);

Deno.test(
  "GRQ #5815: the real init handshake timing out retires only its own slot",
  async () => {
    resetWasmActivationInitDiagnostics();
    const healthy = new FakeWorker(false, undefined);
    const silent = new SilentInitHandle();
    const { logger, warnings } = recordingLogger();
    const handles: EvolveWorkerHandle[] = [healthy, silent];

    const ready = await initEvolveWorkers({
      threads: 2,
      nativeTrainingEnabled: true,
      preferDirect: false,
      logger,
      createWorker: () => handles.shift() as EvolveWorkerHandle,
    });

    assertEquals(ready, [healthy]);
    assert(silent.terminated);
    assertEquals(warnings.length, 1);
    const logged = warnings[0][1];
    assertIsError(logged, Error);
    assert(logged.message.includes("no response after"));
    assert(logged.message.includes("heartbeat=received"));
  },
);

Deno.test(
  "GRQ #5815: when every slot fails, throws a typed WorkerInitFailedError and terminates each worker",
  async () => {
    const created: FakeWorker[] = [];
    const { logger } = recordingLogger();

    const err = await assertRejects(
      () =>
        initEvolveWorkers({
          threads: 3,
          nativeTrainingEnabled: true,
          preferDirect: false,
          logger,
          createWorker: () => {
            const w = new FakeWorker(false, new Error(REAL_INIT_ERROR));
            created.push(w);
            return w;
          },
        }),
      WorkerInitFailedError,
    );

    assertEquals(err.name, "WorkerInitFailedError");
    assertEquals(err.failedSlots, 3);
    assertEquals(err.threads, 3);
    assert(err.message.includes("3 of 3"));
    assert(err.message.includes(REAL_INIT_ERROR));
    assertEquals(created.length, 3);
    for (const w of created) assertEquals(w.terminations, 1);
  },
);

Deno.test(
  "GRQ #5815: non-native failed init falls back to a direct worker for that slot",
  async () => {
    const created: FakeWorker[] = [];
    const { logger, warnings } = recordingLogger();

    const ready = await initEvolveWorkers({
      threads: 2,
      nativeTrainingEnabled: false,
      preferDirect: false,
      logger,
      createWorker: (direct: boolean) => {
        // The non-direct attempt fails; the direct fallback succeeds.
        const w = new FakeWorker(
          direct,
          direct ? undefined : new Error(REAL_INIT_ERROR),
        );
        created.push(w);
        return w;
      },
    });

    assertEquals(ready.length, 2);
    assert(ready.every((w) => w.direct));
    assertEquals(warnings.length, 2);
  },
);
