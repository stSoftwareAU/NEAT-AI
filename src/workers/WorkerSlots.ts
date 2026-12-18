/**
 * Shared start-up rule for pools of worker threads.
 *
 * A worker that fails its init handshake (for example a timeout while the
 * parent's event loop was blocked) is terminated and its slot is retried once
 * on a fresh worker thread. If the retry fails too, the slot is dropped. The
 * retry is never direct: a direct fallback runs the work on the caller's main
 * thread, which froze evolution for minutes on large creatures (Issue #4281),
 * and keeping a worker path plus a direct path alive is the long-lived dual
 * path that principle 7 of docs/ENGINEERING_PRINCIPLES.md forbids. When no slot
 * starts, `WorkerInitFailedError` is thrown. A pool that prefers direct
 * execution has no worker thread to retry on, so it rethrows the raw error.
 *
 * @module WorkerSlots
 */

import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { getLogger, type Logger } from "@utils/Logger.ts";

/** The part of a worker handle the slot starter needs. */
export interface WorkerSlotHandle {
  waitUntilReady?(): Promise<unknown>;
  terminate(): void;
}

export interface StartWorkerSlotsOptions<T extends WorkerSlotHandle> {
  /** Number of slots requested; must be an integer >= 1 (throw RangeError otherwise). */
  readonly slots: number;
  /** Builds one handle; `true` selects direct (in-process) execution. */
  readonly createWorker: (direct: boolean) => T;
  /**
   * Build every first attempt with direct = this value. When true, a failure
   * is rethrown unchanged (there is no worker thread to retry on) after
   * terminating any workers already started.
   */
  readonly preferDirect: boolean;
  /** Log/error prefix, e.g. "[DiscoveryReplayRunner]". */
  readonly label: string;
  /** Noun for the error message, e.g. "replay worker". */
  readonly workerNoun: string;
  /** Optional clause appended to the error, e.g. "this replay is skipped". */
  readonly consequence?: string;
  /** Defaults to getLogger() from "@utils/Logger.ts". */
  readonly logger?: Logger;
}

function terminateQuietly(worker: WorkerSlotHandle): void {
  try {
    worker.terminate();
  } catch {
    // The worker already failed to start; a termination error adds nothing.
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Start up to `slots` workers sequentially (avoiding cold-cache storms) under
 * the retry-once-then-drop rule described in the module comment.
 */
export async function startWorkerSlots<T extends WorkerSlotHandle>(
  options: StartWorkerSlotsOptions<T>,
): Promise<T[]> {
  const { slots, createWorker, preferDirect, label, workerNoun, consequence } =
    options;
  if (!Number.isInteger(slots) || slots < 1) {
    throw new RangeError(
      `${label} slots must be an integer >= 1, got ${slots}`,
    );
  }
  const logger = options.logger ?? getLogger();
  const workers: T[] = [];
  let lastError: unknown;

  /**
   * Build one worker and wait for its handshake. Construction sits inside the
   * same boundary as the handshake, because `new Worker` can throw
   * synchronously; a worker built but never ready is terminated.
   */
  const startWorker = async (direct: boolean): Promise<T> => {
    let worker: T | undefined;
    try {
      worker = createWorker(direct);
      if (typeof worker.waitUntilReady === "function") {
        await worker.waitUntilReady();
      }
      return worker;
    } catch (err) {
      if (worker) terminateQuietly(worker);
      throw err;
    }
  };

  for (let i = 0; i < slots; i++) {
    try {
      // deno-lint-ignore no-await-in-loop
      workers.push(await startWorker(preferDirect));
      continue;
    } catch (err) {
      if (preferDirect) {
        for (const started of workers) terminateQuietly(started);
        throw err;
      }
      lastError = err;
      logger.warn(
        `${label} Worker init failed; retrying on a fresh worker thread, not on the main thread.`,
        err,
      );
    }
    // Never direct: the retry stays on a worker thread (Issue #4281).
    try {
      // deno-lint-ignore no-await-in-loop
      workers.push(await startWorker(false));
    } catch (retryErr) {
      lastError = retryErr;
      logger.warn(
        `${label} Worker init failed again; dropping worker slot ${
          i + 1
        } of ${slots}: ${messageOf(retryErr)}`,
      );
    }
  }
  if (workers.length === 0) {
    throw new WorkerInitFailedError(
      `${label} no ${workerNoun} could be initialised (${slots} slot(s), each tried twice)${
        consequence ? `; ${consequence}` : ""
      }. Last init error: ${messageOf(lastError)}`,
      slots,
      slots,
    );
  }
  return workers;
}
