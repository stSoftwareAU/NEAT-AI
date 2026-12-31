/**
 * The costs' arithmetic and rules are tested in NEAT-AI-core
 * (`neat-core/tests/cost_contract.rs`, #4487). These tests check that names,
 * numbers, missing values and errors get to core and back whole.
 */
import { assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import { BuiltInCost, type BuiltInCostName } from "@costs/BuiltInCost.ts";
import {
  wasmCostFinaliseMean,
  wasmCostOutputSquash,
} from "@wasm/WasmStandaloneFunctions.ts";

Deno.test("cost boundary - every built-in name reaches its own cost", () => {
  // Every cost gives this record a different figure.
  const target = new Float32Array([1, 0]);
  const output = new Float32Array([0.25, 0.25]);
  const expected: Record<BuiltInCostName, number> = {
    CROSS_ENTROPY: Math.log(16 / 3) / 2,
    MSE: 0.3125,
    RMSE: Math.sqrt(0.3125),
    MAE: 0.5,
    MAPE: 1.25e14,
    MSLE: Math.log(16e-15),
    HINGE: 1.75,
  };
  const names = Object.keys(expected) as BuiltInCostName[];
  for (const name of names) {
    const cost = new BuiltInCost(name);
    assertEquals(cost.getName(), name);
    const tolerance = Math.abs(expected[name]) * 1e-6;
    assertAlmostEquals(
      cost.calculate(target, output),
      expected[name],
      tolerance,
      name,
    );
  }
});

Deno.test("cost boundary - core's refusal arrives as an error with its words", () => {
  const crossEntropy = new BuiltInCost("CROSS_ENTROPY");
  for (const outside of [1.5, -0.25]) {
    assertThrows(
      () =>
        crossEntropy.calculate(
          new Float32Array([1]),
          new Float32Array([outside]),
        ),
      Error,
      `CROSS_ENTROPY: output[0] = ${outside} is outside [0,1]`,
    );
  }
});

Deno.test("cost boundary - dataset figure", () => {
  assertEquals(wasmCostFinaliseMean("RMSE", 8, 2), 2);
  assertEquals(wasmCostFinaliseMean("MSE", 8, 2), 4);
});

Deno.test("cost boundary - an output squash or none", () => {
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 2), "SOFTMAX");
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", 1), "LOGISTIC");
  assertEquals(wasmCostOutputSquash("CROSS_ENTROPY", -1), undefined);
  assertEquals(wasmCostOutputSquash("MSE", 1), undefined);
});

Deno.test("cost boundary - a run that names no cost", () => {
  assertEquals(wasmCostOutputSquash(undefined, 10), undefined);
});
