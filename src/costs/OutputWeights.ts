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
 * the creature's output count is known. Whether a weight is usable, and
 * whether the count matches, is NEAT-AI-core's `validate_output_weights`, the
 * same check the Rust engines apply (Issue #4339); this module only checks the
 * option's shape and its cost, and words the refusal.
 */
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { MSE } from "@costs/MSE.ts";
import { RMSE } from "@costs/RMSE.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  getValidateOutputWeightsFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import { requireWasm } from "@wasm/WasmTopologyOps.ts";

/** Costs the Rust engines can weight per output: MSE and RMSE. */
export const OUTPUT_WEIGHT_COSTS: readonly string[] = [MSE.NAME, RMSE.NAME];

/**
 * Validate configured output weights.
 *
 * @param weights - The configured weights, or `undefined` when unset.
 * @param costName - The configured cost name; it must be MSE or RMSE.
 * @returns A frozen copy of the weights, or `undefined` when unset.
 * @throws {ConfigurationError} when the weights are empty, hold a value that
 *   is not a finite number greater than zero, or are combined with a cost
 *   other than MSE or RMSE.
 */
export function validateOutputWeights(
  weights: readonly number[] | undefined,
  costName: string,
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
    if (typeof weight !== "number") {
      throw new ConfigurationError(
        `outputWeights[${index}] must be a finite number; got ${
          String(weight)
        }`,
        "NOT_FINITE",
      );
    }
  });
  const refusal = coreOutputWeightsRefusal(weights, weights.length);
  if (refusal?.kind === "notPositive") {
    const index = refusal.index;
    const weight = weights[index];
    if (!Number.isFinite(weight)) {
      throw new ConfigurationError(
        `outputWeights[${index}] must be a finite number; got ${
          String(weight)
        }`,
        "NOT_FINITE",
      );
    }
    throw new ConfigurationError(
      weight <= 0
        ? `outputWeights[${index}] must be greater than zero; got ${weight}`
        : `outputWeights[${index}] is ${weight}, which core cannot use as a ` +
          `32-bit weight: ${refusal.message}`,
      "OUT_OF_RANGE",
    );
  }
  if (refusal) {
    throw new WasmError(
      `Core validate_output_weights refused a count it was given as ` +
        `matching: ${refusal.message}`,
      "INVALID_REQUEST",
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
  if (weights === undefined) return;
  const refusal = coreOutputWeightsRefusal(weights, outputCount);
  if (refusal === undefined) return;
  if (refusal.kind !== "wrongCount") {
    throw new ConfigurationError(
      `outputWeights must be validated before the output count is checked: ` +
        refusal.message,
      "CROSS_FIELD_VALIDATION",
    );
  }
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

/** Core's answer when it refuses output weights (Issue #4339). */
interface CoreOutputWeightsRefusal {
  readonly kind: "wrongCount" | "notPositive";
  readonly index: number;
  readonly message: string;
}

/**
 * Ask NEAT-AI-core whether `weights` can weight `outputs` outputs.
 *
 * @returns `undefined` when core accepts them, or core's refusal.
 * @throws {WasmError} when the bundle is missing or core's answer cannot be
 *   read.
 */
function coreOutputWeightsRefusal(
  weights: readonly number[],
  outputs: number,
): CoreOutputWeightsRefusal | undefined {
  const fn = requireWasm(
    getValidateOutputWeightsFn(),
    "validate_output_weights",
    getWasmLoadError(),
    "OutputWeights",
  );
  const raw = fn(Float32Array.from(weights), outputs);
  let answer: Record<string, unknown>;
  try {
    answer = JSON.parse(raw);
  } catch (cause) {
    throw new WasmError(
      `Core validate_output_weights answered with text that is not JSON: ${raw}`,
      "INVALID_REQUEST",
      { cause },
    );
  }
  if (answer.ok === true) return undefined;
  const kind = answer.kind;
  const index = answer.index ?? -1;
  if (
    answer.ok !== false ||
    (kind !== "wrongCount" && kind !== "notPositive") ||
    typeof index !== "number" ||
    typeof answer.message !== "string"
  ) {
    throw new WasmError(
      `Core validate_output_weights answered in an unknown shape: ${raw}`,
      "INVALID_REQUEST",
    );
  }
  return { kind, index, message: answer.message };
}
