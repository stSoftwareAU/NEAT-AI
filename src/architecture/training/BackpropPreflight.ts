/**
 * Start-up checks for a run that trains (Issues #4262, #4309). Without them,
 * `evolveDir` kept evolving while every scheduled training task only logged an
 * error: once when `libneat_ai_backpropagation` cannot be loaded (#4262), and
 * on every task when the run's cost is one the Rust trainer does not take
 * (#4309). NEAT-AI's own `libneat_ai`, which every training task also needs,
 * is opened here too, by one training call, so a library too old to have those
 * calls is refused here too (Issue #4489).
 *
 * @module BackpropPreflight
 */

import { RustTrainDirError } from "../../errors/RustTrainDirError.ts";
import { TopologyError } from "../../errors/TopologyError.ts";
import {
  checkNativeBackpropLoadable,
  defaultNativeBackpropSearchOptions,
  type NativeBackpropSearchOptions,
  unsupportedTrainCostMessage,
} from "./NativeBackpropLibrary.ts";
import { trainingExpired } from "./RustTrainingPolicy.ts";

/**
 * Makes one real training call, which opens `libneat_ai`. A library that has no
 * `training.*` calls (an older one) answers that with a `TopologyError`, which
 * is refused here, at start-up, rather than by every training task later
 * (Issue #4489). Any other error, such as a missing library, passes through.
 *
 * @throws DiscoveryError `LIBRARY_NOT_FOUND`, as the library's own open does.
 * @throws RustTrainDirError `LIBRARY_MISSING`, quoting the cause.
 */
function assertNeatAiHasTrainingCalls(
  entryPoint: string,
  trainPerGen: number,
): void {
  try {
    trainingExpired(0, 0);
  } catch (error) {
    if (!(error instanceof TopologyError)) throw error;
    throw new RustTrainDirError(
      `${entryPoint}: trainPerGen is ${trainPerGen}, so every generation ` +
        `needs libneat_ai's training calls, but the libneat_ai that was found ` +
        `has none, so it is older than this package. Install the matching one ` +
        `with \`./scripts/runlib.sh\` in the NEAT-AI repository, or point ` +
        `NEAT_AI_LIB_PATH at it. The call failed with: "${error.message}".`,
      "LIBRARY_MISSING",
    );
  }
}

/**
 * Return when the run does not train (`trainPerGen <= 0`), or when it trains
 * with a cost the Rust trainer takes, both libraries load, and `libneat_ai` has
 * the training calls. The cost is checked first and needs no library, so a run
 * with an unsupported cost is refused for the cost even when the library is
 * missing (Issue #4309).
 *
 * @throws RustTrainDirError `COST`, naming the cost and the supported costs.
 * @throws RustTrainDirError `LIBRARY_MISSING`, naming the paths searched, or
 *   the `libneat_ai` that was found being too old for this package.
 * @throws DiscoveryError `LIBRARY_NOT_FOUND` when `libneat_ai` is missing.
 */
export function assertBackpropReadyForRun(
  entryPoint: string,
  trainPerGen: number,
  costName: string,
  options?: NativeBackpropSearchOptions,
): void {
  if (trainPerGen <= 0) return;

  const costMessage = unsupportedTrainCostMessage(costName);
  if (costMessage !== undefined) {
    throw new RustTrainDirError(
      `${entryPoint}: trainPerGen is ${trainPerGen}, so every generation ` +
        `trains on libneat_ai_backpropagation, which cannot take this run: ` +
        `${costMessage}. Use one of those costs, or set trainPerGen: 0 to ` +
        `evolve without backprop.`,
      "COST",
    );
  }

  const check = checkNativeBackpropLoadable(
    options ?? defaultNativeBackpropSearchOptions(),
  );
  if (check.loadable) {
    assertNeatAiHasTrainingCalls(entryPoint, trainPerGen);
    return;
  }

  const problem = check.path === undefined
    ? "was not found"
    : `failed to load from ${check.path}: ${check.cause}`;
  throw new RustTrainDirError(
    `${entryPoint}: trainPerGen is ${trainPerGen}, so every generation trains ` +
      `on libneat_ai_backpropagation, but it ${problem}. Searched: ${
        check.searched.join(", ")
      }. Build it with \`cargo build --release -p neat_ai_backpropagation\` ` +
      `in NEAT-AI-Backpropagation and point NEAT_AI_BACKPROP_LIB_PATH at the ` +
      `library (or its directory), or put it in one of the searched ` +
      `locations; the process also needs --allow-ffi. Set trainPerGen: 0 to ` +
      `evolve without backprop.`,
    "LIBRARY_MISSING",
  );
}
