/**
 * Typed error for an evolveDir run in which no worker slot initialised.
 *
 * Raised by `initEvolveWorkers` (GRQ #5815) once every requested slot has
 * failed its init handshake on the native path. Consumers can catch
 * `WorkerInitFailedError` and read `failedSlots` / `threads` rather than
 * matching a raw handshake timeout.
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
