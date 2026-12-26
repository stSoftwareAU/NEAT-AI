/**
 * WASM Activation Methods Integration
 *
 * Issue #1143 - WASM Migration Phase 11: Integrate WASM activation methods into backpropagation
 * Issue #1236 - Remove useJs parameter and JS activation fallback paths
 * Issue #1241 - Final cleanup: remove all WASM feature flags and env variables
 * Issue #1256 - Backend is an implementation detail. No env vars required for normal use.
 * Issue #4295 - The scalar squash / derivative / unSquash / calculateError maths
 * lives only in neat-core; every caller goes through this module by name.
 *
 * All activation methods delegate to WASM unconditionally. WASM must always be
 * available and all squash functions must be defined in WASM.
 *
 * The one exception is `StdInverse` forward squash and unSquash, which are
 * computed here in TypeScript (f64) by {@link stdInverseSquash} and
 * {@link stdInverseUnSquash}. This is explicit, not a fallback: WASM computes in
 * f32 (observed: wasmSquash(LOGISTIC, 0.3) = 0.5744425058364868 against the f64
 * 0.574442516811659), and StdInverse yields values near +/-1e12 where f32
 * rounding is thousands of units, which breaks the round trips in
 * test/methods/activations/UnSquashRoundTrip.ts. neat-core has no f64 export for
 * it. Nothing in this module catches a WASM failure and retries in TypeScript.
 */

import { ActivationError } from "@errors/ActivationError.ts";
import { WasmError } from "@errors/WasmError.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { getSquashType, resolveWasmSquashName } from "@wasm/SquashType.ts";
// Side-effect import: ensures WASM is loaded when this module is first evaluated.
// Without this, direct imports of ActivationMethods.ts (bypassing mod.ts) would
// miss the auto-init that was previously in WasmActivation.ts.
import "./WasmAutoInit.ts";
import {
  wasmCalculateError,
  wasmDerivative,
  wasmLimitRange,
  wasmSafeZoneAdjustment,
  wasmSafeZoneAdjustmentBatch,
  wasmSquash,
  wasmUnSquash,
} from "@wasm/WasmStandaloneFunctions.ts";

/** Resolve a squash name to its WASM type, or throw if WASM does not define it. */
function resolveSquashType(squashName: string): number {
  const resolvedName = resolveWasmSquashName(squashName);
  if (resolvedName === undefined) {
    throw new WasmError(
      `Squash function '${squashName}' is not defined in WASM. All squash functions must be implemented in Rust/WASM.`,
      "ACTIVATION_FAILED",
    );
  }
  return getSquashType(resolvedName);
}

/**
 * StdInverse forward squash in f64 (see module doc for why it is not WASM).
 */
function stdInverseSquash(x: number): number {
  // Avoid division by very small numbers that can lead to Infinity or NaN
  const safeX = Math.abs(x) < 1e-15 ? (x > 0 ? 1e-15 : -1e-15) : x;
  const value = safeX !== 0 ? 1 / safeX : 0;
  return Activations.find("StdInverse").range.limit(value, x);
}

/**
 * StdInverse unSquash in f64 (see module doc for why it is not WASM).
 */
function stdInverseUnSquash(activation: number, hint?: number): number {
  Activations.find("StdInverse").range.validate(activation, hint);

  if (!Number.isFinite(activation) || Math.abs(activation) < 1e-15) {
    if (typeof hint === "number" && Number.isFinite(hint)) return hint;
    return activation > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
  }

  return 1 / activation;
}

/**
 * Check if a squash function is supported by WASM.
 *
 * @param squashName - The name of the squash function
 * @returns true if the squash function is supported by WASM
 */
export function isWasmSquashSupported(squashName: string): boolean {
  return resolveWasmSquashName(squashName) !== undefined;
}

/**
 * Calculate the error in value-space for backpropagation.
 * Delegates to WASM unconditionally.
 *
 * @param squashName - The name of the squash function
 * @param currentActivation - The neuron's current output (after squash)
 * @param targetActivation - The desired output
 * @param currentValue - The pre-squash value (hint for unSquash)
 * @returns The calculated error value
 */
export function calculateError(
  squashName: string,
  currentActivation: number,
  targetActivation: number,
  currentValue: number,
): number {
  const squashType = resolveSquashType(squashName);
  return wasmCalculateError(
    squashType,
    currentActivation,
    targetActivation,
    currentValue,
  );
}

/**
 * Get the safe zone adjustment factor for backpropagation.
 * Delegates to WASM unconditionally.
 *
 * @param squashName - The name of the squash function
 * @param rawInput - The raw input value before squashing
 * @param error - The error value from backpropagation
 * @param weight - An optional synapse weight (defaults to 1.0)
 * @returns A value between 0 and 1 indicating backpropagation safety
 */
export function safeZoneAdjustment(
  squashName: string,
  rawInput: number,
  error: number,
  weight?: number,
): number {
  const squashType = resolveSquashType(squashName);
  return wasmSafeZoneAdjustment(squashType, rawInput, error, weight);
}

/**
 * Issue #1376 - Batch safe zone adjustment for backward pass inner loop.
 *
 * Processes multiple safe zone adjustments in a single WASM call, eliminating
 * per-synapse boundary crossing overhead. Replaces S individual WASM calls with 1.
 *
 * @param squashTypes - Uint8Array of SquashType enum values (pre-resolved)
 * @param rawInputs - Float32Array of pre-squash values for upstream neurons
 * @param error - The provisional error per link (same for all synapses)
 * @param weights - Float32Array of synapse weights
 * @returns Float32Array of safe zone factors (0.0 to 1.0)
 */
export function safeZoneAdjustmentBatch(
  squashTypes: Uint8Array,
  rawInputs: Float32Array,
  error: number,
  weights: Float32Array,
): Float32Array {
  return wasmSafeZoneAdjustmentBatch(squashTypes, rawInputs, error, weights);
}

/**
 * Convert activation value back to pre-squash value.
 * Delegates to WASM unconditionally (except StdInverse, see the module doc).
 *
 * @param squashName - The name of the squash function
 * @param activation - The squashed activation value to invert
 * @param hint - An optional hint value to guide the inverse
 * @returns The unsquashed value
 */
export function unSquash(
  squashName: string,
  activation: number,
  hint?: number,
): number {
  // StdInverse stays in f64 TypeScript: see the module doc.
  if (squashName === "StdInverse") {
    return stdInverseUnSquash(activation, hint);
  }

  const squashType = resolveSquashType(squashName);
  return wasmUnSquash(squashType, activation, hint);
}

/** Largest finite f32; WASM converts every argument to f32. */
const F32_MAX = 3.4028234663852886e38;

/**
 * Hold a finite value inside the f32 range before it crosses into WASM.
 * Otherwise the f64 -> f32 conversion makes it Infinity, and squashes such as
 * Cosine or BENT_IDENTITY return NaN for a finite input (the removed
 * TypeScript maths returned a finite number). A non-finite input is squashed
 * as 0 by {@link squash} before this runs.
 */
function clampToF32Range(value: number): number {
  return value > F32_MAX ? F32_MAX : value < -F32_MAX ? -F32_MAX : value;
}

/**
 * Apply squash function to a value.
 * Delegates to WASM unconditionally (except StdInverse, see the module doc).
 * A non-finite input (NaN, +/-Infinity) is squashed as 0: the result is
 * squash(name, 0), so it is always finite and never throws. Passed to WASM, a
 * NaN mostly came back NaN and +/-Infinity came back saturated (or, for Cosine,
 * SINE and TAN, as the value at the f32 maximum). StdInverse is the exception:
 * it returns 0 for +/-Infinity, its 1/x limit, because squash(0) is its 1/0
 * pole, and it still throws ActivationError (NON_FINITE_RESULT) for NaN. The removed TypeScript classes had no common rule:
 * only ISRU, LOGISTIC, LeakyReLU, Mish, ReLU, ReLU6, SOFTMAX, SOFTSIGN, SQRT,
 * SQUARE, STEP, Swish, TAN and TANH returned squash(0) for all three
 * non-finite inputs; the rest returned NaN, threw ActivationError, or returned
 * a saturated or range-bound value (CHANGELOG.md, Issue #4295, lists them).
 * The production forward pass is WASM's own and does not go through this
 * function.
 *
 * @param squashName - The name of the squash function
 * @param value - The value to squash
 * @returns The squashed activation value
 */
export function squash(
  squashName: string,
  value: number,
): number {
  // StdInverse stays in f64 TypeScript: see the module doc. +/-Infinity gives
  // 0, the 1/x limit, not squash(0), which is the 1/0 pole. NaN is not guarded:
  // it reaches range.limit, which throws ActivationError (NON_FINITE_RESULT).
  if (squashName === "StdInverse") {
    return stdInverseSquash(value);
  }

  // Every other squash squashes a non-finite input as 0 (see the doc comment).
  const input = Number.isFinite(value) ? value : 0;

  const squashType = resolveSquashType(squashName);
  const result = wasmSquash(squashType, clampToF32Range(input));
  // WASM computes in f32, so a finite input near the f32 maximum can overflow
  // to +/-Infinity inside the kernel (BENT_IDENTITY squares it). The removed
  // TypeScript maths returned a finite number, so a finite input never yields
  // an infinite result here: the declared range holds it at the bound.
  // Any result outside the declared range is limited too, as the removed
  // TypeScript squash always did. Softplus underflows to exactly 0 in f32 for a
  // large negative input, under its declared 1e-15 floor (Issue #4298), and
  // returns 200 for input 200, above its declared high of 100. The declared
  // range clamps in f64; core's f32 limitRange cannot hold a bound such as
  // MAX_SAFE_INTEGER exactly.
  const range = Activations.find(squashName).range;
  if (result < range.low || result > range.high) {
    return range.limit(result, input);
  }
  return result;
}

/**
 * Derivative of a squash function at a pre-squash value.
 * Delegates to WASM unconditionally. A non-finite input throws ActivationError
 * (NON_FINITE_INPUT), for every squash, instead of WASM's silent 0/NaN. Of the
 * removed TypeScript methods, 15 threw for a non-finite input; the rest
 * returned NaN, 0 or a finite slope.
 *
 * @param squashName - The name of the squash function
 * @param value - The pre-squash value
 * @returns The derivative at `value`
 */
export function derivative(squashName: string, value: number): number {
  const squashType = resolveSquashType(squashName);
  if (!Number.isFinite(value)) {
    throw new ActivationError(
      `Non-finite input to ${squashName}.derivative: ${value}`,
      "NON_FINITE_INPUT",
      squashName,
      value,
    );
  }
  return wasmDerivative(squashType, value);
}

/**
 * Clamp a value into the activation range of a squash function.
 * Delegates to WASM unconditionally.
 *
 * @param squashName - The name of the squash function
 * @param value - The value to limit
 * @returns The value limited to the squash function's range
 */
export function limitRange(squashName: string, value: number): number {
  return wasmLimitRange(resolveSquashType(squashName), value);
}
