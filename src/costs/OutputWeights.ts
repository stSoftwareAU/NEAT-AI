/**
 * @module
 *
 * Per-output weights for a weighted mean squared error (`outputWeights`).
 *
 * A multi-output creature whose outputs live on very different scales (GRQ's
 * FX creatures forecast five horizons, 30 to 365 days ahead) is dominated by
 * its largest output under plain MSE. With `outputWeights` each output's
 * squared error is multiplied by its weight and the weighted errors are
 * averaged over the outputs:
 *
 * ```text
 * weighted MSE = mean over records of ( Σ_k w_k · (target_k − output_k)² ) / outputs
 * ```
 *
 * RMSE is the root of that weighted MSE.
 *
 * **TypeScript only calls Rust.** The weighted cost is computed by
 * `rust_scorer --output-weights` for scoring and by `libneat_ai_backpropagation`
 * (`outputWeights` in the train request) for training. There is no TypeScript
 * or WASM implementation and no fallback: a request that cannot reach a Rust
 * engine that applies the weights fails loud rather than scoring or training
 * unweighted.
 *
 * NEAT-AI-core owns the numeric rule through WASM `validate_output_weights`, and
 * says which costs take weights through `cost_facts`. This module checks
 * configuration shape, delegates numeric validation at configuration time and
 * wherever the output count is known, and translates core's verdict into a
 * ConfigurationError.
 */
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { BUILT_IN_COST_NAMES } from "@costs/BuiltInCost.ts";
import { costFacts } from "@costs/CostTaskDescriptor.ts";
import "@wasm/WasmAutoInit.ts";
import { wasmValidateOutputWeights } from "@wasm/WasmStandaloneFunctions.ts";

/**
 * Validate configured output weights.
 *
 * @param weights - The configured weights, or `undefined` when unset.
 * @param costName - The configured cost name; it must be MSE or RMSE.
 * @returns A frozen copy of the weights, or `undefined` when unset.
 * @throws {ConfigurationError} when the weights are empty, hold a value that
 *   is not finite and greater than zero after Float32 conversion, or use a cost
 *   other than MSE or RMSE.
 */
export function validateOutputWeights(
  weights: readonly number[] | undefined,
  costName: string,
): readonly number[] | undefined {
  if (weights === undefined) return undefined;
  assertCoreOutputWeights(weights);
  if (!costFacts(costName).acceptsOutputWeights) {
    const allowed = BUILT_IN_COST_NAMES
      .filter((name) => costFacts(name).acceptsOutputWeights)
      .join(" or ");
    throw new ConfigurationError(
      `outputWeights needs cost ${allowed}; got cost ${costName}`,
      "CROSS_FIELD_VALIDATION",
    );
  }
  return Object.freeze([...weights]);
}

/** Check host input shape before wasm-bindgen can coerce values. */
function assertCoreOutputWeights(
  weights: readonly number[],
  outputCount?: number,
): void {
  if (!Array.isArray(weights)) {
    const shown = JSON.stringify(weights);
    throw new ConfigurationError(
      `outputWeights must be an array of numbers, one per output; got ${shown}`,
      "INVALID_TYPE",
    );
  }
  // Configuration requires a non-empty list; core also serves zero-output maths.
  if (weights.length === 0) {
    throw new ConfigurationError(
      "outputWeights must not be empty: give one weight per output, or leave it unset",
      "OUT_OF_RANGE",
    );
  }
  // Array iteration includes holes, which must not disappear before validation.
  for (const [index, weight] of weights.entries()) {
    if (typeof weight !== "number") {
      const shown = String(weight);
      throw new ConfigurationError(
        `outputWeights[${index}] must be a finite number; got ${shown}`,
        "NOT_FINITE",
      );
    }
  }
  const result = wasmValidateOutputWeights(
    new Float32Array(weights),
    outputCount ?? weights.length,
  );
  if (result.ok) return;
  if (result.kind === "wrongCount") {
    throw new ConfigurationError(
      `outputWeights has ${result.weights} weight(s) but the creature has ` +
        `${result.outputs} output(s); ${result.message}`,
      "CROSS_FIELD_VALIDATION",
    );
  }
  throw new ConfigurationError(
    `outputWeights[${result.index}] must be greater than zero and finite; ${result.message}`,
    "OUT_OF_RANGE",
  );
}

/**
 * Check that there is one weight per creature output.
 *
 * @param weights - Weights to validate, or `undefined` when unset (no check).
 * @param outputCount - The creature's output count.
 * @throws {ConfigurationError} when core refuses the values or output count.
 */
export function assertOutputWeightsMatchOutputs(
  weights: readonly number[] | undefined,
  outputCount: number,
): void {
  if (weights === undefined) return;
  assertCoreOutputWeights(weights, outputCount);
}

/**
 * Refuse output weights on an entry point that cannot apply them (an
 * environment or reinforcement-learning run has no dataset to weight).
 *
 * @param weights - Validated weights, or `undefined` when unset (no check).
 * @param entryPoint - The entry point's name, quoted in the error.
 * @throws {ConfigurationError} when weights are set.
 */
export function refuseOutputWeights(
  weights: readonly number[] | undefined,
  entryPoint: string,
): void {
  if (weights === undefined) return;
  throw new ConfigurationError(
    `outputWeights applies to dataset scoring and training only; ` +
      `${entryPoint} cannot apply it. Remove outputWeights from the options.`,
    "CROSS_FIELD_VALIDATION",
  );
}

/**
 * The `rust_scorer --output-weights` value: the weights comma-separated, each
 * in JavaScript's shortest round-trip form (e.g. `3,1,0.5`).
 */
export function formatOutputWeights(weights: readonly number[]): string {
  return weights.map((weight) => String(weight)).join(",");
}
