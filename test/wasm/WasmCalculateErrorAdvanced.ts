/**
 * WASM CalculateError Unit Tests
 *
 * Issue #1141 - WASM Migration Phase 9: Implement calculateError() in Rust/WASM
 *
 * These tests verify that the WASM calculateError() produces the same results
 * as expected for the aggregate, clamping and tiny-error edge cases.
 * The per-function TS-vs-WASM parity tests were removed with the TS calculateError (Issue #4295).
 */

import { assert } from "@std/assert";
import { SquashType, wasmCalculateError } from "@wasm/mod.ts";

// Tolerance for floating point comparisons
// WASM uses f32, JS uses f64, so we need some tolerance
const TOLERANCE = 1e-3;

function assertClose(
  actual: number,
  expected: number,
  message?: string,
  tolerance: number = TOLERANCE,
): void {
  const diff = Math.abs(actual - expected);
  const relDiff = expected !== 0 ? diff / Math.abs(expected) : diff;
  // Use relative tolerance for larger values, absolute for smaller
  const effectiveTolerance = Math.max(
    tolerance,
    Math.abs(expected) * tolerance,
  );
  const msg = message
    ? `${message}: expected ${expected}, got ${actual} (diff: ${diff}, relDiff: ${relDiff})`
    : `Expected ${expected}, got ${actual} (diff: ${diff}, relDiff: ${relDiff})`;
  assert(diff < effectiveTolerance, msg);
}

// Test values covering different regions for currentValue
const currentValues = [-5.0, -2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0, 5.0];

// Test cases: [currentActivation, targetActivation] pairs
const errorTestCases: Array<[number, number]> = [
  [0.0, 0.0], // No error
  [0.5, 0.5], // No error
  [0.0, 0.5], // Positive error
  [0.5, 0.0], // Negative error
  [0.2, 0.8], // Large positive error
  [0.8, 0.2], // Large negative error
  [-0.5, 0.5], // Crossing zero
  [0.1, 0.9], // Near extremes
  [0.9, 0.1], // Near extremes reversed
];

Deno.test({
  name: "WASM CalculateError: Aggregate functions return 0",
  fn() {
    for (const currentValue of currentValues) {
      for (const [currentActivation, targetActivation] of errorTestCases) {
        const minResult = wasmCalculateError(
          SquashType.Minimum,
          currentActivation,
          targetActivation,
          currentValue,
        );
        assertClose(minResult, 0.0, `Minimum calculateError should return 0`);

        const maxResult = wasmCalculateError(
          SquashType.Maximum,
          currentActivation,
          targetActivation,
          currentValue,
        );
        assertClose(maxResult, 0.0, `Maximum calculateError should return 0`);

        const ifResult = wasmCalculateError(
          SquashType.If,
          currentActivation,
          targetActivation,
          currentValue,
        );
        assertClose(ifResult, 0.0, `If calculateError should return 0`);
      }
    }
  },
});

// Test that error clamping works
Deno.test({
  name: "WASM CalculateError: Error clamping",
  fn() {
    // Test with values that would produce very large errors
    const largeErrorResult = wasmCalculateError(
      SquashType.Identity,
      0.0,
      1000.0,
      0.0,
    );
    assert(
      Math.abs(largeErrorResult) <= 100,
      `Error should be clamped to ±100, got ${largeErrorResult}`,
    );

    const negLargeErrorResult = wasmCalculateError(
      SquashType.Identity,
      1000.0,
      0.0,
      1000.0,
    );
    assert(
      Math.abs(negLargeErrorResult) <= 100,
      `Negative error should be clamped to ±100, got ${negLargeErrorResult}`,
    );
  },
});

// Test that tiny errors return 0
Deno.test({
  name: "WASM CalculateError: Tiny errors return 0",
  fn() {
    // Test with values that produce very small errors (< ERROR_EPSILON = 1e-6)
    const tinyErrorResult = wasmCalculateError(
      SquashType.Identity,
      0.5,
      0.5 + 1e-8,
      0.5,
    );
    assertClose(
      tinyErrorResult,
      0.0,
      "Tiny error should return 0",
    );
  },
});
