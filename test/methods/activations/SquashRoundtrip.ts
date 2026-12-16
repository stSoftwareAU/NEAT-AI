/**
 * Unit tests for activation function squash/unSquash roundtrip correctness.
 *
 * For each activation that implements both squash and unSquash, verify:
 *   unSquash(squash(x)) ≈ x  (within numerical tolerance)
 *
 * Some activations are not invertible (e.g. STEP, BIPOLAR) or lose sign
 * information (ABSOLUTE, SQUARE, GAUSSIAN). These are tested with
 * appropriate constraints.
 *
 * @module
 */

import { assertAlmostEquals, assertEquals } from "@std/assert";
import { squash, unSquash } from "@wasm/ActivationMethods.ts";

/**
 * Activations with straightforward invertibility where
 * unSquash(squash(x)) ≈ x for a wide range of inputs.
 */
const INVERTIBLE_ACTIVATIONS: {
  name: string;
  inputs: number[];
  tolerance: number;
  /** Compare with the nearest f32 to the input: WASM computes in f32. */
  f32Input?: boolean;
}[] = [
  {
    name: "ArcTan",
    inputs: [-3, -1, -0.5, 0, 0.5, 1, 3],
    tolerance: 1e-6,
  },
  {
    name: "BENT_IDENTITY",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-6,
  },
  {
    name: "COMPLEMENT",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-10,
  },
  {
    name: "ELU",
    inputs: [-2, -0.5, 0.5, 1, 5],
    tolerance: 1e-6,
  },
  {
    name: "Exponential",
    inputs: [-5, -1, 0, 1, 5, 10],
    tolerance: 1e-6,
  },
  {
    name: "HARD_TANH",
    inputs: [-0.9, -0.5, 0, 0.5, 0.9],
    tolerance: 1e-10,
    f32Input: true,
  },
  {
    name: "IDENTITY",
    inputs: [-100, -1, 0, 1, 100],
    tolerance: 1e-10,
  },
  {
    name: "ISRU",
    inputs: [-2, -0.5, 0, 0.5, 2],
    tolerance: 1e-6,
  },
  {
    name: "LeakyReLU",
    inputs: [-5, -1, 0, 0.5, 1, 5],
    tolerance: 1e-6,
  },
  {
    name: "LOGISTIC",
    // 5 is covered by its own f32-quantised test below.
    inputs: [-5, -1, 0, 1],
    tolerance: 1e-6,
  },
  {
    name: "LogSigmoid",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-5,
  },
  {
    name: "Mish",
    inputs: [-2, -0.5, 0, 0.5, 2],
    tolerance: 1e-5,
  },
  {
    name: "ReLU",
    inputs: [0.1, 1, 5, 10],
    tolerance: 1e-10,
    f32Input: true,
  },
  {
    name: "ReLU6",
    inputs: [0.5, 1, 3, 5.5],
    tolerance: 1e-10,
  },
  {
    name: "SELU",
    inputs: [-2, -0.5, 0.5, 1, 5],
    tolerance: 1e-5,
  },
  {
    name: "Softplus",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-5,
  },
  {
    name: "SOFTSIGN",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-5,
  },
  {
    name: "StdInverse",
    inputs: [-5, -1, 0, 1, 5],
    tolerance: 1e-5,
  },
  {
    name: "Swish",
    inputs: [-2, -0.5, 0.5, 1, 3],
    tolerance: 1e-5,
  },
  {
    name: "TANH",
    inputs: [-3, -1, -0.5, 0, 0.5, 1, 3],
    tolerance: 1e-5,
  },
  {
    name: "BIPOLAR_SIGMOID",
    inputs: [-3, -1, 0, 1, 3],
    tolerance: 1e-5,
  },
  {
    name: "GELU",
    inputs: [-1, -0.5, 0, 0.5, 1, 3],
    tolerance: 1e-4,
  },
];

for (const { name, inputs, tolerance, f32Input } of INVERTIBLE_ACTIVATIONS) {
  Deno.test(`${name}: squash/unSquash roundtrip`, () => {
    for (const x of inputs) {
      const squashed = squash(name, x);
      const roundTripped = unSquash(name, squashed, x);
      assertAlmostEquals(
        roundTripped,
        f32Input ? Math.fround(x) : x,
        tolerance,
        `${name}: unSquash(squash(${x})) = ${roundTripped}, expected ≈ ${x}`,
      );
    }
  });
}

Deno.test("LOGISTIC: roundtrip of 5 recovers the logit of the f32 activation", () => {
  // squash(5) = 0.9933071... is stored as an f32, and near 1 one f32 ulp
  // (6e-8) moves the logit by 9e-6, so the roundtrip cannot return exactly 5.
  // It must return the logit of that f32 value, derived here in f64.
  const x = 5;
  const activation = Math.fround(1 / (1 + Math.exp(-x)));
  const expected = Math.log(activation / (1 - activation));
  const roundTripped = unSquash("LOGISTIC", squash("LOGISTIC", x), x);
  assertAlmostEquals(roundTripped, expected, 1e-6);
  assertAlmostEquals(roundTripped, x, 1e-5);
});

// --- Periodic functions: SINE and Cosine ---
// These have many-to-one mappings, so roundtrip uses hint

Deno.test("SINE: squash/unSquash roundtrip with hint", () => {
  const name = "SINE";
  const inputs = [-3, -1, 0, 0.5, 1, 2];
  for (const x of inputs) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-6,
      `SINE: unSquash(squash(${x}), ${x}) = ${roundTripped}, expected ≈ ${x}`,
    );
  }
});

Deno.test("Cosine: squash/unSquash roundtrip with hint", () => {
  const name = "Cosine";
  const inputs = [-2, -1, 0, 0.5, 1, 2];
  for (const x of inputs) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-6,
      `Cosine: unSquash(squash(${x}), ${x}) = ${roundTripped}, expected ≈ ${x}`,
    );
  }
});

Deno.test("TAN: squash/unSquash roundtrip within period", () => {
  const name = "TAN";
  // TAN is periodic; test within (-π/2, π/2)
  const inputs = [-1, -0.5, 0, 0.5, 1];
  for (const x of inputs) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-5,
      `TAN: unSquash(squash(${x}), ${x}) = ${roundTripped}, expected ≈ ${x}`,
    );
  }
});

// --- Sign-ambiguous functions ---

Deno.test("ABSOLUTE: roundtrip preserves magnitude with hint", () => {
  const name = "ABSOLUTE";
  // Positive inputs round-trip exactly
  for (const x of [0, 1, 5]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(roundTripped, x, 1e-10);
  }

  // Negative inputs: unSquash with hint preserves sign
  for (const x of [-1, -5]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(roundTripped, x, 1e-10);
  }
});

Deno.test("GAUSSIAN: roundtrip for positive inputs with hint", () => {
  const name = "GAUSSIAN";
  for (const x of [0.5, 1, 2]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-4,
      `GAUSSIAN: unSquash(squash(${x})) ≈ ${x}`,
    );
  }
});

Deno.test("SQUARE: roundtrip for positive inputs", () => {
  const name = "SQUARE";
  for (const x of [0, 1, 3, 5]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-6,
      `SQUARE: unSquash(squash(${x})) ≈ ${x}`,
    );
  }

  // Negative inputs need hint to preserve sign
  for (const x of [-1, -3]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-6,
      `SQUARE: unSquash(squash(${x}), hint=${x}) ≈ ${x}`,
    );
  }
});

Deno.test("SQRT: roundtrip for non-negative inputs", () => {
  const name = "SQRT";
  for (const x of [0, 0.25, 1, 4, 9]) {
    const squashed = squash(name, x);
    const roundTripped = unSquash(name, squashed, x);
    assertAlmostEquals(
      roundTripped,
      x,
      1e-6,
      `SQRT: unSquash(squash(${x})) ≈ ${x}`,
    );
  }
});

// --- Step functions: not truly invertible ---

Deno.test("BIPOLAR: unSquash returns hint when sign matches", () => {
  const name = "BIPOLAR";
  assertEquals(unSquash(name, 1, 3), 3);
  assertEquals(unSquash(name, -1, -3), -3);
});
