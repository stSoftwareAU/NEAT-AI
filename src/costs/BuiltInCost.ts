import type { CostInterface } from "@costs/CostInterface.ts";
import { costFacts } from "@costs/CostTaskDescriptor.ts";
import "@wasm/WasmAutoInit.ts";
import { wasmCostRecordError } from "@wasm/WasmStandaloneFunctions.ts";

/**
 * Built-in cost names supported by this library.
 *
 * These are exposed as a `readonly` tuple so TypeScript can provide:
 * - IDE autocompletion for known values
 * - compile-time prevention of invalid values (eg. "XYZ")
 *
 * NEAT-AI-core's `CostKind` owns the costs themselves.
 */
export const BUILT_IN_COST_NAMES = [
  "CROSS_ENTROPY",
  "MSE",
  "RMSE",
  "MAE",
  "MAPE",
  "MSLE",
  "HINGE",
] as const;

/** Union of built-in cost name string literals. */
export type BuiltInCostName = typeof BUILT_IN_COST_NAMES[number];

export function isBuiltInCostName(name: string): name is BuiltInCostName {
  return (BUILT_IN_COST_NAMES as readonly string[]).includes(name);
}

/**
 * A cost that NEAT-AI-core calculates (Issue #4487). `docs/api/COSTS_AND_ACTIVATIONS.md`
 * describes each one.
 */
export class BuiltInCost implements CostInterface {
  constructor(private readonly name: BuiltInCostName) {}

  /** The cost's name. */
  getName(): BuiltInCostName {
    return this.name;
  }

  /**
   * One record's error.
   *
   * @param target - The expected output values
   * @param output - The actual output values, one per target
   * @throws {Error} when the lengths differ, or the cost is `CROSS_ENTROPY`
   *   and an output is not a probability
   */
  calculate(target: Float32Array, output: Float32Array): number {
    return wasmCostRecordError(this.name, target, output);
  }
}

const SQUARED_ERROR = new BuiltInCost("MSE");

/**
 * The cost to add up over a dataset for a configured cost.
 *
 * `RMSE` is the root of the mean squared error, so its records are added up as
 * `MSE` and `wasmCostFinaliseMean` takes the root once, at the end. Adding up
 * the roots gives a different, smaller number (Issue #3853). Every other cost
 * is a plain mean and is returned unchanged.
 */
export function accumulationCostFor(cost: CostInterface): CostInterface {
  return costFacts(cost.getName()).rootOfMean ? SQUARED_ERROR : cost;
}
