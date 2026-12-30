/**
 * CreatureActivation.ts - Forward pass and WASM activation logic.
 *
 * Extracted from Creature.ts (Issue #1409) to keep the Creature class
 * under 500 lines and each module focused on a single responsibility.
 */

import {
  calculateOutputRangePenalty,
  type RequiredOutputRange,
} from "@architecture/OutputRangePenalty.ts";
import { dataFiles } from "@architecture/Training.ts";
import {
  assertDatasetFilesIntact,
  assertWholeRecordRead,
  openDatasetFileSync,
} from "@architecture/DatasetIO.ts";
import { DatasetError } from "@errors/DatasetError.ts";
import {
  type RequiredRustScorerConfig,
  rustScorerFolder,
  rustScorerVariables,
} from "@config/RustScorerConfig.ts";
import type { CostInterface } from "@costs/CostInterface.ts";
import { assertOutputWeightsMatchOutputs } from "@costs/OutputWeights.ts";
import { accumulationCostFor, isBuiltInCostName } from "@costs/BuiltInCost.ts";
import type { Creature } from "@creature";
import { ScorerStrictError } from "@errors/ScorerStrictError.ts";
import { WasmError } from "@errors/WasmError.ts";
import { runnerUpProximity } from "@methods/activations/aggregate/RunnerUpProximity.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAiAboutAsync } from "@utils/NeatAiLibrary.ts";
import {
  clearWasmCompilationCache,
  compileCreatureToWasm,
  type CompiledCreatureData,
  getOrCompileWasmModule,
  isWasmActivationAvailable,
  resolveWasmSquashName,
  WasmCreatureActivation,
} from "@wasm/mod.ts";
import {
  deregisterWasmCreatureActivation,
  evictOldestWasmCreatureActivations,
  noteWasmCreatureActivationUse,
} from "@wasm/WasmCreatureActivationLRU.ts";
import { wasmCostFinaliseMean } from "@wasm/WasmStandaloneFunctions.ts";

/**
 * Verify WASM is available and the creature is eligible.
 * Throws if WASM could not be loaded or the creature is not WASM-eligible.
 */
export function requireWasmOrThrow(creature: Creature): void {
  if (!isWasmActivationAvailable()) {
    throw new WasmError(
      "WASM activation could not be loaded. Ensure the NEAT-AI package is installed correctly. " +
        "WASM activation is required.",
      "MODULE_NOT_LOADED",
    );
  }
  if (!isWasmEligible(creature)) {
    const unsupported = getUnsupportedWasmSquashFunctions(creature);
    throw new WasmError(
      "This creature uses squash functions not supported by the current backend: " +
        unsupported.join(", ") +
        ". WASM activation is required.",
      "ACTIVATION_FAILED",
    );
  }
}

/**
 * Check if this creature is eligible for WASM activation.
 * A creature is eligible if all its neurons use WASM-supported squash functions.
 * The result is cached and invalidated when structure changes.
 * Issue #1118: WASM Migration Phase 1.
 */
export function isWasmEligible(creature: Creature): boolean {
  if (creature.wasmEligibilityCache !== undefined) {
    return creature.wasmEligibilityCache;
  }
  const unsupported = getUnsupportedWasmSquashFunctions(creature);
  creature.wasmEligibilityCache = unsupported.length === 0;
  return creature.wasmEligibilityCache;
}

/**
 * Get the list of squash functions used by this creature that are not
 * supported by WASM.
 * Issue #1118: WASM Migration Phase 1.
 */
export function getUnsupportedWasmSquashFunctions(
  creature: Creature,
): string[] {
  const unsupported: string[] = [];
  const seen = new Set<string>();

  for (let i = creature.input; i < creature.neurons.length; i++) {
    const neuron = creature.neurons[i];
    const squash = neuron.squash ?? "IDENTITY";
    if (seen.has(squash)) continue;
    seen.add(squash);
    if (resolveWasmSquashName(squash) === undefined) {
      unsupported.push(squash);
    }
  }
  return unsupported;
}

/**
 * Dispose of cached WASM resources.
 * Call this when the creature structure changes or when done using WASM activation.
 * Issue #1118: WASM Migration Phase 1.
 */
export function disposeWasm(creature: Creature): void {
  if (creature.cachedWasmActivation) {
    creature.cachedWasmActivation.free();
    creature.cachedWasmActivation = undefined;
  }
  creature.wasmEligibilityCache = undefined;
  // Issue #1581: Remove the creature from the LRU cache so it no longer
  // counts against the cap after manual disposal.
  deregisterWasmCreatureActivation(creature);
}

/**
 * Activate the creature using WASM (no tracing).
 * Lazily compiles the creature to WASM on first call.
 * Issue #1301: Uses topology-based caching to avoid redundant compilation.
 */
export function activateWasm(
  creature: Creature,
  input: Float32Array,
  feedbackLoop: boolean,
): Float32Array {
  if (!creature.cachedWasmActivation) {
    creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
      undefined;

    // Issue #1338: Under memory pressure, evict old cached WASM activations and retry.
    if (!creature.cachedWasmActivation) {
      evictOldestWasmCreatureActivations(64);
      creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
        undefined;
    }

    // MemoryMonitor may clear the compilation cache under heap pressure while
    // leaving this creature without a cached module — flush compiled modules
    // and retry once (full parallel test runs can hit this path).
    if (!creature.cachedWasmActivation) {
      clearWasmCompilationCache();
      creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
        undefined;
    }

    if (!creature.cachedWasmActivation) {
      throw new WasmError(
        "WASM activation was selected but failed to instantiate CompiledNetwork",
        "ACTIVATION_FAILED",
      );
    }

    creature.cachedWasmActivation.setNeedsResetWhenStateless(
      !creature.forwardOnlyGuaranteed,
    );
  }

  noteWasmCreatureActivationUse(creature);

  // Issue #2146: Wrap the WASM call so that a RuntimeError (unreachable trap)
  // surfaces as a typed WasmError instead of crashing the worker.
  try {
    return creature.cachedWasmActivation.activateWithState(input, feedbackLoop);
  } catch (error) {
    creature.cachedWasmActivation = undefined;
    if (error instanceof WasmError) throw error;
    throw new WasmError(
      `WASM activation failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      "ACTIVATION_FAILED",
    );
  }
}

/**
 * Activate the creature without caching the CompiledNetwork instance.
 *
 * Issue #1504: For data-generation workloads that touch thousands of creatures
 * but only activate each one once or twice, caching a CompiledNetwork on every
 * creature wastes WASM heap memory. This function compiles, activates, and
 * immediately frees the WASM instance so it does not contribute to memory
 * pressure.
 *
 * If the creature already has a cached activation it is reused (and kept),
 * so mixing ephemeral and cached calls on the same creature is safe.
 */
export function activateEphemeral(
  creature: Creature,
  input: Float32Array,
  feedbackLoop: boolean,
): Float32Array {
  // If the creature already has a cached WASM activation, reuse it.
  if (creature.cachedWasmActivation) {
    return creature.cachedWasmActivation.activateWithState(
      input,
      feedbackLoop,
    );
  }

  // Compile a one-shot activation that is freed immediately after use.
  const compiled: CompiledCreatureData = compileCreatureToWasm(creature);
  const activation = WasmCreatureActivation.create(compiled);

  if (!activation) {
    // Best-effort eviction and retry.
    evictOldestWasmCreatureActivations(64);
    const retryActivation = WasmCreatureActivation.create(compiled);
    if (!retryActivation) {
      throw new WasmError(
        "WASM ephemeral activation failed to instantiate CompiledNetwork",
        "ACTIVATION_FAILED",
      );
    }
    try {
      retryActivation.setNeedsResetWhenStateless(
        !creature.forwardOnlyGuaranteed,
      );
      return retryActivation.activateWithState(input, feedbackLoop);
    } finally {
      retryActivation.free();
    }
  }

  try {
    activation.setNeedsResetWhenStateless(!creature.forwardOnlyGuaranteed);
    return activation.activateWithState(input, feedbackLoop);
  } finally {
    activation.free();
  }
}

/**
 * Activate the creature using WASM with tracing support for backpropagation.
 * Issue #1121: WASM Migration Phase 4 - activateAndTrace.
 */
export function activateAndTraceWasm(
  creature: Creature,
  input: Float32Array,
  feedbackLoop: boolean,
): Float32Array {
  if (!creature.cachedWasmActivation) {
    creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
      undefined;

    // Issue #1338: Best-effort eviction + retry under memory pressure.
    if (!creature.cachedWasmActivation) {
      evictOldestWasmCreatureActivations(64);
      creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
        undefined;
    }

    // Issue #2146: Flush compiled modules and retry once (matches activateWasm).
    if (!creature.cachedWasmActivation) {
      clearWasmCompilationCache();
      creature.cachedWasmActivation = getOrCompileWasmModule(creature) ??
        undefined;
    }

    if (!creature.cachedWasmActivation) {
      throw new WasmError(
        "WASM activateAndTrace was selected but failed to instantiate CompiledNetwork",
        "ACTIVATION_FAILED",
      );
    }
  }

  noteWasmCreatureActivationUse(creature);

  // Issue #2146: Wrap the entire activation path so that any error from
  // state set-up, the WASM call itself, or post-processing surfaces as a
  // typed WasmError instead of crashing the worker with an unhandled
  // TypeError or RuntimeError.
  try {
    creature.state.makeActivation(input, feedbackLoop);

    const wasmResult = creature.cachedWasmActivation
      .activateAndTraceWithFeedback(
        input,
        feedbackLoop,
      );

    const neurons = creature.neurons;
    for (let i = 0; i < wasmResult.activations.length; i++) {
      const neuronIdx = creature.input + i;
      if (neuronIdx < neurons.length) {
        creature.state.activations[neuronIdx] = wasmResult.activations[i];
      }
    }

    applyWasmTraceData(creature, wasmResult.traceEntries);

    for (let i = creature.input; i < neurons.length; i++) {
      const n = neurons[i];
      // Resolve an alias such as RELU to its canonical name, so what follows a
      // trace (training, compaction, export) sees one name per squash.
      if (n.squash) n.findSquash();
      creature.state.node(n.index).hintValue =
        wasmResult.hintValues[i - creature.input];
    }

    return wasmResult.outputs;
  } catch (error) {
    creature.cachedWasmActivation = undefined;
    if (error instanceof WasmError) throw error;
    throw new WasmError(
      `WASM activateAndTrace failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      "ACTIVATION_FAILED",
    );
  }
}

/**
 * Apply WASM trace data to synapse states.
 * Issue #1121: WASM Migration Phase 4 - activateAndTrace.
 */
function applyWasmTraceData(
  creature: Creature,
  traceEntries: Array<{ neuronRelativeIndex: number; traceInfo: number }>,
): void {
  const neurons = creature.neurons;

  for (const entry of traceEntries) {
    const neuronIdx = creature.input + entry.neuronRelativeIndex;
    if (neuronIdx >= neurons.length) continue;

    const neuron = neurons[neuronIdx];

    const inwardList = creature.inwardConnections(neuronIdx);
    if (inwardList.length === 0) continue;

    const squash = neuron.squash ?? "IDENTITY";

    if (squash === "MINIMUM" || squash === "MAXIMUM") {
      const winningLocalIdx = Math.round(entry.traceInfo);
      for (const c of inwardList) {
        const cs = creature.state.connectionFor(c);
        if (cs.used === undefined) cs.used = false;
      }
      if (winningLocalIdx >= 0 && winningLocalIdx < inwardList.length) {
        const winningConnection = inwardList[winningLocalIdx];
        creature.state.connectionFor(winningConnection)
          .used = true;

        // Issue #1874/#3635/#3640: a close runner-up is marked `used` too, so
        // the links tracing keeps are a superset of the links the Rust trainer
        // trains and compaction never cuts one that is being trained.
        // Regression cover: test/creature/WasmTraceRunnerUpProximity.ts.
        if (inwardList.length > 1) {
          const activations = creature.state.activations;
          const winnerValue = activations[winningConnection.from] *
            winningConnection.weight;
          const isMaximum = squash === "MAXIMUM";
          for (const c of inwardList) {
            if (c === winningConnection) continue;
            const value = activations[c.from] * c.weight;
            // Runner-ups sit below the winner for MAXIMUM, above it for MINIMUM
            const distance = isMaximum
              ? winnerValue - value
              : value - winnerValue;
            const proximity = runnerUpProximity(winnerValue, distance);
            if (proximity >= 0) {
              creature.state.connectionFor(c).used = true;
            }
          }
        }
      }
    } else if (squash === "IF") {
      const positiveBranch = entry.traceInfo > 0.5;
      if (positiveBranch) {
        for (const c of inwardList) {
          const cs = creature.state.connectionFor(c);
          switch (c.type) {
            case "condition":
            case "negative":
              if (cs.used === undefined) cs.used = false;
              break;
            default:
              cs.used = true;
          }
        }
      } else {
        for (const c of inwardList) {
          if (c.type === "negative") {
            creature.state.connectionFor(c).used = true;
          }
        }
      }
    }
  }

  // Every synapse into a non-aggregate neuron is used
  for (let i = creature.input; i < neurons.length; i++) {
    const n = neurons[i];

    const squash = n.squash ?? "IDENTITY";
    if (squash === "MINIMUM" || squash === "MAXIMUM" || squash === "IF") {
      continue;
    }

    const inwardList = creature.inwardConnections(i);
    for (const c of inwardList) {
      const cs = creature.state.connectionFor(c);
      cs.used = true;
    }
  }
}

/**
 * The average error of a creature over the training data in a folder.
 *
 * The Rust library scores it, or the `rust_scorer` program when `rustScorer` asks
 * for that. A cost function of the caller's own, and `outputRanges`, are something
 * only this side knows about, so with one of those it works the error out itself.
 *
 * @param cachedFiles - The files of the folder, when they are known.
 * @throws {DatasetError} When there is no training data, or it is damaged.
 * @throws {ScorerStrictError} When the scorer program fails, or for
 *   `outputWeights` with a cost function or `outputRanges` of the caller's own.
 */
export async function evaluateDir(
  creature: Creature,
  dataDir: string,
  cost: CostInterface,
  feedbackLoop: boolean,
  outputRanges?: ReadonlyArray<RequiredOutputRange>,
  cachedFiles?: string[],
  rustScorer?: RequiredRustScorerConfig,
  outputWeights?: readonly number[],
): Promise<{ error: number }> {
  assertOutputWeightsMatchOutputs(outputWeights, creature.output);
  if (cachedFiles) assertDatasetFilesIntact(cachedFiles, recordOf(creature));

  let error: number;
  if (isBuiltInCostName(cost.getName()) && !outputRanges?.length) {
    error = await errorInRust(
      creature,
      dataDir,
      cost.getName(),
      feedbackLoop,
      rustScorer,
      outputWeights,
    );
  } else if (outputWeights === undefined) {
    error = await errorOver(
      cachedFiles ?? dataFiles(dataDir, { disableRandomSamples: true }).files,
      creature,
      dataDir,
      cost,
      feedbackLoop,
      outputRanges ?? [],
    );
  } else {
    throw new ScorerStrictError(
      "outputWeights count only with a built-in cost function and without " +
        "output ranges",
      "OUTPUT_WEIGHTS",
    );
  }
  if (Number.isFinite(error)) return { error };
  getLogger().warn(`The average error is ${error}, which is not finite`);
  return { error: Number.MAX_SAFE_INTEGER };
}

function recordOf(creature: Creature) {
  return {
    bytesPerRecord: (creature.input + creature.output) * 4,
    inputs: creature.input,
    outputs: creature.output,
  };
}

async function errorInRust(
  creature: Creature,
  data: string,
  costName: string,
  feedbackLoop: boolean,
  scorer?: RequiredRustScorerConfig,
  outputWeights?: readonly number[],
): Promise<number> {
  const { answer } = await callNeatAiAboutAsync<
    { error: string; lines: { level: "info" | "warn"; text: string }[] }
  >("scoring.error", creature.exportJSON(), {
    data,
    costName,
    feedbackLoop,
    outputWeights,
    // Settings that nobody looked up yet can also come from the environment.
    env: rustScorerVariables(),
    // `strict` was once one of the settings, and saying no to it is refused.
    rustScorer: scorer && { ...scorer, strict: undefined },
    temporary: rustScorerFolder(),
  });
  for (const { level, text } of answer.lines) getLogger()[level](text);
  return Number(answer.error);
}

/** The average error that is worked out here, a record at a time. */
async function errorOver(
  files: string[],
  creature: Creature,
  dataDir: string,
  cost: CostInterface,
  feedbackLoop: boolean,
  outputRanges: ReadonlyArray<RequiredOutputRange>,
): Promise<number> {
  if (files.length === 0) {
    throw new DatasetError(
      `no .bin training data files found in ${dataDir} (dataset vanished?)`,
      "NO_DATA_FILES",
      dataDir,
    );
  }
  const record = recordOf(creature);
  assertDatasetFilesIntact(files, record);

  // Issue #1247: Auto-initialise WASM before scoring if not yet available.
  const { ensureWasmActivation } = await import("../wasm/mod.ts");
  await ensureWasmActivation();
  requireWasmOrThrow(creature);

  let error = 0;
  let penalty = 0;
  let count = 0;

  // Issue #3853: RMSE is the root of the mean squared error, so it accumulates
  // MSE's squared-error sum and roots once at finalisation. Accumulating the
  // per-record roots instead reported `mean(sqrt(...))` — a different number
  // from the one the library reports for the same creature and dataset.
  const accumulationCost = accumulationCostFor(cost);
  const { forwardOnlyGuaranteed } = creature;

  // Ensure WASM network is compiled once for scoring.
  if (!creature.cachedWasmActivation) {
    const compiled = compileCreatureToWasm(creature);
    creature.cachedWasmActivation = WasmCreatureActivation.create(compiled) ??
      undefined;

    // Issue #1338: Best-effort eviction + retry under memory pressure.
    if (!creature.cachedWasmActivation) {
      evictOldestWasmCreatureActivations(64);
      creature.cachedWasmActivation = WasmCreatureActivation.create(compiled) ??
        undefined;
    }
    if (!creature.cachedWasmActivation) {
      throw new WasmError(
        "WASM activation was selected but failed to instantiate CompiledNetwork",
        "ACTIVATION_FAILED",
      );
    }
    creature.cachedWasmActivation.setNeedsResetWhenStateless(
      !forwardOnlyGuaranteed,
    );
  }

  noteWasmCreatureActivationUse(creature);

  let remembers = false;
  const outputBuffer = new Float32Array(creature.output);
  const valuesCount = creature.input + creature.output;
  const NVME_OPTIMAL_READ_SIZE = 512 * 1024;
  const recordsPerRead = Math.max(
    1,
    Math.floor(NVME_OPTIMAL_READ_SIZE / record.bytesPerRecord),
  );
  const batchArray = new Float32Array(valuesCount * recordsPerRead);
  const batchBuffer = new Uint8Array(batchArray.buffer);

  for (const filePath of files.toReversed()) {
    // Issue #3412: a vanished `.bin` file fails loud as a DatasetError naming
    // the path rather than a bare NotFound swallowed into an Infinity score.
    const file = openDatasetFileSync(filePath);

    try {
      while (true) {
        const bytesRead = file.readSync(batchBuffer);
        if (bytesRead === null) break;
        // Issue #3541: name the file and the byte counts.
        assertWholeRecordRead(
          filePath,
          bytesRead,
          record.bytesPerRecord,
          record,
        );

        const values = bytesRead / 4;
        for (let offset = 0; offset < values; offset += valuesCount) {
          const inputEnd = offset + creature.input;
          creature.cachedWasmActivation!.activateIntoWithFeedback(
            batchArray.subarray(offset, inputEnd),
            outputBuffer,
            remembers,
          );
          // The first record has none before it, whatever ran on the creature last.
          remembers = feedbackLoop && !forwardOnlyGuaranteed;
          const target = batchArray.subarray(inputEnd, offset + valuesCount);
          error += accumulationCost.calculate(target, outputBuffer);
          // Issue #3853: on its own, for it does not go under the root of an RMSE.
          penalty += calculateOutputRangePenalty(outputBuffer, outputRanges);
          count++;
        }
      }
    } finally {
      file.close();
    }
  }

  if (count === 0) return 0;
  return wasmCostFinaliseMean(cost.getName(), error, count) + penalty / count;
}
