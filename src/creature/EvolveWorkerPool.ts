/**
 * EvolveWorkerPool.ts — creates the worker slots for `evolveDir` (GRQ #5815).
 *
 * Each slot is built by the caller's factory and must finish its init
 * handshake before the run starts. A slot whose init fails is retired: its
 * handle is terminated, one warn line is logged, and the run continues with
 * the remaining workers. Issue #4241: training is native only, so there is no
 * fallback that rebuilds a failed slot as a direct worker.
 *
 * Only when no slot initialises does the pool throw
 * {@link WorkerInitFailedError}, so the failure is typed and catchable rather
 * than a raw handshake timeout.
 */

import type { Logger } from "@utils/Logger.ts";
import { getLogger } from "@utils/Logger.ts";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";

/** The part of a worker handle the pool needs. */
export interface EvolveWorkerHandle {
  waitUntilReady(): Promise<void>;
  terminate(): void;
}

/** Options for {@link initEvolveWorkers}. */
export interface InitEvolveWorkersOptions<T extends EvolveWorkerHandle> {
  /** Number of worker slots requested (`config.threads`). */
  readonly threads: number;
  /** Builds the handle for one slot. `true` selects direct execution. */
  readonly createWorker: (preferDirect: boolean) => T;
  /** `preferDirect` for each slot, as the caller computes it. */
  readonly preferDirect: boolean;
  /**
   * Ready workers are appended here as each slot is accepted, so a caller
   * that catches a later error can still terminate them.
   */
  readonly readyWorkers?: T[];
  /** Logger for the init-failure warnings. Defaults to the shared logger. */
  readonly logger?: Logger;
}

/**
 * Build and initialise the evolveDir worker slots.
 *
 * Returns the workers that initialised, in the order they were accepted. A
 * slot that fails is terminated and retired. Throws
 * {@link WorkerInitFailedError} when slots were requested and none
 * initialised.
 */
export async function initEvolveWorkers<T extends EvolveWorkerHandle>(
  options: InitEvolveWorkersOptions<T>,
): Promise<T[]> {
  const { threads, createWorker, preferDirect } = options;
  const logger = options.logger ?? getLogger();
  const workers: T[] = options.readyWorkers ?? [];
  const initErrors: unknown[] = [];

  for (let i = threads; i--;) {
    const w = createWorker(preferDirect);
    try {
      // deno-lint-ignore no-await-in-loop
      await w.waitUntilReady();
    } catch (err) {
      try {
        w.terminate();
      } catch {
        // Ignore termination errors.
      }
      initErrors.push(err);
      logger.warn(
        "[Creature.evolveDir] Worker init failed; retiring this worker slot and continuing with the remaining workers (GRQ #5815).",
        err,
      );
      continue;
    }
    workers.push(w);
  }

  if (initErrors.length > 0 && workers.length === 0) {
    const first = initErrors[0];
    const detail = first instanceof Error ? first.message : String(first);
    throw new WorkerInitFailedError(
      `Worker init failed for ${initErrors.length} of ${threads} worker slot(s); ` +
        `no worker initialised. First init error: ${detail}`,
      initErrors.length,
      threads,
    );
  }

  return workers;
}
