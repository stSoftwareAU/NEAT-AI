/**
 * Start-up checks for a run that trains (Issues #4262, #4309). Without them,
 * `evolveDir` kept evolving while every scheduled training task only logged an
 * error: with a cost that the Rust trainer does not take, or with a `libneat_ai`
 * that cannot train.
 *
 * @module BackpropPreflight
 */

import { RustTrainDirError } from "../../errors/RustTrainDirError.ts";
import { TopologyError } from "../../errors/TopologyError.ts";
import { trainingCheck, type TrainingRefusal } from "./RustTrainingPolicy.ts";

/**
 * Returns when the run does not train (`trainPerGen <= 0`), or when `libneat_ai`
 * can train with its cost.
 *
 * @throws RustTrainDirError `COST`, naming the cost and the supported costs.
 * @throws RustTrainDirError `LIBRARY_MISSING` when the `libneat_ai` that was
 *   found is too old for this package.
 * @throws DiscoveryError `LIBRARY_NOT_FOUND` when there is no `libneat_ai`.
 */
export function assertBackpropReadyForRun(
  entryPoint: string,
  trainPerGen: number,
  costName: string,
): void {
  if (trainPerGen <= 0) return;

  const refusal = checkCost(entryPoint, trainPerGen, costName);
  if (refusal !== undefined) {
    throw new RustTrainDirError(
      `${entryPoint}: trainPerGen is ${trainPerGen}, so every generation ` +
        `trains on the Rust trainer, which cannot take this run: ` +
        `${refusal.message}. Use one of those costs, or set trainPerGen: 0 to ` +
        `evolve without backprop.`,
      refusal.reason,
    );
  }
}

/** A library without the call answers with a `TopologyError`. */
function checkCost(
  entryPoint: string,
  trainPerGen: number,
  costName: string,
): TrainingRefusal | undefined {
  try {
    return trainingCheck(costName, true, {});
  } catch (error) {
    if (!(error instanceof TopologyError)) throw error;
    throw new RustTrainDirError(
      `${entryPoint}: trainPerGen is ${trainPerGen}, so every generation ` +
        `trains inside libneat_ai, but the one that was found cannot, so it is ` +
        `older than this package. Install the matching one with ` +
        `\`./scripts/runlib.sh\` in the NEAT-AI repository, or point ` +
        `NEAT_AI_LIB_PATH at it. The call failed with: "${error.message}".`,
      "LIBRARY_MISSING",
    );
  }
}
