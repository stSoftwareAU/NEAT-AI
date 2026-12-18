/**
 * Typed error for a worker pool in which no worker slot initialised.
 *
 * Raised by `initEvolveWorkers` (GRQ #5815) once every requested slot of an
 * evolveDir run has failed its init handshake on the native path, and by
 * `startWorkerSlots` (src/workers/WorkerSlots.ts) once every slot has failed
 * twice. The discovery replay pool `setupWorkerPool` (Issue #4281),
 * `DiscoveryRunner.discoverDir`, `scanForSquashImprovements` and
 * `EpisodeWorkerPool.create` (Issue #4322) raise it through that helper.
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
