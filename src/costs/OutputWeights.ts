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
 * This module is the one place the weights are validated:
 * {@link validateOutputWeights} at configuration time (evolve options and
 * train options alike), and {@link assertOutputWeightsMatchOutputs} wherever
 * the creature's output count is known.
 */
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { MSE } from "@costs/MSE.ts";
import { RMSE } from "@costs/RMSE.ts";

/** Costs the Rust engines can weight per output: MSE and RMSE. */
export const OUTPUT_WEIGHT_COSTS: readonly string[] = [MSE.NAME, RMSE.NAME];

/**
 * Validate configured output weights.
 *
 * @param weights - The configured weights, or `undefined` when unset.
 * @param costName - The configured cost name; it must be MSE or RMSE.
 * @param customCostConfigured - True when a `customCost` module is configured;
 *   a custom cost cannot be weighted by the Rust engines.
 * @returns A frozen copy of the weights, or `undefined` when unset.
 * @throws {ConfigurationError} when the weights are empty, hold a value that
 *   is not a finite number greater than zero, are combined with a cost other
 *   than MSE or RMSE, or are combined with `customCost`.
 */
export function validateOutputWeights(
  weights: readonly number[] | undefined,
  costName: string,
  customCostConfigured = false,
): readonly number[] | undefined {
  if (weights === undefined) return undefined;
  if (!Array.isArray(weights)) {
    const shown = JSON.stringify(weights);
    throw new ConfigurationError(
      `outputWeights must be an array of numbers, one per output; got ${shown}`,
      "INVALID_TYPE",
    );
  }
  if (weights.length === 0) {
    throw new ConfigurationError(
      "outputWeights must not be empty: give one weight per output, or leave it unset",
      "OUT_OF_RANGE",
    );
  }
  weights.forEach((weight, index) => {
    if (typeof weight !== "number" || !Number.isFinite(weight)) {
      const shown = String(weight);
      throw new ConfigurationError(
        `outputWeights[${index}] must be a finite number; got ${shown}`,
        "NOT_FINITE",
      );
    }
    if (weight <= 0) {
      throw new ConfigurationError(
        `outputWeights[${index}] must be greater than zero; got ${weight}`,
        "OUT_OF_RANGE",
      );
    }
  });
  if (customCostConfigured) {
    throw new ConfigurationError(
      "outputWeights cannot be combined with customCost: the weighted cost is " +
        "computed by the Rust scorer and trainer, which cannot run a custom cost",
      "CROSS_FIELD_VALIDATION",
    );
  }
  if (!OUTPUT_WEIGHT_COSTS.includes(costName)) {
    const allowed = OUTPUT_WEIGHT_COSTS.join(" or ");
    throw new ConfigurationError(
      `outputWeights needs cost ${allowed}; got cost ${costName}`,
      "CROSS_FIELD_VALIDATION",
    );
  }
  return Object.freeze([...weights]);
}

/**
 * Check that there is one weight per creature output.
 *
 * @param weights - Validated weights, or `undefined` when unset (no check).
 * @param outputCount - The creature's output count.
 * @throws {ConfigurationError} when the counts differ.
 */
export function assertOutputWeightsMatchOutputs(
  weights: readonly number[] | undefined,
  outputCount: number,
): void {
  if (weights === undefined || weights.length === outputCount) return;
  throw new ConfigurationError(
    `outputWeights has ${weights.length} weight(s) but the creature has ` +
      `${outputCount} output(s); give exactly one weight per output`,
    "CROSS_FIELD_VALIDATION",
  );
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
