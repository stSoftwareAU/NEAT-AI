/**
 * Tests for stable error calculation in activations with vanishing gradients.
 *
 * When the derivative is near zero (e.g., large negative inputs for Mish/Swish),
 * dividing rawError by a tiny slope produces extreme or zero results:
 * - slope ≈ 0 but non-zero → rawError/slope → clamped to ±100
 * - slope = 0 exactly → rawError/0 → Infinity → ErrorHelper returns 0
 *
 * The fix is to fall back to unSquash when the slope is too small, producing
 * a moderate, directionally correct error signal.
 *
 * Fixes #1588
 *
 * @module
 */

import { assert } from "@std/assert";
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

// --- Mish vanishing gradient tests ---

Deno.test("Mish: calculateError uses fallback at x = -10 (zero derivative)", () => {
  const currentValue = -10;
  const currentActivation = squash("Mish", currentValue);
  // Use a target that's substantially different from the near-zero activation
  const targetActivation = 0.5;

  const error = calculateError(
    "Mish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "Mish x=-10");
  assert(error > 0, `Mish x=-10: error should be positive, got ${error}`);
});

Deno.test("Mish: calculateError uses fallback at x = -20 (zero derivative)", () => {
  const currentValue = -20;
  const currentActivation = squash("Mish", currentValue);
  const targetActivation = 1.0;

  const error = calculateError(
    "Mish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "Mish x=-20");
  assert(error > 0, `Mish x=-20: error should be positive, got ${error}`);
});

// --- Swish vanishing gradient tests ---

Deno.test("Swish: calculateError uses fallback at x = -10 (vanishing derivative)", () => {
  const currentValue = -10;
  const currentActivation = squash("Swish", currentValue);
  const targetActivation = 0.5;

  const error = calculateError(
    "Swish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "Swish x=-10");
  assert(error > 0, `Swish x=-10: error should be positive, got ${error}`);
});

Deno.test("Swish: calculateError uses fallback at x = -20 (vanishing derivative)", () => {
  const currentValue = -20;
  const currentActivation = squash("Swish", currentValue);
  const targetActivation = 1.0;

  const error = calculateError(
    "Swish",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "Swish x=-20");
  assert(error > 0, `Swish x=-20: error should be positive, got ${error}`);
});

// --- GELU vanishing gradient tests ---

Deno.test("GELU: calculateError uses fallback at x = -5 (vanishing derivative)", () => {
  const currentValue = -5;
  const currentActivation = squash("GELU", currentValue);
  const targetActivation = 0.5;

  const error = calculateError(
    "GELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "GELU x=-5");
  assert(error > 0, `GELU x=-5: error should be positive, got ${error}`);
});

Deno.test("GELU: calculateError uses fallback at x = -10 (zero derivative)", () => {
  const currentValue = -10;
  const currentActivation = squash("GELU", currentValue);
  const targetActivation = 1.0;

  const error = calculateError(
    "GELU",
    currentActivation,
    targetActivation,
    currentValue,
  );

  assertReasonableError(error, "GELU x=-10");
  assert(error > 0, `GELU x=-10: error should be positive, got ${error}`);
});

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
