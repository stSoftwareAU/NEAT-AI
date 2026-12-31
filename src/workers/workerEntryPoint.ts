/**
 * The loop of a Deno worker: its messages, the time it has to start, and its
 * errors. Only `episodeWorker.ts` still uses it (Issue #4508).
 *
 * @module
 */

import type {
  BaseRequestData,
  BaseResponseData,
} from "@workers/WorkerInterface.ts";
import { getInitTimeoutMs } from "@workers/WorkerHandlerBase.ts";
import { buildWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";

/**
 * A processor that can handle worker requests.
 */
interface WorkerProcessor<
  TRequest extends BaseRequestData,
  TResponse extends BaseResponseData,
> {
  process(data: TRequest): Promise<TResponse>;
}

/**
 * Typed handle for the Deno Worker global scope.
 */
interface WorkerSelf<
  TRequest extends BaseRequestData,
  TResponse extends BaseResponseData,
> {
  onmessage: ((message: { data: TRequest }) => void) | null;
  postMessage: (data: TResponse) => void;
}

/**
 * Sets up the standard worker message loop.
 *
 * Handles:
 * - Init timeout (configurable via NEAT_AI_WORKER_INIT_TIMEOUT_MS)
 * - Routing messages to the processor
 * - Error handling via a caller-supplied error response builder
 *
 * @param processor - The domain-specific WorkerProcessor
 * @param buildErrorResponse - Creates a domain-appropriate error response
 */
export function setupWorkerMessageLoop<
  TRequest extends BaseRequestData & { initialize?: unknown },
  TResponse extends BaseResponseData,
>(
  processor: WorkerProcessor<TRequest, TResponse>,
  buildErrorResponse: (
    data: TRequest,
    error: unknown,
    durationMs: number,
  ) => TResponse,
): void {
  const INIT_TIMEOUT_MS = getInitTimeoutMs();
  const workerSelf = self as unknown as WorkerSelf<TRequest, TResponse>;

  // Announce the isolate is alive BEFORE any init work (Issue #3771). The
  // parent records receipt so a missed handshake can report whether the child
  // ever started — `heartbeat=none` (never started: spawn starvation or OOM)
  // versus `heartbeat=received` (started, then stalled). Emitting it here, at
  // the end of module evaluation, is the earliest point the child controls.
  workerSelf.postMessage(
    buildWorkerHeartbeatMessage("loaded") as unknown as TResponse,
  );

  workerSelf.onmessage = async function (message: { data: TRequest }) {
    const start = Date.now();
    try {
      let result: TResponse;
      if (message.data.initialize) {
        const timeoutPromise = new Promise<TResponse>((_, reject) => {
          setTimeout(
            () =>
              reject(
                new Error(
                  `Worker init timed out after ${
                    INIT_TIMEOUT_MS / 1000
                  }s (WASM may still be loading)`,
                ),
              ),
            INIT_TIMEOUT_MS,
          );
        });
        result = await Promise.race([
          processor.process(message.data),
          timeoutPromise,
        ]);
      } else {
        result = await processor.process(message.data);
      }
      workerSelf.postMessage(result);
    } catch (error) {
      workerSelf.postMessage(
        buildErrorResponse(message.data, error, Date.now() - start),
      );
    }
  };
}
