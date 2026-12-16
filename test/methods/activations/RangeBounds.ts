/**
 * Unit tests for activation function range bounds compliance.
 *
 * For each activation function, verify that squash(x) stays within the
 * declared range for a variety of inputs including extreme values.
 *
 * @module
 */

import { assert, assertEquals } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import { squash } from "@wasm/ActivationMethods.ts";

/** All activation names to test (the 31 from the issue + ABSOLUTE). */
const ALL_ACTIVATION_NAMES: string[] = [
  "ABSOLUTE",
  "ArcTan",
  "BENT_IDENTITY",
  "BIPOLAR",
  "BIPOLAR_SIGMOID",
  "COMPLEMENT",
  "Cosine",
  "Cube",
  "ELU",
  "Exponential",
  "GAUSSIAN",
  "GELU",
  "HARD_TANH",
  "IDENTITY",
  "ISRU",
  "LeakyReLU",
  "LOGISTIC",
  "LogSigmoid",
  "Mish",
  "ReLU",
  "ReLU6",
  "SELU",
  "SINE",
  "Softplus",
  "SOFTSIGN",
  "SQRT",
  "SQUARE",
  "StdInverse",
  "STEP",
  "Swish",
  "TAN",
  "TANH",
];

/** Wide range of test inputs covering normal and extreme values. */
const TEST_INPUTS: number[] = [
  -1e6,
  -1000,
  -100,
  -10,
  -5,
  -2,
  -1,
  -0.5,
  -0.1,
  -0.01,
  0,
  0.01,
  0.1,
  0.5,
  1,
  2,
  5,
  10,
  100,
  1000,
  1e6,
];

// The removed TypeScript Softplus clamped to its declared 1e-15 floor; the raw
// WASM kernel underflows to exactly 0 for a large negative input (Issue #4298),
// so the bridge holds the result at the floor with core's own limitRange.
Deno.test("Softplus: squash holds its declared 1e-15 floor for a large negative input", () => {
  const low = Activations.find("Softplus").range.low;
  assertEquals(low, 1e-15);
  for (const x of [-100, -1000, -1e6]) {
    const result = squash("Softplus", x);
    assert(result >= low, `Softplus: squash(${x}) = ${result} < ${low}`);
    assertEquals(result, Math.fround(low), `Softplus: squash(${x})`);
  }
  // Above the floor the kernel's own value is untouched.
  assert(squash("Softplus", -10) > 4.5e-5);
});

for (const name of ALL_ACTIVATION_NAMES) {
  Deno.test(`${name}: squash output within declared range`, () => {
    const activation = Activations.find(name);
    const low = activation.range.low;
    const high = activation.range.high;

    // WASM computes in f32, so a declared bound that f32 cannot represent
    // (e.g. Number.MAX_SAFE_INTEGER) is held at its nearest f32.
    const low32 = Math.fround(low);
    const high32 = Math.fround(high);

    for (const x of TEST_INPUTS) {
      const result = squash(name, x);

      assert(
        Number.isFinite(result),
        `${name}: squash(${x}) = ${result}, expected finite`,
      );
      assert(
        result >= Math.min(low, low32),
        `${name}: squash(${x}) = ${result} < range low ${low}`,
      );
      assert(
        result <= Math.max(high, high32),
        `${name}: squash(${x}) = ${result} > range high ${high}`,
      );
    }
  });
}

// --- Specific range verification ---

Deno.test("LOGISTIC: range is (0, 1)", () => {
  const activation = Activations.find("LOGISTIC");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, 1);
});

Deno.test("TANH: range is (-1, 1)", () => {
  const activation = Activations.find("TANH");
  assertEquals(activation.range.low, -1);
  assertEquals(activation.range.high, 1);
});

Deno.test("ReLU: range is (0, MAX_SAFE_INTEGER)", () => {
  const activation = Activations.find("ReLU");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, Number.MAX_SAFE_INTEGER);
});

Deno.test("ReLU6: range is (0, 6)", () => {
  const activation = Activations.find("ReLU6");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, 6);
});

Deno.test("HARD_TANH: range is (-1, 1)", () => {
  const activation = Activations.find("HARD_TANH");
  assertEquals(activation.range.low, -1);
  assertEquals(activation.range.high, 1);
});

Deno.test("ArcTan: range is (-π/2, π/2)", () => {
  const activation = Activations.find("ArcTan");
  assertEquals(activation.range.low, -Math.PI / 2);
  assertEquals(activation.range.high, Math.PI / 2);
});

Deno.test("GAUSSIAN: range is (0, 1)", () => {
  const activation = Activations.find("GAUSSIAN");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, 1);
});

Deno.test("SINE: range is (-1, 1)", () => {
  const activation = Activations.find("SINE");
  assertEquals(activation.range.low, -1);
  assertEquals(activation.range.high, 1);
});

Deno.test("Cosine: range is (-1, 1)", () => {
  const activation = Activations.find("Cosine");
  assertEquals(activation.range.low, -1);
  assertEquals(activation.range.high, 1);
});

Deno.test("BIPOLAR: range is (-1, 1)", () => {
  const activation = Activations.find("BIPOLAR");
  assertEquals(activation.range.low, -1);
  assertEquals(activation.range.high, 1);
});

Deno.test("STEP: range is (0, 1)", () => {
  const activation = Activations.find("STEP");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, 1);
});

Deno.test("Exponential: range is (0, MAX_SAFE_INTEGER)", () => {
  const activation = Activations.find("Exponential");
  assertEquals(activation.range.low, 0);
  assertEquals(activation.range.high, Number.MAX_SAFE_INTEGER);
});
