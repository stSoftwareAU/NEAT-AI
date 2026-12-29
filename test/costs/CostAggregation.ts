/**
 * What to add up over a dataset (#3853). RMSE is the root of the mean, so its
 * records add up as MSE. The root itself is core's, and tested there.
 */
import { assertEquals, assertStrictEquals } from "@std/assert";
import { Costs } from "../../mod.ts";
import type { CostInterface } from "@costs/CostInterface.ts";
import { accumulationCostFor } from "@costs/BuiltInCost.ts";

class CustomCost implements CostInterface {
  getName(): string {
    return "CUSTOM_TEST_COST";
  }
  calculate(target: Float32Array, output: Float32Array): number {
    return Math.abs(target[0] - output[0]);
  }
}

Deno.test("accumulationCostFor - RMSE accumulates with MSE", () => {
  const accumulator = accumulationCostFor(Costs.find("RMSE"));
  assertEquals(accumulator.getName(), "MSE");

  // The accumulator is the squared error of one record, not its root.
  const target = new Float32Array([1, 1]);
  const output = new Float32Array([0, 2]);
  assertEquals(accumulator.calculate(target, output), 1);
});

Deno.test("accumulationCostFor - every other cost accumulates with itself", () => {
  for (const name of ["MSE", "MAE", "MAPE", "MSLE", "HINGE", "CROSS_ENTROPY"]) {
    const cost = Costs.find(name);
    assertStrictEquals(accumulationCostFor(cost), cost, name);
  }
  const custom = new CustomCost();
  assertStrictEquals(accumulationCostFor(custom), custom);
});
