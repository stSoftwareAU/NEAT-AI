/**
 * WASM CalculateError Unit Tests
 *
 * Issue #1141 - WASM Migration Phase 9: Implement calculateError() in Rust/WASM
 *
 * These tests verify WASM calculateError() against analytic values and
 * properties (the TypeScript maths was removed in Issue #4295).
 */

import { assert } from "@std/assert";
import {
  initWasmActivation,
  isWasmActivationAvailable,
  SquashType,
  wasmCalculateError,
  wasmSquash,
} from "@wasm/mod.ts";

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

// Initialise WASM before tests
Deno.test({
  name: "WASM CalculateError: Module initialisation",
  async fn() {
    const result = await initWasmActivation();
    assert(result, "WASM module should initialise successfully");
    assert(isWasmActivationAvailable(), "WASM should be available after init");
  },
});

Deno.test({
  name: "WASM CalculateError: Identity is target minus activation",
  fn() {
    assertClose(
      wasmCalculateError(SquashType.Identity, 2, 3, 2),
      1,
      "Identity error",
    );
    assertClose(
      wasmCalculateError(SquashType.Identity, 2, -1, 2),
      -3,
      "Identity error",
    );
  },
});

Deno.test({
  name:
    "WASM CalculateError: ReLU on the active side is target minus activation",
  fn() {
    assertClose(wasmCalculateError(SquashType.Relu, 2, 3, 2), 1, "ReLU error");
  },
});

Deno.test({
  name: "WASM CalculateError: LOGISTIC literal",
  fn() {
    // act = 0.5, derivative = 0.25, so (0.6 - 0.5) / 0.25 = 0.4
    assertClose(
      wasmCalculateError(SquashType.Logistic, 0.5, 0.6, 0),
      0.4,
      "LOGISTIC error",
    );
  },
});

// Monotonically increasing squashes: error is zero at the target and takes the
// sign of (target - activation).
const increasingTypes: Array<[string, SquashType, number[]]> = [
  ["Identity", SquashType.Identity, [-5, -1, 0, 1, 5]],
  ["LeakyReLU", SquashType.LeakyRelu, [-5, -1, 0, 1, 5]],
  ["LOGISTIC", SquashType.Logistic, [-2, -1, 0, 1, 2]],
  ["TANH", SquashType.Tanh, [-1, -0.5, 0, 0.5, 1]],
  ["Softsign", SquashType.Softsign, [-2, -1, 0, 1, 2]],
  ["BentIdentity", SquashType.BentIdentity, [-2, -1, 0, 1, 2]],
  ["BipolarSigmoid", SquashType.BipolarSigmoid, [-2, -1, 0, 1, 2]],
  ["ArcTan", SquashType.ArcTan, [-2, -1, 0, 1, 2]],
];

for (const [name, type, currentValues] of increasingTypes) {
  Deno.test({
    name: `WASM CalculateError: ${name} zero at target and sign follows target`,
    fn() {
      for (const x of currentValues) {
        const activation = wasmSquash(type, x);
        assertClose(
          wasmCalculateError(type, activation, activation, x),
          0,
          `${name} error at target, x=${x}`,
        );
        const up = wasmCalculateError(type, activation, activation + 0.01, x);
        const down = wasmCalculateError(type, activation, activation - 0.01, x);
        assert(
          up > 0,
          `${name} error should be positive when target above, x=${x}`,
        );
        assert(
          down < 0,
          `${name} error should be negative when target below, x=${x}`,
        );
      }
    },
  });
}
