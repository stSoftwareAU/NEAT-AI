/**
 * Start-up check that the native trainer loads before a run that trains
 * (Issue #4262). Without it, `evolveDir` kept evolving while every scheduled
 * training task only logged an error.
 *
 * @module BackpropPreflight
 */

import { RustTrainDirError } from "../../errors/RustTrainDirError.ts";
import {
  checkNativeBackpropLoadable,
  defaultNativeBackpropSearchOptions,
  type NativeBackpropSearchOptions,
} from "./NativeBackpropLibrary.ts";

/**
 * Return when the run does not train (`trainPerGen <= 0`) or the library
 * loads.
 *
 * @throws RustTrainDirError `LIBRARY_MISSING`, naming the paths searched.
 */
export function assertBackpropLibraryForRun(
  entryPoint: string,
  trainPerGen: number,
  options?: NativeBackpropSearchOptions,
): void {
  if (trainPerGen <= 0) return;
  const check = checkNativeBackpropLoadable(
    options ?? defaultNativeBackpropSearchOptions(),
  );
  if (check.loadable) return;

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
