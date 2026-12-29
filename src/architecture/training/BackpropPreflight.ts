/**
 * Start-up checks for a run that trains (Issues #4262, #4309). Without them,
 * `evolveDir` kept evolving while every scheduled training task only logged an
 * error: once when `libneat_ai_backpropagation` cannot be loaded (#4262), and
 * on every task when the run's cost is one the Rust trainer does not take
 * (#4309). NEAT-AI's own `libneat_ai`, which every training task also needs,
 * is opened here too (Issue #4489).
 *
 * @module BackpropPreflight
 */

import { RustTrainDirError } from "../../errors/RustTrainDirError.ts";
import { ensureNeatAiLibrary } from "../../utils/NeatAiLibrary.ts";
import {
  checkNativeBackpropLoadable,
  defaultNativeBackpropSearchOptions,
  type NativeBackpropSearchOptions,
  unsupportedTrainCostMessage,
} from "./NativeBackpropLibrary.ts";

/**
 * Return when the run does not train (`trainPerGen <= 0`), or when it trains
 * with a cost the Rust trainer takes and both libraries load. The cost is
 * checked first and needs no library, so a run with an unsupported cost is
 * refused for the cost even when the library is missing (Issue #4309).
 *
 * @throws RustTrainDirError `COST`, naming the cost and the supported costs.
 * @throws RustTrainDirError `LIBRARY_MISSING`, naming the paths searched.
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
    ensureNeatAiLibrary();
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
