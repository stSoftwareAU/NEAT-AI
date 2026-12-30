/**
 * Typed error for a worker pool in which no worker slot initialised.
 *
 * Raised by `startEvolveLanes` (Issue #4502) when none of the threads of an
 * `evolveDir` run starts, and by `EpisodeWorkerPool.create` (Issue #4322),
 * through `startWorkerSlots` (src/workers/WorkerSlots.ts), once every slot has
 * failed twice.
 * Consumers can catch `WorkerInitFailedError` and read `failedSlots` /
 * `threads` rather than matching a raw handshake timeout.
 *
 * @module WorkerInitFailedError
 */

export class WorkerInitFailedError extends Error {
  override readonly name = "WorkerInitFailedError";
  /** Number of worker slots whose init failed. */
  readonly failedSlots: number;
  /** Number of worker slots requested. */
  readonly threads: number;

  constructor(
    message: string,
    failedSlots: number,
    threads: number,
  ) {
    super(message);
    this.failedSlots = failedSlots;
    this.threads = threads;
  }
}
