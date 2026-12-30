/**
 * Start-up checks for a run that trains (Issues #4262, #4309). Without them,
 * `evolveDir` kept evolving while every scheduled training task only logged an
 * error: with a cost that the Rust trainer does not take, or with a `libneat_ai`
 * that cannot train.
 *
 * @module BackpropPreflight
 */

import { RustTrainDirError } from "../../errors/RustTrainDirError.ts";
import { trainingCheck } from "./RustTrainingPolicy.ts";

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

  const refusal = trainingCheck(costName, true, {});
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
