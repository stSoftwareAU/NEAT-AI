/**
 * A scheduled per-generation training task trains with the run's weighted MSE
 * / RMSE: the run's `outputWeights` travel to the worker in the training
 * options, and a run without them sends none.
 */
import { assert, assertEquals } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { Creature } from "@creature";
import type { Neat } from "@neat/Neat.ts";
import { scheduleTraining } from "@neat/NeatScheduling.ts";
import { TrainingRegressionTracker } from "@neat/TrainingRegressionTracker.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** Captures the training options handed to the worker. */
class CapturingWorker {
  lastOptions: TrainOptions | undefined;

  trainTracked(
    _creature: Creature,
    options: TrainOptions,
  ): { taskID: number; response: Promise<never> } {
    this.lastOptions = options;
    // Never settles: the test only inspects the dispatched request.
    return { taskID: 1, response: new Promise<never>(() => {}) };
  }
}

function createStubNeat(worker: CapturingWorker, options: NeatOptions): Neat {
  const pool = {
    selectWorker: () => worker,
    selectShortTaskWorker: () => undefined,
    getIdleWorkers: () => [],
  };
  return {
    config: createNeatConfig(options),
    hardDeadlineTS: 0,
    abandonEpoch: 0,
    trainingInProgress: new Map(),
    trainingDeadlines: new Map(),
    trainingTasks: new Map(),
    alreadyScheduledMap: new Map<string, number>(),
    trainingRegressionTracker: new TrainingRegressionTracker(),
    heavyWorkerPool: pool,
    fastWorkerPool: pool,
    isRunAbandonedSince: () => false,
    recordTrainingComplete: () => {},
  } as unknown as Neat;
}

Deno.test("scheduleTraining hands the worker the run's output weights", async () => {
  await initWasmForTests();
  const worker = new CapturingWorker();
  const neat = createStubNeat(worker, {
    costName: "RMSE",
    outputWeights: [3, 1, 0.5],
  });

  scheduleTraining(neat, new Creature(2, 3), 5);

  const options = worker.lastOptions;
  assert(options, "Training should have been dispatched");
  assertEquals(options.outputWeights, [3, 1, 0.5]);
});

Deno.test("scheduleTraining hands the worker no output weights when the run has none", async () => {
  await initWasmForTests();
  const worker = new CapturingWorker();
  const neat = createStubNeat(worker, {});

  scheduleTraining(neat, new Creature(2, 1), 5);

  const options = worker.lastOptions;
  assert(options, "Training should have been dispatched");
  assertEquals(options.outputWeights, undefined);
});
