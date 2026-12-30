import type { CostName } from "@costs";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";

/** A worker with threads of its own, which end when it does. */
export class TestWorker extends WorkerHandler {
  readonly #threads: EvolutionThreads;

  constructor(
    dataSetDir: string,
    costName: CostName,
    outputWeights?: readonly number[],
  ) {
    const threads = new EvolutionThreads({ threads: 3, long: 2 });
    super(dataSetDir, costName, threads, outputWeights);
    this.#threads = threads;
  }

  override terminate(): void {
    super.terminate();
    this.#threads.stop();
  }
}

/** Ends every one of `workers`. */
export function terminateWorkers(workers: readonly WorkerHandler[]): void {
  for (const worker of workers) worker.terminate();
}
