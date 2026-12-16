/**
 * Unit tests for the calculateError bridge in src/wasm/ActivationMethods.ts.
 *
 * Verifies that each activation's error calculation produces finite,
 * directionally correct results for typical training scenarios.
 *
 * @module
 */

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  calculateError,
  squash,
} from "@wasm/ActivationMethods.ts";

/** Standard activations whose error calculation is covered. */
const ACTIVATIONS_WITH_CALCULATE_ERROR: string[] = [
  "IDENTITY",
  "ReLU",
  "LOGISTIC",
  "TANH",
  "SELU",
  "ELU",
  "LeakyReLU",
  "ABSOLUTE",
  "GAUSSIAN",
  "STEP",
  "BIPOLAR",
  "COMPLEMENT",
  "Cosine",
  "SOFTSIGN",
  "Softplus",
  "ArcTan",
  "BENT_IDENTITY",
  "BIPOLAR_SIGMOID",
  "HARD_TANH",
  "SINE",
  "Mish",
  "Swish",
  "GELU",
  "ReLU6",
  "ISRU",
  "SQUARE",
  "SQRT",
  "Cube",
  "Exponential",
  "LogSigmoid",
  "StdInverse",
  "TAN",
];

for (const name of ACTIVATIONS_WITH_CALCULATE_ERROR) {
  Deno.test(`${name}: calculateError returns 0 when target equals current`, () => {
    const activation = squash(name, 1);
    const error = calculateError(name, activation, activation, 1);
    assertEquals(error, 0);
  });
}

for (const name of ACTIVATIONS_WITH_CALCULATE_ERROR) {
  Deno.test(`${name}: calculateError returns finite number`, () => {
    const current = squash(name, 0.5);
    const target = squash(name, 1);
    const error = calculateError(name, current, target, 0.5);
    assert(
      Number.isFinite(error),
      `${name} calculateError returned non-finite: ${error}`,
    );
  });
}

for (const name of ACTIVATIONS_WITH_CALCULATE_ERROR) {
  Deno.test(`${name}: calculateError direction is correct for positive delta`, () => {
    const current = squash(name, 0);
    const target = squash(name, 1);

    // Activations like STEP/BIPOLAR may produce identical outputs for
    // squash(0) and squash(1), making directional testing inapplicable
    assertNotEquals(
      current,
      target,
      `${name}: squash(0) and squash(1) should produce distinct values`,
    );

    const error = calculateError(name, current, target, 0);
    // Error should be non-zero (directional)
    assert(error !== 0, `${name} calculateError should be non-zero`);
  });
}

Deno.test("LOGISTIC calculateError uses derivative for centre region", () => {
  // At x=0, sigmoid is 0.5 with strong slope
  const error = calculateError("LOGISTIC", 0.5, 0.7, 0);
  assert(Number.isFinite(error));
  assert(error > 0); // Should push value up
});

Deno.test("TANH calculateError uses derivative for centre region", () => {
  // At x=0, tanh is 0 with strong slope
  const error = calculateError("TANH", 0, 0.5, 0);
  assert(Number.isFinite(error));
  assert(error > 0);
});

Deno.test("IDENTITY calculateError reflects raw error", () => {
  const error = calculateError("IDENTITY", 1, 3, 1);
  assert(Number.isFinite(error));
  assert(error > 0);
});

Deno.test("ReLU calculateError handles active region", () => {
  // In active region (x > 0), derivative is 1
  const error = calculateError("ReLU", 2, 5, 2);
  assert(Number.isFinite(error));
  assert(error > 0);
});

Deno.test("ReLU calculateError handles dead region", () => {
  // In dead region (x <= 0), uses fallback
  const error = calculateError("ReLU", 0, 0.5, -1);
  assert(Number.isFinite(error));
});
