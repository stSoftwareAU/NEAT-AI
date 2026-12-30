/**
 * Starts what an `evolveDir` run works with: its Rust threads, and the lanes that
 * hand them work.
 *
 * @module EvolveLanes
 */
import type { NeatConfig } from "@config/NeatConfig.ts";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { toError } from "@utils/ErrorSerialisation.ts";
import { getLogger } from "@utils/Logger.ts";

/** What {@link startEvolveLanes} started. */
export interface EvolveLanes {
  /** The threads. Whoever started them stops them. */
  threads: EvolutionThreads;
  /** The lanes, one for each thread that the run was configured with. */
  workers: WorkerHandler[];
}

/**
 * Starts `config.threads` lanes on enough threads for each to score or breed while
 * it trains, with as many more as there may be discoveries at a time.
 *
 * The run goes on with the threads that started when the system refuses some, and
 * the log says so (GRQ #5815).
 *
 * @throws WorkerInitFailedError when none started.
 */
export function startEvolveLanes(
  dataSetDir: string,
  config: Pick<
    NeatConfig,
    "threads" | "maxConcurrentDiscoveries" | "costName" | "outputWeights"
  >,
): EvolveLanes {
  const lanes = config.threads;
  const long = lanes + config.maxConcurrentDiscoveries;
  const threads = startThreads(lanes + long, long);
  return { threads, workers: lanesOn(threads, dataSetDir, config) };
}

/**
 * The lanes of a run on the threads that started, which are no more than those
 * threads. The log names the threads that did not start.
 */
export function lanesOn(
  threads: EvolutionThreads,
  dataSetDir: string,
  config: Pick<NeatConfig, "threads" | "costName" | "outputWeights">,
): WorkerHandler[] {
  const { refused } = threads;
  if (refused.length > 0) {
    getLogger().warn(
      `[Creature.evolveDir] ${refused.length} of ` +
        `${threads.threads + refused.length} threads did ` +
        `not start, and the run goes on with the others: ${refused[0]}`,
    );
  }
  return Array.from(
    { length: Math.min(config.threads, threads.threads) },
    () =>
      new WorkerHandler(
        dataSetDir,
        config.costName,
        threads,
        config.outputWeights,
      ),
  );
}

function startThreads(threads: number, long: number): EvolutionThreads {
  try {
    return new EvolutionThreads({ threads, long });
  } catch (error) {
    const { message } = toError(error);
    throw new WorkerInitFailedError(
      `None of the ${threads} threads of the run started: ${message}`,
      threads,
      threads,
    );
  }
}
