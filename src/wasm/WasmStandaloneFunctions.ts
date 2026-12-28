/**
 * WASM Standalone Functions
 *
 * Issue #1405 - Extracted from WasmActivation.ts as part of facade refactoring.
 *
 * Provides standalone WASM function wrappers for squash, derivative, unSquash,
 * safe zone adjustment, calculate error, range operations, score components,
 * the score formula (Issue #4303), output-weight validation, the cost contract
 * (Issue #4487) and version queries. Each function delegates to the corresponding WASM function pointer
 * obtained via WasmModuleLoader.
 */

import { WasmError } from "@errors/WasmError.ts";
import {
  getCalculateErrorFn,
  getCalculateScoreFn,
  getComputeScoreComponentsFn,
  getCostFactsFn,
  getCostFinaliseMeanFn,
  getCostOutputSquashFn,
  getCostRecordErrorFn,
  getCostShouldStopEarlyFn,
  getDerivativeFn,
  getGetRangeFn,
  getIsBetterChampionFn,
  getLimitRangeFn,
  getMagnitudeCostFn,
  getMagnitudePenaltyFn,
  getMeanMagnitudePenaltyFn,
  getSafeZoneAdjustmentBatchFn,
  getSafeZoneAdjustmentFn,
  getScanMaxBiasFn,
  getScanMaxWeightFn,
  getSquashFn,
  getSumMagnitudePenaltiesFn,
  getUnsquashFn,
  getValidateOutputWeightsFn,
  getValidateRangeFn,
  getValuePenaltyFn,
  getVersionFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import { requireWasm } from "@wasm/WasmTopologyOps.ts";

/** Core's numeric output-weight validation verdict. */
export type WasmOutputWeightsResult =
  | { ok: true }
  | {
    ok: false;
    kind: "wrongCount";
    weights: number;
    outputs: number;
    message: string;
  }
  | { ok: false; kind: "notPositive"; index: number; message: string };

/** Read core's verdict; an unavailable export or malformed answer fails loud. */
export function wasmValidateOutputWeights(
  weights: Float32Array,
  outputs: number,
  validate: ((weights: Float32Array, outputs: number) => string) | null =
    getValidateOutputWeightsFn(),
): WasmOutputWeightsResult {
  const fn = requireWasm(
    validate,
    "validate_output_weights",
    undefined,
    "OutputWeights",
  );
  let answer: unknown;
  try {
    answer = JSON.parse(fn(weights, outputs));
  } catch (cause) {
    throw new WasmError(
      "Core outputWeights validation failed",
      "INVALID_REQUEST",
      { cause },
    );
  }
  if (answer !== null && typeof answer === "object" && "ok" in answer) {
    if (answer.ok === true) return { ok: true };
    const result = answer as Record<string, unknown>;
    if (result.ok === false && typeof result.message === "string") {
      if (
        result.kind === "wrongCount" && typeof result.weights === "number" &&
        typeof result.outputs === "number"
      ) {
        return {
          ok: false,
          kind: result.kind,
          weights: result.weights,
          outputs: result.outputs,
          message: result.message,
        };
      }
      if (result.kind === "notPositive" && typeof result.index === "number") {
        return {
          ok: false,
          kind: result.kind,
          index: result.index,
          message: result.message,
        };
      }
    }
  }
  throw new WasmError(
    "Invalid core outputWeights validation response",
    "INVALID_REQUEST",
  );
}

/**
 * Range information for an activation function.
 * Issue #1142 - WASM Migration Phase 10: Implement range validation in Rust/WASM
 */
export interface WasmActivationRange {
  low: number;
  high: number;
}

/**
 * Standalone squash function test (for verification)
 */
export function wasmSquash(squashType: number, value: number): number {
  const fn = getSquashFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, value);
}

/**
 * Standalone derivative function
 * Issue #1138 - WASM Migration Phase 6: Implement derivative() in Rust/WASM
 */
export function wasmDerivative(squashType: number, value: number): number {
  const fn = getDerivativeFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, value);
}

/**
 * Standalone unsquash function
 * Issue #1139 - WASM Migration Phase 7: Implement unSquash() in Rust/WASM
 */
export function wasmUnSquash(
  squashType: number,
  activation: number,
  hint?: number,
): number {
  const fn = getUnsquashFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, activation, hint ?? Number.NaN);
}

/**
 * Standalone safe zone adjustment function
 * Issue #1140 - WASM Migration Phase 8: Implement safeZoneAdjustment() in Rust/WASM
 */
export function wasmSafeZoneAdjustment(
  squashType: number,
  rawInput: number,
  error: number,
  weight?: number,
): number {
  const fn = getSafeZoneAdjustmentFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, rawInput, error, weight ?? Number.NaN);
}

/**
 * Issue #1376 - Batch safe zone adjustment to eliminate per-synapse WASM boundary crossings.
 */
export function wasmSafeZoneAdjustmentBatch(
  squashTypes: Uint8Array,
  rawInputs: Float32Array,
  error: number,
  weights: Float32Array,
): Float32Array {
  const fn = getSafeZoneAdjustmentBatchFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashTypes, rawInputs, error, weights);
}

/**
 * Standalone calculate error function
 * Issue #1141 - WASM Migration Phase 9: Implement calculateError() in Rust/WASM
 */
export function wasmCalculateError(
  squashType: number,
  currentActivation: number,
  targetActivation: number,
  currentValue: number,
): number {
  const fn = getCalculateErrorFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, currentActivation, targetActivation, currentValue);
}

/**
 * Get the valid output range for an activation function.
 */
export function wasmGetRange(squashType: number): WasmActivationRange {
  const fn = getGetRangeFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  const arr = fn(squashType);
  return { low: arr[0], high: arr[1] };
}

/**
 * Validate that an activation value is within the valid range.
 */
export function wasmValidateRange(
  squashType: number,
  activation: number,
): boolean {
  const fn = getValidateRangeFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, activation);
}

/**
 * Clamp a value to the valid range for an activation function.
 */
export function wasmLimitRange(squashType: number, value: number): number {
  const fn = getLimitRangeFn();
  if (!fn) {
    throw new WasmError("WASM module not initialised", "MODULE_NOT_LOADED");
  }
  return fn(squashType, value);
}

/**
 * Get WASM module version
 */
export function wasmVersion(): string {
  const fn = getVersionFn();
  if (!fn) {
    return "not loaded";
  }
  return fn();
}
// ---------------------------------------------------------------------------
// Issue #1521 - WASM batch score computation
// ---------------------------------------------------------------------------

/** Result of WASM compute_score_components. */
export interface WasmScoreComponents {
  totalWeightBias: number;
  countWeightBias: number;
  maxWeightBias: number;
  secondMaxWeightBias: number;
}

/**
 * Issue #1521 - Batch-compute abs-sum, max, and second-max over weight and
 * bias arrays via WASM.
 *
 * Uses f64 precision to match JavaScript `number` semantics.
 * Returns the score components. Throws when the WASM bundle is unavailable.
 */
export function wasmComputeScoreComponents(
  weights: Float64Array,
  biases: Float64Array,
): WasmScoreComponents {
  const fn = requireWasm(
    getComputeScoreComponentsFn(),
    "wasmComputeScoreComponents",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );

  const result = fn(weights, biases);
  return {
    totalWeightBias: result[0],
    countWeightBias: result[1],
    maxWeightBias: result[2],
    secondMaxWeightBias: result[3],
  };
}

/** Result of WASM scan_max_weight / scan_max_bias. */
export interface WasmMaxScanResult {
  max: number;
  secondMax: number;
}

/**
 * Issue #1521 - Scan all weights and biases to find new max and second-max
 * after a weight change, via WASM.
 *
 * Returns the result. Throws when the WASM bundle is unavailable.
 */
export function wasmScanMaxWeight(
  weights: Float64Array,
  biases: Float64Array,
  excludeIdx: number,
  newWeight: number,
): WasmMaxScanResult {
  const fn = requireWasm(
    getScanMaxWeightFn(),
    "wasmScanMaxWeight",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );

  const result = fn(weights, biases, excludeIdx, newWeight);
  return { max: result[0], secondMax: result[1] };
}

/**
 * Issue #1521 - Scan all weights and biases to find new max and second-max
 * after a bias change, via WASM.
 *
 * Returns the result. Throws when the WASM bundle is unavailable.
 */
export function wasmScanMaxBias(
  weights: Float64Array,
  biases: Float64Array,
  excludeIdx: number,
  newBias: number,
): WasmMaxScanResult {
  const fn = requireWasm(
    getScanMaxBiasFn(),
    "wasmScanMaxBias",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );

  const result = fn(weights, biases, excludeIdx, newBias);
  return { max: result[0], secondMax: result[1] };
}

// ---------------------------------------------------------------------------
// Issue #4303 - Score formula, owned by NEAT-AI-core
//
// These wrappers only marshal arguments. Each throws a named error when the
// WASM bundle is unavailable, and a core refusal propagates as the thrown
// Error core raised. None keeps a TypeScript copy of the formula.
// ---------------------------------------------------------------------------

/**
 * Penalty for a single non-negative weight or bias magnitude, via core's
 * `value_penalty`. Throws on a negative or non-finite value.
 */
export function wasmValuePenalty(value: number): number {
  const fn = requireWasm(
    getValuePenaltyFn(),
    "wasmValuePenalty",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn(value);
}

/**
 * Penalty for a weight or bias of any sign, via core's `magnitude_penalty`.
 * The sign is ignored and infinities are clamped; throws only on NaN.
 */
export function wasmMagnitudePenalty(value: number): number {
  const fn = requireWasm(
    getMagnitudePenaltyFn(),
    "wasmMagnitudePenalty",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn(value);
}

/**
 * Mean magnitude penalty over `values`, via core's `mean_magnitude_penalty`.
 * Non-finite values are skipped, and no finite value answers 0.
 */
export function wasmMeanMagnitudePenalty(values: Float64Array): number {
  const fn = requireWasm(
    getMeanMagnitudePenaltyFn(),
    "wasmMeanMagnitudePenalty",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn(values);
}

/**
 * Sum of magnitude penalties over weights then biases, via core's
 * `sum_magnitude_penalties`. Throws on NaN.
 */
export function wasmSumMagnitudePenalties(
  weights: Float64Array,
  biases: Float64Array,
): number {
  const fn = requireWasm(
    getSumMagnitudePenaltiesFn(),
    "wasmSumMagnitudePenalties",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn(weights, biases);
}

/** Inputs of core's `calculate_score`. */
export interface WasmCalculateScoreInput {
  /** Average error; must be finite and non-negative. */
  error: number;
  /** Number of hidden neurons; a whole, non-negative count. */
  hiddenNeuronCount: number;
  /** Number of synapses; a whole, non-negative count. */
  synapseCount: number;
  /** Sum of squash complexity over the neurons. */
  squashComplexityPenalty: number;
  /** Mean weight/bias magnitude penalty. */
  meanValuePenalty: number;
  /** Cost factor for network complexity. */
  growthCost: number;
  /** Creature semantic version; a missing or non-current major pays 1e-6. */
  semanticVersion?: string | null;
}

/**
 * The score formula, `1 - error - complexityPenalty - versionPenalty`, via
 * core's `calculate_score`. Throws on a negative error, a non-whole or
 * out-of-range count, or a negative or non-finite cost term.
 */
export function wasmCalculateScore(input: WasmCalculateScoreInput): number {
  const fn = requireWasm(
    getCalculateScoreFn(),
    "wasmCalculateScore",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn(
    input.error,
    input.hiddenNeuronCount,
    input.synapseCount,
    input.squashComplexityPenalty,
    input.meanValuePenalty,
    input.growthCost,
    input.semanticVersion ?? null,
  );
}

/**
 * Core's multiplier of the mean magnitude penalty in the complexity penalty,
 * via `magnitude_cost`.
 */
export function wasmMagnitudeCost(): number {
  const fn = requireWasm(
    getMagnitudeCostFn(),
    "wasmMagnitudeCost",
    getWasmLoadError(),
    "WasmStandaloneFunctions",
  );
  return fn();
}

// ===========================================================================
// Cost contract (Issue #4487)
// ===========================================================================

/** The cost export `name`, or an error that says why the bundle is missing. */
function costExport<T>(fn: T | null, name: string): T {
  return requireWasm(fn, name, undefined, "Costs");
}

/** Core's facts about a cost, as JSON. An unknown name is the neutral cost. */
export function wasmCostFacts(costName: string): string {
  return costExport(getCostFactsFn(), "cost_facts")(costName);
}

/** One record's error. Throws for a cost core does not have. */
export function wasmCostRecordError(
  costName: string,
  targets: Float32Array,
  outputs: Float32Array,
): number {
  const fn = costExport(getCostRecordErrorFn(), "cost_record_error");
  return fn(costName, targets, outputs);
}

/** The dataset's error from the sum of its records' errors. */
export function wasmCostFinaliseMean(
  costName: string,
  errorSum: number,
  recordCount: number,
): number {
  const fn = costExport(getCostFinaliseMeanFn(), "cost_finalise_mean");
  return fn(costName, errorSum, recordCount);
}

/** The squash a cost gives its outputs, or `undefined` when it has none. */
export function wasmCostOutputSquash(
  costName: string | undefined,
  outputs: number,
): string | undefined {
  const fn = costExport(getCostOutputSquashFn(), "cost_output_squash");
  return fn(costName ?? "", outputs);
}

/** Whether `error` meets a run's target under a cost. */
export function wasmCostShouldStopEarly(
  error: number,
  targetError: number,
  costName: string | undefined,
): boolean {
  const fn = costExport(getCostShouldStopEarlyFn(), "cost_should_stop_early");
  return fn(error, targetError, costName ?? "");
}

/** Whether a candidate's score replaces the champion's. */
export function wasmIsBetterChampion(
  candidateScore: number,
  bestScore: number,
): boolean {
  const fn = costExport(getIsBetterChampionFn(), "is_better_champion");
  return fn(candidateScore, bestScore);
}
