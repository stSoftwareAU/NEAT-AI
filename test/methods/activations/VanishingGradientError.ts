/**
 * Tests for stable error calculation in activations with vanishing gradients.
 *
 * Deep in the negative tail the derivative of Mish, Swish and GELU is tiny,
 * zero or of the wrong sign, so dividing the raw error by the slope used to
 * give 0 or the ±100 clamp (Issue #4296). NEAT-AI-core now returns, past each
 * activation's global minimum, the exact pre-activation step to the target
 * (stSoftwareAU/NEAT-AI-core#1057). The Mish/Swish/GELU cases below restore
 * the ones removed with the TypeScript calculateError in Issue #4295, and pin
 * the values against an independent high-precision (mpmath) reference.
 *
 * Fixes #1588, #4296
 *
 * @module
 */

import { assert, assertAlmostEquals } from "@std/assert";
import { calculateError, squash } from "@wasm/ActivationMethods.ts";

/**
 * Helper: asserts error is finite, non-zero, and not at the clamp limit.
 */
function assertReasonableError(error: number, label: string) {
  assert(
    Number.isFinite(error),
    `${label}: error should be finite, got ${error}`,
  );
  assert(error !== 0, `${label}: error should be non-zero`);
  assert(
    Math.abs(error) < 90,
    `${label}: error should not be clamped to extreme, got ${error}`,
  );
}

// --- Mish, Swish and GELU vanishing gradient tests ---

/**
 * Deep-negative tail cases removed in Issue #4295, restored for Issue #4296.
 * `expected` is x* − x, where x* is the pre-activation whose squash is the
 * target, computed with mpmath at 50 digits.
 */
const TAIL_CASES = [
  { name: "Mish", x: -10, target: 0.5, expected: 10.6361099 },
  { name: "Mish", x: -20, target: 1.0, expected: 21.1273324 },
  { name: "Swish", x: -10, target: 0.5, expected: 10.738835 },
  { name: "Swish", x: -20, target: 1.0, expected: 21.2784645 },
  { name: "GELU", x: -5, target: 0.5, expected: 5.6684454 },
  { name: "GELU", x: -10, target: 1.0, expected: 11.1446303 },
] as const;

for (const { name, x, target, expected } of TAIL_CASES) {
  Deno.test(`${name}: calculateError is moderate and positive at x = ${x} (Issue #4296)`, () => {
    const currentActivation = squash(name, x);

    const error = calculateError(name, currentActivation, target, x);

    const label = `${name} x=${x}`;
    assertReasonableError(error, label);
    assert(error > 0, `${label}: error should be positive, got ${error}`);
    assertAlmostEquals(error, expected, 1e-4, `${label}: error vs mpmath`);
  });
}

// --- ELU vanishing gradient tests ---

Deno.test("ELU: calculateError uses fallback at x = -50 (zero derivative)", () => {
  const currentValue = -50;
  const currentActivation = squash("ELU", currentValue);
  const targetActivation = 0.5;

  const error = calculateError(
    "ELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "ELU x=-50");
  assert(error > 0, `ELU x=-50: error should be positive, got ${error}`);
});

// --- SELU vanishing gradient tests ---

Deno.test("SELU: calculateError uses fallback at x = -50 (near-zero derivative)", () => {
  const currentValue = -50;
  const currentActivation = squash("SELU", currentValue);
  const targetActivation = 0.5;

  const error = calculateError(
    "SELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "SELU x=-50");
  assert(error > 0, `SELU x=-50: error should be positive, got ${error}`);
});

// --- Normal-region regression tests ---

Deno.test("Mish: calculateError still works in normal region", () => {
  const currentValue = 1;
  const currentActivation = squash("Mish", currentValue);
  const targetActivation = squash("Mish", 2);

  const error = calculateError(
    "Mish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assert(Number.isFinite(error), `Error should be finite, got ${error}`);
  assert(
    error > 0,
    `Error should be positive (pushing value up), got ${error}`,
  );
});

Deno.test("Swish: calculateError still works in normal region", () => {
  const currentValue = 1;
  const currentActivation = squash("Swish", currentValue);
  const targetActivation = squash("Swish", 2);

  const error = calculateError(
    "Swish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assert(Number.isFinite(error), `Error should be finite, got ${error}`);
  assert(error > 0, `Error should be positive, got ${error}`);
});

Deno.test("GELU: calculateError still works in normal region", () => {
  const currentValue = 1;
  const currentActivation = squash("GELU", currentValue);
  const targetActivation = squash("GELU", 2);

  const error = calculateError(
    "GELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assert(Number.isFinite(error), `Error should be finite, got ${error}`);
  assert(error > 0, `Error should be positive, got ${error}`);
});

Deno.test("ELU: calculateError still works in normal region", () => {
  const currentValue = 1;
  const currentActivation = squash("ELU", currentValue);
  const targetActivation = squash("ELU", 2);

  const error = calculateError(
    "ELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assert(Number.isFinite(error), `Error should be finite, got ${error}`);
  assert(error > 0, `Error should be positive, got ${error}`);
});

Deno.test("SELU: calculateError still works in normal region", () => {
  const currentValue = 1;
  const currentActivation = squash("SELU", currentValue);
  const targetActivation = squash("SELU", 2);

  const error = calculateError(
    "SELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assert(Number.isFinite(error), `Error should be finite, got ${error}`);
  assert(error > 0, `Error should be positive, got ${error}`);
});
