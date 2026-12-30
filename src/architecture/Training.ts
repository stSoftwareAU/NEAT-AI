/**
 * Training.ts — Public training entry points.
 *
 * Issue #2399 split setup, loop and teardown under
 * `src/architecture/training/`. Issue #4241 made `trainDir` a thin call into
 * the Rust trainer: this module sets the run up and hands it to
 * `RustTrainDirBridge.ts`.
 */

import { assert } from "@std/assert";
import type { CostInterface } from "@costs/CostInterface.ts";
import type { Creature } from "@creature";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { datasetMissingError } from "@architecture/DatasetIO.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import { trainingDataset } from "@architecture/training/RustTrainingPolicy.ts";
import {
  prepareTraining,
  type TrainingSetupState,
} from "@architecture/training/TrainingSetup.ts";
import {
  assertRustTrainDirReady,
  runRustTrainDir,
  runRustTrainDirAsync,
} from "@architecture/training/RustTrainDirBridge.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";

export { dataFiles } from "@architecture/DatasetIO.ts";
export type { TrainingResult } from "@architecture/training/TrainingTypes.ts";

/**
 * Trains a creature using data from a directory.
 *
 * A thin call into the Rust trainer in `libneat_ai` (Issues #4241, #4620). A
 * request that it cannot take, or a host without the library, throws.
 *
 * @param creature - The creature to train
 * @param dataDir - Directory containing binary training data files
 * @param options - Training configuration options
 * @param cost - Cost the trainer measures its error with: MSE, MAE or RMSE;
 *        the gradient is the same for all of them.
 *        With `options.outputWeights` (MSE or RMSE only) the trainer weights
 *        each output's squared error instead.
 * @returns Training result with error metrics and trace data
 * @throws {Error} When no training files are found in the directory
 * @throws {ConfigurationError} When `options.outputWeights` is invalid, is
 *         combined with a cost other than MSE or RMSE, or does not hold one
 *         weight per creature output
 * @throws {RustTrainDirError} When the request uses an option the Rust
 *         trainer does not support (the error names it), or when the
 *         `libneat_ai` that was found is too old to train
 * @throws {DiscoveryError} When the training fails, or `libneat_ai` is missing
 */
export function trainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  cost: CostInterface,
): TrainingResult {
  const { setup, records } = prepareTrainDir(creature, dataDir, options, cost);
  return runRustTrainDir(creature, dataDir, options, setup, cost, records);
}

/**
 * Worker path (Issue #4126): same behaviour as {@link trainDir}, but the
 * native trainer is awaited rather than called synchronously. Native training
 * can outlive a terminated worker without holding that worker thread open.
 */
export async function trainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  cost: CostInterface,
): Promise<TrainingResult> {
  const { setup, records } = prepareTrainDir(creature, dataDir, options, cost);
  return await runRustTrainDirAsync(
    creature,
    dataDir,
    options,
    setup,
    cost,
    records,
  );
}

/**
 * Checks the data directory has training files and that the Rust trainer can
 * take the request, then sets the run up. The checks come first, so a refused
 * request leaves the creature untouched.
 *
 * Exported for the tests of what a seeded run draws.
 */
export function prepareTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  cost: CostInterface,
): { setup: TrainingSetupState; records: number } {
  const dataset = trainingDataset(
    dataDir,
    (creature.input + creature.output) * 4,
    options.disableRandomSamples,
  );
  if ("missing" in dataset) throw datasetMissingError(dataset, dataDir);
  assert(dataset.files > 0, "No binary files found in the data directory");
  // The shuffled file order was never used; its draws, one per file, are kept
  // so a seeded run repeats.
  if (dataset.draws > 0) {
    const rng = getRandomNumberGenerator();
    for (let i = 0; i < dataset.draws; i++) rng.random();
  }
  assertRustTrainDirReady(creature, options, cost);
  const uuid = CreatureUtil.makeUUID(creature);
  const ID = uuid.substring(Math.max(0, uuid.length - 8));
  return {
    setup: prepareTraining(creature, options, ID),
    records: dataset.records,
  };
}
