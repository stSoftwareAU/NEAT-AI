/**
 * What a handler of a Deno worker needs: its start, its tasks and its end.
 *
 * Only `EpisodeWorkerHandler.ts` still uses it. It goes with the episode workers
 * (Issue #4508); evolution runs on Rust threads (Issue #4502).
 *
 * @module
 */

import type {
  BaseRequestData,
  BaseResponseData,
  WorkerInterface,
} from "@workers/WorkerInterface.ts";
import { getLogger } from "@utils/Logger.ts";
import { isWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import {
  formatWorkerInitDiagnostics,
  formatWorkerInitTimeout,
  getLastWasmActivationInitDiagnostics,
} from "@wasm/WasmInitDiagnostics.ts";

/** One request that has no answer yet (GRQ #4489). */
interface PendingTask<TResponse> {
  /** `Date.now()` at dispatch, so a failure can report how long it ran. */
  readonly startedAtMs: number;
  readonly resolve: (result: TResponse) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Worker → owning-handler routing for worker-level error events
 * (GRQ #4489).
 *
 * The `error`/`messageerror` listeners are attached in
 * {@link WorkerHandlerBase.createWorkerOrMock}, a static method that runs
 * *before* the handler exists, and their only effect used to be rejecting the
 * init promise. After init that left a crashed worker's in-flight tasks
 * pending forever. The handler registers itself here in its constructor so the
 * spawn-site listeners can reach it for the rest of the worker's life.
 *
 * A `WeakMap` keyed by the worker keeps the reference collectable with the
 * worker itself.
 */
const workerErrorSinks = new WeakMap<object, (error: Error) => void>();

// Real workers can dispatch (and drop) messages while top-level module awaits
// are still running. Their existing loaded heartbeat is the admission barrier.
// Direct MockWorkers have no asynchronous module bootstrap and need no barrier.
const workerModuleReady = new WeakMap<object, Promise<void>>();

/**
 * Deliver a worker-level error to the handler that owns `worker`.
 *
 * Exported for the spawn-site listeners and for tests that simulate a worker
 * crash; a no-op when no handler has registered for that worker.
 */
export function notifyWorkerError(worker: object, error: Error): void {
  workerErrorSinks.get(worker)?.(error);
}

let globalWorkerID = 0;

/**
 * `performance.now()` at which each worker was spawned, keyed by the worker
 * itself (GRQ #4238).
 *
 * The handshake clock must start at the init request, not at the spawn — but
 * the gap between the two is parent-side work (WASM payload load, scheduling)
 * that an operator needs to see, and burying it inside `handshakeMs` is
 * exactly how a 60s deadline came to report 14m 55s. A `WeakMap` keeps the
 * timestamp off the worker object and lets it be collected with the worker.
 */
const workerSpawnAtMs = new WeakMap<object, number>();

/** Record the spawn instant for `worker`. */
function recordWorkerSpawn(worker: object): void {
  workerSpawnAtMs.set(worker, performance.now());
}

/**
 * Milliseconds from `worker`'s spawn to now, or `undefined` when the spawn
 * instant was not observed (e.g. a worker supplied directly by a test).
 */
function msSinceSpawn(worker: object): number | undefined {
  const spawnAt = workerSpawnAtMs.get(worker);
  return spawnAt === undefined
    ? undefined
    : Math.max(0, performance.now() - spawnAt);
}

/**
 * How often the parent samples its own event loop during a handshake
 * (GRQ #4238), derived from the deadline so short test timeouts still sample.
 */
function loopSampleIntervalMs(timeoutMs: number): number {
  return Math.max(10, Math.min(1000, Math.floor(timeoutMs / 4)));
}

/** Default getter so callers can inject a hermetic env in tests. */
function defaultEnvGet(key: string): string | undefined {
  try {
    return Deno.env.get(key);
  } catch {
    // No --allow-env: behave as if unset rather than throwing.
    return undefined;
  }
}

/**
 * Reads the worker init timeout from the environment.
 *
 * Used by the handler and by the worker's entry point.
 * Defaults to 60 seconds; configurable via NEAT_AI_WORKER_INIT_TIMEOUT_MS.
 *
 * @param getEnv - Environment lookup (defaults to `Deno.env`); injected by
 *   tests so they never mutate the shared process environment (Issue #4034).
 */
export function getInitTimeoutMs(
  getEnv: (key: string) => string | undefined = defaultEnvGet,
): number {
  const v = getEnv("NEAT_AI_WORKER_INIT_TIMEOUT_MS");
  if (v === undefined || v === "") return 60_000;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 1000 ? n : 60_000;
}

/** Starts one worker, sends it tasks and ends it. */
export abstract class WorkerHandlerBase<
  TRequest extends BaseRequestData,
  TResponse extends BaseResponseData,
> {
  /** The underlying worker implementation */
  protected worker: WorkerInterface<TRequest>;

  /** Counter for generating unique task IDs */
  protected taskID = 1;
  /** Unique identifier for this worker instance */
  protected workerID = ++globalWorkerID;
  /** The tasks without an answer, by number. */
  private readonly pending = new Map<number, PendingTask<TResponse>>();
  /** `Date.now()` when it last became busy. */
  private busySinceMs = 0;
  /** For how long it was busy before that, in milliseconds. */
  private busyMs = 0;
  /** Promise that resolves once the worker is initialised */
  protected ready: Promise<TResponse>;
  /** Captured worker error during initialisation (if any). */
  protected initWorkerError?: Error;
  /**
   * `performance.now()` at which the child's start heartbeat arrived, or
   * `undefined` when it never did (Issue #3771). This is what separates a
   * child that never started from one that started and then stalled.
   */
  private heartbeatAtMs?: number;

  /**
   * Creates a new WorkerHandlerBase.
   *
   * @param worker - The underlying worker implementation
   * @param initReady - Promise that resolves once the worker is initialised
   */
  constructor(
    worker: WorkerInterface<TRequest>,
    initReady: Promise<TResponse>,
  ) {
    this.worker = worker;

    this.worker.addEventListener("message", (message) => {
      const me = message as MessageEvent;
      // Issue #3771: the child's start heartbeat is not a task response —
      // take it off the wire before task routing, which asserts a callback
      // exists for every message it sees.
      if (isWorkerHeartbeatMessage(me.data)) {
        this.heartbeatAtMs = performance.now();
        return;
      }
      this.handleCallback(me.data as TResponse);
    });

    // GRQ #4489: let the spawn-site error listeners reach this instance, so a
    // worker that dies after init fails its in-flight tasks instead of
    // stranding them.
    workerErrorSinks.set(this.worker as object, (error: Error) => {
      this.onWorkerError(error);
    });

    this.ready = initReady;
  }

  /**
   * Handle a worker-level `error`/`messageerror` event (GRQ #4489).
   *
   * A worker that crashed cannot answer, so its tasks fail with the crash as the
   * cause, and it ends.
   */
  private onWorkerError(error: Error): void {
    for (const [taskID, task] of [...this.pending]) {
      this.end(taskID);
      const failure = new WorkerTaskCancelledError({
        taskID,
        workerID: this.workerID,
        elapsedMs: Date.now() - task.startedAtMs,
        reason: `worker error event: ${error.message}`,
        cause: error,
      });
      getLogger().warn(failure.message);
      task.reject(failure);
    }
    this.worker.terminate();
  }

  /**
   * Creates a real Deno Worker or MockWorker and attaches error listeners.
   */
  protected static createWorkerOrMock<TReq extends BaseRequestData>(
    direct: boolean,
    workerUrl: string,
    workerName: string,
    mockFactory: () => WorkerInterface<TReq>,
    onInitError: (err: Error) => void,
  ): WorkerInterface<TReq> {
    if (direct) {
      const mock = mockFactory();
      recordWorkerSpawn(mock as object);
      return mock;
    }

    const worker = new Worker(workerUrl, {
      type: "module",
      name: workerName,
    }) as unknown as WorkerInterface<TReq>;

    workerModuleReady.set(
      worker as object,
      new Promise<void>((resolve) => {
        const onLoaded = (event: MessageEvent) => {
          const data = event.data;
          if (
            isWorkerHeartbeatMessage(data) &&
            data.neatAiWorkerHeartbeat.phase === "loaded"
          ) {
            (worker as unknown as Worker).removeEventListener(
              "message",
              onLoaded,
            );
            resolve();
          }
        };
        worker.addEventListener("message", onLoaded as EventListener);
      }),
    );

    // GRQ #4238: the spawn instant, so the init diagnostics can report the
    // spawn→init gap as its own field instead of folding it into handshakeMs.
    recordWorkerSpawn(worker as object);

    worker.addEventListener("error", (e) => {
      const ev = e as ErrorEvent;
      const msg = [
        `Worker error event during init (${workerName})`,
        `script=${workerUrl}`,
        ev.message ? `message=${ev.message}` : null,
        ev.filename ? `file=${ev.filename}:${ev.lineno}:${ev.colno}` : null,
      ].filter(Boolean).join(" | ");
      const err = new Error(msg, { cause: ev.error });
      onInitError(err);
      // GRQ #4489: after init, `onInitError` is a no-op — without this the
      // crash was logged and every in-flight task stayed pending forever.
      notifyWorkerError(worker, err);
      getLogger().error(msg, ev.error ?? ev);
    });

    worker.addEventListener("messageerror", (e) => {
      const msg =
        `Worker messageerror event during init (${workerName}) | script=${workerUrl}`;
      const err = new Error(msg, { cause: e });
      onInitError(err);
      notifyWorkerError(worker, err);
      getLogger().error(msg, e);
    });

    return worker;
  }

  /**
   * Creates an init sequence with timeout.
   *
   * Wraps a `makePromise` call with a timeout and races against an
   * init-error promise so that worker crashes during startup cause fast failure.
   *
   * Issue #3494: emits one compact, greppable `info` line per successful init
   * (the `[WasmWorkerInit]` contract — always on, never gated) and, on a
   * handshake timeout, embeds the parent-observed phase breakdown in the
   * thrown error message so the stall is diagnosable from the log alone.
   *
   * @param workerLabel - Stable label for the worker slot (e.g. `worker-3`),
   *   used in the diagnostics line. Defaults to `worker-<workerID>`.
   */
  protected createInitSequence(
    initRequest: TRequest,
    initErrorPromise: Promise<never>,
    timeoutMs: number,
    workerLabel: string = `worker-${this.workerID}`,
  ): Promise<TResponse> {
    // Elapsed-time measurement (parent-observed handshake), not a wall-clock
    // instant — `performance.now()` is the correct tool per project policy.
    // GRQ #4238: the spawn→init gap is measured separately so it can never be
    // billed to the handshake.
    const spawnToInitMs = msSinceSpawn(this.worker as object);
    const startMs = performance.now();

    // GRQ #4238: sample the parent's own event loop for the length of the
    // handshake. A parent that blocks and recovers before the deadline never
    // shows up as timer overshoot, yet it could not have received the child's
    // heartbeat while blocked — without this the parent's stall is misread as
    // "the child never started".
    const sampleMs = loopSampleIntervalMs(timeoutMs);
    let lastTickMs = startMs;
    let loopBlockedMs = 0;
    const observeLoop = (): number => {
      const now = performance.now();
      loopBlockedMs = Math.max(loopBlockedMs, now - lastTickMs - sampleMs);
      lastTickMs = now;
      return loopBlockedMs;
    };
    const watchdogId = setInterval(observeLoop, sampleMs);
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let acceptingInit = true;
    const stopTimers = () => {
      acceptingInit = false;
      clearInterval(watchdogId);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    };

    const initSequence = async (): Promise<TResponse> =>
      await new Promise<TResponse>((resolve, reject) => {
        timeoutId = setTimeout(
          () =>
            reject(
              new Error(
                formatWorkerInitTimeout({
                  workerLabel,
                  timeoutMs,
                  elapsedMs: performance.now() - startMs,
                  wasm: getLastWasmActivationInitDiagnostics(),
                  workerError: this.initWorkerError,
                  // Clamped: a heartbeat that beat the init request to the
                  // parent is 0 ms into the handshake, never negative.
                  heartbeatMs: this.heartbeatAtMs === undefined
                    ? undefined
                    : Math.max(0, this.heartbeatAtMs - startMs),
                  // Fold in the block that delayed this very callback.
                  loopBlockedMs: observeLoop(),
                  spawnToInitMs,
                }),
              ),
            ),
          timeoutMs,
        );
        const loaded = workerModuleReady.get(this.worker as object);
        if (loaded) {
          loaded.then(() => {
            // A late heartbeat must not dispatch work after timeout or error.
            if (acceptingInit) {
              this.makePromise(initRequest).then(resolve, reject);
            }
          }, reject);
        } else {
          this.makePromise(initRequest).then(resolve, reject);
        }
      });

    // `finally` also clears the timers when `initErrorPromise` wins the race —
    // previously that path left the init timeout pending.
    return Promise.race([initSequence(), initErrorPromise])
      .finally(stopTimers)
      .then((result) => {
        // Normal path: one always-on structured line per worker init.
        getLogger().info(
          formatWorkerInitDiagnostics({
            workerLabel,
            handshakeMs: performance.now() - startMs,
            wasm: getLastWasmActivationInitDiagnostics(),
            workerError: this.initWorkerError,
          }),
        );
        return result;
      });
  }

  /**
   * Wait until the worker has completed initialisation.
   *
   * Useful to avoid cold-cache download storms when creating many workers.
   */
  waitUntilReady(): Promise<void> {
    return this.ready.then(() => undefined);
  }

  /** Whether a task has no answer yet. */
  isBusy(): boolean {
    return this.pending.size > 0;
  }

  /** For how long it had tasks so far, in milliseconds. */
  getCumulativeBusyMs(): number {
    return this.busyMs;
  }

  /** Gives an answer to whoever waits for it. After {@link terminate} nobody does. */
  private handleCallback(data: TResponse): void {
    const task = this.pending.get(data.taskID);
    if (!task) return;
    this.end(data.taskID);
    task.resolve(data);
  }

  private end(taskID: number): void {
    this.pending.delete(taskID);
    if (!this.isBusy()) this.busyMs += Date.now() - this.busySinceMs;
  }

  private begin(data: TRequest): Promise<TResponse> {
    const { promise, resolve, reject } = Promise.withResolvers<TResponse>();
    const startedAtMs = Date.now();
    if (!this.isBusy()) this.busySinceMs = startedAtMs;
    this.pending.set(data.taskID, { startedAtMs, resolve, reject });
    return promise;
  }

  /** Sends a request at once. */
  protected makePromise(data: TRequest): Promise<TResponse> {
    const answer = this.begin(data);
    this.worker.postMessage(data);
    return answer;
  }

  /**
   * Sends a request once the worker is ready. It counts as busy from now on. The
   * request fails when the worker did not start.
   */
  protected makePromiseDeferred(data: TRequest): Promise<TResponse> {
    const answer = this.begin(data);
    this.ready.then(() => this.worker.postMessage(data)).catch((error) => {
      const task = this.pending.get(data.taskID);
      if (!task) return;
      this.end(data.taskID);
      task.reject(error instanceof Error ? error : new Error(String(error)));
    });
    return answer;
  }

  /**
   * Ends the worker. What it still had to do is lost, and the log says so
   * (GRQ #4489).
   */
  terminate(): void {
    if (this.pending.size > 0) {
      getLogger().warn(
        `[worker-${this.workerID}] terminated with ${this.pending.size} ` +
          `task(s) still in flight (${
            Array.from(this.pending.keys()).join(", ")
          }) — their results are lost (GRQ #4489)`,
      );
    }
    for (const taskID of [...this.pending.keys()]) this.end(taskID);
    this.worker.terminate();
  }
}
