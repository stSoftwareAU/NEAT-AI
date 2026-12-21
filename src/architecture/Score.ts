import { assert } from "@std/assert";
import type { CachedScoreComponents, Creature } from "@creature";
import { getLogger } from "@utils/Logger.ts";
import {
  assertFiniteNonNegative,
  assertFiniteNumber,
} from "@utils/NumericValidation.ts";
import {
  wasmCalculateScore,
  wasmComputeScoreComponents,
  wasmMagnitudeCost,
  wasmMagnitudePenalty,
  wasmMeanMagnitudePenalty,
  wasmScanMaxBias,
  wasmScanMaxWeight,
  wasmSumMagnitudePenalties,
  wasmValuePenalty,
} from "@wasm/WasmStandaloneFunctions.ts";
import { initWasmActivation } from "@wasm/WasmModuleLoader.ts";

/**
 * Calculates the fitness score for a creature based on its error and complexity.
 *
 * NEAT-AI-core's `neat-core/src/score.rs` owns the formula. This module
 * marshals cached components to WASM and maintains incremental statistics.
 *
 * Issue #1011: Weight/bias statistics are now cached to avoid redundant iterations
 * over synapses and neurons on every score calculation.
 *
 * @param creature - The creature to score
 * @param error - The error value from fitness evaluation
 * @param growthCost - The cost factor for network complexity
 * @returns A score at most 1, where higher is better
 * @throws {Error} When input parameters are invalid (NaN, negative, etc.)
 *
 * @example
 * ```ts
 * const score = calculate(creature, 0.1, 0.0001);
 * getLogger().info(`Creature score: ${score}`);
 * ```
 */
export function calculate(
  creature: Creature,
  error: number,
  growthCost: number,
): number {
  assertFiniteNonNegative(error, "Error");

  // Get cached weight/bias statistics (Issue #1011)
  const cached = computeAndCacheScoreComponents(creature);
  assertFiniteNumber(cached.maxWeightBias, "Max");
  assertFiniteNumber(cached.avgWeightBias, "Avg");
  const score = calculateScore(error, creature, growthCost);

  assertFiniteNumber(score, "Score");
  return score;
}

// The exported constant needs core even in workers that defer activation init.
await initWasmActivation();

/**
 * Cost of a fully-saturated magnitude penalty, as a multiple of `growthCost`.
 *
 * Owned by NEAT-AI-core's `neat-core/src/score.rs`.
 */
export const MAGNITUDE_COST = wasmMagnitudeCost();

/**
 * Penalty for a non-negative value, via `neat-core/src/score.rs`.
 * Finite values above `Number.MAX_SAFE_INTEGER` are accepted without clamping.
 *
 * @param value - The value to calculate penalty for (must be non-negative)
 * @returns A penalty value in [0, 1)
 * @throws {Error} When the value is negative or non-finite
 *
 * @example
 * ```ts
 * const penalty = valuePenalty(10.5);
 * getLogger().info(`Penalty for value 10.5: ${penalty}`);
 * ```
 */
export function valuePenalty(value: number): number {
  return wasmValuePenalty(value);
}

/**
 * Penalty charged for a single weight or bias of absolute value `value`.
 *
 * Core's `neat-core/src/score.rs` owns the absolute-value conversion and
 * clamp to `MAX_SAFE_MAGNITUDE`, pinned by the shared scoring corpus.
 *
 * @param value - A weight or bias; sign is ignored
 * @returns A penalty in [0, 1)
 */
export function magnitudePenalty(value: number): number {
  return wasmMagnitudePenalty(value);
}

/**
 * Mean {@link magnitudePenalty} over an arbitrary run of weights and biases,
 * skipping non-finite entries.
 *
 * Core's `neat-core/src/score.rs` owns the aggregate, also used by the MCMC
 * path's `computeCreatureWeightBiasPenalty`.
 *
 * @param values - Weights and biases; signs are ignored
 * @returns The mean penalty in [0, 1), or 0 when there are no finite values
 */
export function meanMagnitudePenalty(values: Iterable<number>): number {
  return wasmMeanMagnitudePenalty(Float64Array.from(values));
}

/**
 * Sum of {@link magnitudePenalty} over **every** weight and bias.
 *
 * Core's `neat-core/src/score.rs` sums weights then biases in one WASM call.
 *
 * Stored as a sum rather than a mean so a single weight or bias change updates
 * it in O(1) on the incremental-scoring paths (Issue #1045).
 */
function sumOfValuePenalties(
  weights: Float64Array,
  biases: Float64Array,
): number {
  const sum = wasmSumMagnitudePenalties(weights, biases);
  assertFiniteNonNegative(sum, "SumValuePenalty");
  return sum;
}

// Issue #2126: Module-level pooled buffers for extractWeights/extractBiases.
// Buffers grow as needed and return subarray views, avoiding per-call
// Float64Array allocations in the score update hot path.
// PR #2138: Pools now downsize when oversized (4x threshold) to prevent
// unbounded memory retention during coverage collection.
let _weightPool = new Float64Array(0);
let _biasPool = new Float64Array(0);

// Issue #4306: the magnitude-overflow warning is logged once per run. Later
// overflows still cap the cached statistics; they are just not reported.
let overflowWarningLogged = false;

/**
 * Extracts flat Float64Array of synapse weights from a creature.
 * Issue #1521: Helper for WASM score scan functions.
 * Issue #2126: Uses pooled buffer to avoid per-call allocations.
 */
function extractWeights(creature: Creature): Float64Array {
  const synapses = creature.synapses;
  const len = synapses.length;
  if (_weightPool.length < len || _weightPool.length > len * 4) {
    _weightPool = new Float64Array(len);
  }
  for (let i = 0; i < len; i++) {
    _weightPool[i] = synapses[i].weight;
  }
  // Use slice (not subarray) when pool is oversized so WASM receives a
  // correctly-sized buffer — subarray views can expose the full underlying
  // ArrayBuffer to wasm-bindgen, causing stale data and incorrect counts.
  if (_weightPool.length === len) return _weightPool;
  return _weightPool.slice(0, len);
}

/**
 * Extracts flat Float64Array of non-input neuron biases from a creature.
 * Issue #1521: Helper for WASM score scan functions.
 * Issue #2126: Uses pooled buffer to avoid per-call allocations.
 */
function extractBiases(creature: Creature): Float64Array {
  const neurons = creature.neurons;
  const numBiases = neurons.length - creature.input;
  if (_biasPool.length < numBiases || _biasPool.length > numBiases * 4) {
    _biasPool = new Float64Array(numBiases);
  }
  for (let i = 0; i < numBiases; i++) {
    _biasPool[i] = neurons[creature.input + i].bias;
  }
  // Use slice (not subarray) when pool is oversized so WASM receives a
  // correctly-sized buffer — subarray views can expose the full underlying
  // ArrayBuffer to wasm-bindgen, causing stale data and incorrect counts.
  if (_biasPool.length === numBiases) return _biasPool;
  return _biasPool.slice(0, numBiases);
}

/**
 * Returns the current capacity of the pooled weight and bias buffers.
 * Issue #2126: Exported for testing pool growth and reuse behaviour.
 */
export function getPoolCapacities(): {
  weightCapacity: number;
  biasCapacity: number;
} {
  return {
    weightCapacity: _weightPool.length,
    biasCapacity: _biasPool.length,
  };
}

/**
 * Resets the pooled buffers to zero capacity.
 * Issue #2126: Exported for testing pool growth behaviour.
 */
export function resetPoolBuffers(): void {
  _weightPool = new Float64Array(0);
  _biasPool = new Float64Array(0);
}

/**
 * Computes and caches structure-dependent score components.
 * Issue #1023: Performance optimisation for large creatures.
 * Issue #1043: Uses Neuron.getComplexityPenalty() to leverage per-neuron caching.
 * Issue #1011: Also caches max/avg weight/bias statistics to avoid redundant
 * iterations over synapses and neurons.
 * Issue #1521: Always uses WASM/SIMD for batch weight/bias statistics, and
 * throws when the WASM bundle is unavailable.
 *
 * @param creature - The creature to compute components for
 * @returns Cached score components
 */
function computeAndCacheScoreComponents(
  creature: Creature,
): CachedScoreComponents {
  // Check if cache is valid
  if (creature.cachedScoreComponents) {
    return creature.cachedScoreComponents;
  }

  // Compute structure-dependent values
  // Issue #1043: Use neuron's cached complexity penalty instead of calling
  // Activations.find() directly. The neuron caches the penalty and clears it
  // when setSquash() is called.
  let squashComplexityPenalty = 0;

  // Squash complexity must be computed in TS (depends on neuron type registry)
  const neurons = creature.neurons;
  const endIndex = neurons.length;
  for (let indx = creature.input; indx < endIndex; indx++) {
    squashComplexityPenalty += neurons[indx].getComplexityPenalty();
  }

  // Issue #1521: Batch weight/bias statistics via WASM/SIMD
  const weights = extractWeights(creature);
  const biases = extractBiases(creature);
  const stats = wasmComputeScoreComponents(weights, biases);
  let maxWeightBias = stats.maxWeightBias;
  const secondMaxWeightBias = stats.secondMaxWeightBias;
  let totalWeightBias = stats.totalWeightBias;
  const countWeightBias = stats.countWeightBias;

  assert(countWeightBias > 0, "Count is 0");

  // Handle overflow protection.
  // Issue #2378: upgrade from info to warn and include the creature UUID
  // so the offending lineage can be traced in production logs. Previously
  // thousands of "Max is too large" info lines were emitted with no way to
  // identify which creature produced them.
  // Issue #4306: only the log is gated, to once per run. The cap below still
  // applies on every call. It changes only the cached max/total statistics,
  // not the weights or biases, which the magnitude penalty charges directly.
  if (
    maxWeightBias > Number.MAX_SAFE_INTEGER ||
    totalWeightBias > Number.MAX_SAFE_INTEGER
  ) {
    if (!overflowWarningLogged) {
      overflowWarningLogged = true;
      getLogger().warn(
        `🗜️ [Score] Weight/bias magnitude overflow on creature ` +
          `${creature.uuid ?? "unknown"}: ` +
          `max=${maxWeightBias}, total=${totalWeightBias}. ` +
          `Capped the cached max/total statistics at ${Number.MAX_SAFE_INTEGER}; ` +
          `the weights and biases themselves are unchanged and the magnitude ` +
          `penalty still charges each one. ` +
          `Logged once per run; later overflows are not reported.`,
      );
    }
    if (maxWeightBias > Number.MAX_SAFE_INTEGER) {
      maxWeightBias = Number.MAX_SAFE_INTEGER;
    }
    if (totalWeightBias > Number.MAX_SAFE_INTEGER) {
      totalWeightBias = Number.MAX_SAFE_INTEGER;
    }
  }

  assertFiniteNonNegative(maxWeightBias, "Max");
  assertFiniteNonNegative(totalWeightBias, "Total");

  const avgWeightBias = countWeightBias > 0
    ? totalWeightBias / countWeightBias
    : 0;

  const hiddenNeuronCount = neurons.length - creature.input - creature.output;

  // Cache the computed values
  // Issue #1045: Also cache total and count for incremental updates
  // Issue #1442: Also cache secondMaxWeightBias for O(1) max recovery
  const cached: CachedScoreComponents = {
    hiddenNeuronCount,
    squashComplexityPenalty,
    maxWeightBias,
    avgWeightBias,
    totalWeightBias,
    countWeightBias,
    secondMaxWeightBias,
    sumValuePenalty: sumOfValuePenalties(weights, biases),
  };
  creature.cachedScoreComponents = cached;

  return cached;
}

function calculateScore(
  error: number,
  creature: Creature,
  growthCost: number,
): number {
  // Get or compute cached structure-dependent values
  const cached = computeAndCacheScoreComponents(creature);

  const meanValuePenalty = cached.countWeightBias > 0
    ? cached.sumValuePenalty / cached.countWeightBias
    : 0;

  const score = wasmCalculateScore({
    error,
    hiddenNeuronCount: cached.hiddenNeuronCount,
    synapseCount: creature.synapses.length,
    squashComplexityPenalty: cached.squashComplexityPenalty,
    meanValuePenalty,
    growthCost,
    semanticVersion: creature.semanticVersion,
  });
  assert(score <= 1, `Score: ${score} is greater than 1`);

  return score;
}

/**
 * Incrementally updates the score after a single weight change.
 * Issue #1045: Avoid full recalculation for weight-only mutations.
 *
 * This function updates the cached weight/bias statistics incrementally
 * instead of iterating over all synapses and neurons.
 *
 * @param creature - The creature to score
 * @param error - The error value from fitness evaluation
 * @param growthCost - The cost factor for network complexity
 * @param oldWeight - The previous weight value
 * @param newWeight - The new weight value
 * @returns The updated score
 */
export function updateScoreForWeightChange(
  creature: Creature,
  error: number,
  growthCost: number,
  oldWeight: number,
  newWeight: number,
): number {
  assertFiniteNonNegative(error, "Error");
  assertFiniteNumber(oldWeight, "Old weight");
  assertFiniteNumber(newWeight, "New weight");

  // Ensure we have cached values; if not, compute them
  if (!creature.cachedScoreComponents) {
    computeAndCacheScoreComponents(creature);
  }

  const cached = creature.cachedScoreComponents!;

  // Calculate the change in total weight/bias
  const oldAbs = Math.abs(oldWeight);
  const newAbs = Math.abs(newWeight);
  const newTotal = cached.totalWeightBias - oldAbs + newAbs;

  // Update the average
  const newAvg = newTotal / cached.countWeightBias;

  // Update the max and secondMax
  // Issue #1442: Use secondMax for O(1) max recovery when possible.
  // secondMax < 0 means it is stale and cannot be trusted.
  let newMax = cached.maxWeightBias;
  let newSecondMax = cached.secondMaxWeightBias;

  if (newAbs > newMax) {
    // New value exceeds current max
    newSecondMax = newMax;
    newMax = newAbs;
  } else if (oldAbs === cached.maxWeightBias && newAbs < oldAbs) {
    // The old value was the max and is now smaller
    if (newSecondMax >= 0) {
      // Use the runner-up to avoid a full scan (O(1) instead of O(n))
      if (newAbs >= newSecondMax) {
        newMax = newAbs;
      } else {
        newMax = newSecondMax;
      }
      // secondMax is consumed; mark as stale
      newSecondMax = -1;
    } else {
      // secondMax is stale, must scan to find new max and secondMax
      const result = scanMaxForWeightChange(creature, oldWeight, newWeight);
      newMax = result.max;
      newSecondMax = result.secondMax;
    }
  } else {
    // Invalidate secondMax if the old value matched it and was reduced
    if (oldAbs === newSecondMax && newAbs < oldAbs) {
      newSecondMax = -1;
    }
    // Track new runner-up values
    if (newSecondMax >= 0 && newAbs > newSecondMax && newAbs < newMax) {
      newSecondMax = newAbs;
    }
  }

  // Update the cache with new values
  creature.cachedScoreComponents = {
    ...cached,
    maxWeightBias: newMax,
    avgWeightBias: newAvg,
    totalWeightBias: newTotal,
    secondMaxWeightBias: newSecondMax,
    // One value moved, so the running penalty sum moves with it in O(1).
    sumValuePenalty: cached.sumValuePenalty - magnitudePenalty(oldAbs) +
      magnitudePenalty(newAbs),
  };

  return calculateScore(error, creature, growthCost);
}

/**
 * Incrementally updates the score after a single bias change.
 * Issue #1045: Avoid full recalculation for bias-only mutations.
 *
 * This function updates the cached weight/bias statistics incrementally
 * instead of iterating over all synapses and neurons.
 *
 * @param creature - The creature to score
 * @param error - The error value from fitness evaluation
 * @param growthCost - The cost factor for network complexity
 * @param oldBias - The previous bias value
 * @param newBias - The new bias value
 * @returns The updated score
 */
export function updateScoreForBiasChange(
  creature: Creature,
  error: number,
  growthCost: number,
  oldBias: number,
  newBias: number,
): number {
  assertFiniteNonNegative(error, "Error");
  assertFiniteNumber(oldBias, "Old bias");
  assertFiniteNumber(newBias, "New bias");

  // Ensure we have cached values; if not, compute them
  if (!creature.cachedScoreComponents) {
    computeAndCacheScoreComponents(creature);
  }

  const cached = creature.cachedScoreComponents!;

  // Calculate the change in total weight/bias
  const oldAbs = Math.abs(oldBias);
  const newAbs = Math.abs(newBias);
  const newTotal = cached.totalWeightBias - oldAbs + newAbs;

  // Update the average
  const newAvg = newTotal / cached.countWeightBias;

  // Update the max and secondMax
  // Issue #1442: Use secondMax for O(1) max recovery when possible.
  // secondMax < 0 means it is stale and cannot be trusted.
  let newMax = cached.maxWeightBias;
  let newSecondMax = cached.secondMaxWeightBias;

  if (newAbs > newMax) {
    // New value exceeds current max
    newSecondMax = newMax;
    newMax = newAbs;
  } else if (oldAbs === cached.maxWeightBias && newAbs < oldAbs) {
    // The old value was the max and is now smaller
    if (newSecondMax >= 0) {
      // Use the runner-up to avoid a full scan (O(1) instead of O(n))
      if (newAbs >= newSecondMax) {
        newMax = newAbs;
      } else {
        newMax = newSecondMax;
      }
      // secondMax is consumed; mark as stale
      newSecondMax = -1;
    } else {
      // secondMax is stale, must scan to find new max and secondMax
      const result = scanMaxForBiasChange(creature, oldBias, newBias);
      newMax = result.max;
      newSecondMax = result.secondMax;
    }
  } else {
    // Invalidate secondMax if the old value matched it and was reduced
    if (oldAbs === newSecondMax && newAbs < oldAbs) {
      newSecondMax = -1;
    }
    // Track new runner-up values
    if (newSecondMax >= 0 && newAbs > newSecondMax && newAbs < newMax) {
      newSecondMax = newAbs;
    }
  }

  // Update the cache with new values
  creature.cachedScoreComponents = {
    ...cached,
    maxWeightBias: newMax,
    avgWeightBias: newAvg,
    totalWeightBias: newTotal,
    secondMaxWeightBias: newSecondMax,
    // One value moved, so the running penalty sum moves with it in O(1).
    sumValuePenalty: cached.sumValuePenalty - magnitudePenalty(oldAbs) +
      magnitudePenalty(newAbs),
  };

  return calculateScore(error, creature, growthCost);
}

/** Result of scanning for new max and second-max values. */
interface MaxScanResult {
  max: number;
  secondMax: number;
}

/**
 * Scans all weights and biases to find the new max and second-max after a
 * weight change when the old value was the previous maximum.
 * Issue #1045: Helper for incremental updates.
 * Issue #1442: Also returns secondMax to avoid future full scans.
 * Issue #1521: The scan always runs in WASM (Issue #4294: no TypeScript copy).
 * An old value no longer present in the creature is passed as an out-of-range
 * index (`weights.length`), so nothing is excluded.
 *
 * @param creature - The creature
 * @param oldWeight - The previous weight (being replaced)
 * @param newWeight - The new weight
 * @returns The new max and second-max values
 */
function scanMaxForWeightChange(
  creature: Creature,
  oldWeight: number,
  newWeight: number,
): MaxScanResult {
  const weights = extractWeights(creature);
  const biases = extractBiases(creature);
  // Issue #2122: Direct for loop instead of .findIndex() to avoid closure overhead
  let excludeIdx = weights.length;
  for (let i = 0, len = weights.length; i < len; i++) {
    if (weights[i] === oldWeight) {
      excludeIdx = i;
      break;
    }
  }
  return wasmScanMaxWeight(weights, biases, excludeIdx, newWeight);
}

/**
 * Scans all weights and biases to find the new max and second-max after a
 * bias change when the old value was the previous maximum.
 * Issue #1045: Helper for incremental updates.
 * Issue #1442: Also returns secondMax to avoid future full scans.
 * Issue #1521: The scan always runs in WASM (Issue #4294: no TypeScript copy).
 * An old bias no longer present in the creature is passed as an out-of-range
 * index (`biases.length`), so nothing is excluded.
 *
 * @param creature - The creature
 * @param oldBias - The previous bias (being replaced)
 * @param newBias - The new bias
 * @returns The new max and second-max values
 */
function scanMaxForBiasChange(
  creature: Creature,
  oldBias: number,
  newBias: number,
): MaxScanResult {
  const weights = extractWeights(creature);
  const biases = extractBiases(creature);
  // Issue #2122: Direct for loop instead of .slice().findIndex() to avoid
  // O(n) array allocation and closure overhead
  let biasOffset = biases.length;
  for (let i = 0, len = biases.length; i < len; i++) {
    if (biases[i] === oldBias) {
      biasOffset = i;
      break;
    }
  }
  return wasmScanMaxBias(weights, biases, biasOffset, newBias);
}
