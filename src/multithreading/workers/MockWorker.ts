import type { WorkerInterface } from "@workers/WorkerInterface.ts";
import type {
  RequestData,
  ResponseData,
} from "@multithreading/workers/WorkerHandler.ts";

import {
  runWorkerExecution,
  type WorkerExecutionMessage,
} from "@workers/WorkerExecution.ts";
import { WorkerProcessor } from "@multithreading/workers/WorkerProcessor.ts";
import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import { getLogger } from "@utils/Logger.ts";
import { toError } from "@utils/ErrorSerialisation.ts";
import { clearForGc } from "@utils/ReleasableRef.ts";

/**
 * Issue #3476: cached result of the `NEAT_AI_VALIDATE_CLONE` env check.
 *
 * The MockWorker validation clone (see `postMessage`) is a debug-only aid, so
 * the env is read once and cached — the happy path must not pay a per-message
 * env read. Missing env permission is not a fault to surface here: it simply
 * means the opt-in debug validation is unavailable, so it stays disabled.
 */
let cloneValidationEnv: boolean | undefined;

function isCloneValidationEnvEnabled(): boolean {
  if (cloneValidationEnv === undefined) {
    try {
      cloneValidationEnv = Deno.env.get("NEAT_AI_VALIDATE_CLONE") === "1";
    } catch {
      // Env permission not granted: the opt-in validation is unavailable.
      cloneValidationEnv = false;
    }
  }
  return cloneValidationEnv;
}

export class MockWorker implements WorkerInterface<RequestData> {
  private callBack: EventListener | null = null;
  private executionReporter?: (message: WorkerExecutionMessage) => void;

  setExecutionReporter(
    report: (message: WorkerExecutionMessage) => void,
  ): void {
    this.executionReporter = report;
  }

  addEventListener(
    _type: string,
    listener: EventListener,
    _options?: boolean | AddEventListenerOptions,
  ): void {
    this.callBack = listener;
  }

  private processor = new WorkerProcessor();
  postMessage(data: RequestData, _transfer?: Transferable[]) {
    // Issue #1428: Validate that the payload is structured-clone safe, just
    // like a real Worker.postMessage() would. This catches non-cloneable data
    // (functions, symbols, etc.) that would cause a DataCloneError in production.
    //
    // Issue #3476: MockWorker is an in-process path, so this
    // clone can never prevent a real DataCloneError; it just deep-copies the whole
    // creature payload once per evaluate/train/discover/breed and throws it away.
    // Gate it behind an explicit debug opt-in so in-process runs skip
    // the wasted copy, while dev/test runs can still exercise the #1428 detection.
    // Multi-thread runs (threads > 1) still go through the real Worker.postMessage,
    // which throws DataCloneError on a non-cloneable payload regardless of this flag,
    // and test/Multithreading/WorkerPayloadCloneability.ts guards the invariant.
    if (data.debug === true || isCloneValidationEnvEnabled()) {
      structuredClone(data);
    }

    runWorkerExecution(data, (report) => {
      this.executionReporter?.(report);
    }, () => this.processor.process(data)).then((result) => {
      type MockEvent = Event & { data: ResponseData };
      const me = new Event("mock") as MockEvent;
      me.data = result;
      if (this.callBack) {
        this.callBack(me);
      }
    }).catch((error) => {
      const err = toError(error);
      getLogger().error("MockWorker processing error:", err);
      const errorResponse = buildWorkerErrorResponse(data, error, 0);

      if (this.callBack) {
        type MockEvent = Event & { data: ResponseData };
        const me = new Event("mock") as MockEvent;
        me.data = errorResponse;
        this.callBack(me);
      }
    });
  }

  terminate(): void {
    // Clean up references to prevent memory leaks
    this.callBack = null;
    this.executionReporter = undefined;
    clearForGc(this, "processor");
  }
}
