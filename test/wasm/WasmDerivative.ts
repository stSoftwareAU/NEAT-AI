/**
 * WASM Derivative Unit Tests
 *
 * Issue #1138 - WASM Migration Phase 6: Implement derivative() in Rust/WASM
 *
 * These tests verify that the WASM derivative() matches analytic values and is
 * finite for the standard activation functions (the TypeScript maths was
 * removed in Issue #4295).
 *
 * The per-activation checks are table-driven (Issue #3677).
 */

import { assert } from "@std/assert";
import {
  initWasmActivation,
  isWasmActivationAvailable,
  SquashType,
  wasmDerivative,
} from "@wasm/mod.ts";

// Tolerance for floating point comparisons
// WASM uses f32, JS uses f64, so we need some tolerance
const TOLERANCE = 1e-4;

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
  name: "WASM Derivative: Module initialisation",
  async fn() {
    const result = await initWasmActivation();
    assert(result, "WASM module should initialise successfully");
    assert(isWasmActivationAvailable(), "WASM should be available after init");
  },
});

// Test values covering different regions
const testValues = [
  -10.0,
  -5.0,
  -2.0,
  -1.0,
  -0.5,
  -0.1,
  0.0,
  0.1,
  0.5,
  1.0,
  2.0,
  5.0,
  10.0,
];

/** Analytic derivative values: [x, expected]. */
type DerivativeCase = {
  readonly name: string;
  readonly type: SquashType;
  readonly points: readonly (readonly [number, number])[];
};

const DERIVATIVE_CASES: readonly DerivativeCase[] = [
  {
    name: "Identity",
    type: SquashType.Identity,
    points: [[-5, 1], [0, 1], [3, 1]],
  },
  { name: "ReLU", type: SquashType.Relu, points: [[-2, 0], [2, 1]] },
  { name: "LOGISTIC", type: SquashType.Logistic, points: [[0, 0.25]] },
  { name: "TANH", type: SquashType.Tanh, points: [[0, 1]] },
  { name: "Square", type: SquashType.Square, points: [[-2, -4], [3, 6]] },
  { name: "Cube", type: SquashType.Cube, points: [[-2, 12], [1, 3]] },
  { name: "SINE", type: SquashType.Sine, points: [[0, 1]] },
  { name: "Cosine", type: SquashType.Cosine, points: [[0, 0]] },
  { name: "ArcTan", type: SquashType.ArcTan, points: [[0, 1], [1, 0.5]] },
  { name: "Sqrt", type: SquashType.Sqrt, points: [[1, 0.5], [4, 0.25]] },
  {
    name: "Exponential",
    type: SquashType.Exponential,
    points: [[0, 1], [1, Math.E]],
  },
  { name: "GAUSSIAN", type: SquashType.Gaussian, points: [[0, 0]] },
];

for (const derivativeCase of DERIVATIVE_CASES) {
  Deno.test({
    name: `WASM Derivative: ${derivativeCase.name}`,
    fn() {
      for (const [x, expected] of derivativeCase.points) {
        assertClose(
          wasmDerivative(derivativeCase.type, x),
          expected,
          `${derivativeCase.name} derivative at x=${x}`,
        );
      }
    },
  });
}

Deno.test({
  name: "WASM Derivative: finite for every standard squash over test values",
  fn() {
    const types = [
      SquashType.Identity,
      SquashType.Relu,
      SquashType.LeakyRelu,
      SquashType.Selu,
      SquashType.Elu,
      SquashType.Logistic,
      SquashType.Tanh,
      SquashType.HardTanh,
      SquashType.Softsign,
      SquashType.Softplus,
      SquashType.Swish,
      SquashType.Mish,
      SquashType.Gelu,
      SquashType.Sine,
      SquashType.Cosine,
      SquashType.ArcTan,
      SquashType.Gaussian,
      SquashType.BentIdentity,
      SquashType.BipolarSigmoid,
      SquashType.Complement,
      SquashType.Absolute,
      SquashType.Square,
      SquashType.LogSigmoid,
      SquashType.Isru,
    ];
    for (const type of types) {
      for (const x of testValues) {
        const d = wasmDerivative(type, x);
        assert(Number.isFinite(d), `${SquashType[type]} derivative at x=${x}`);
      }
    }
  },
});

Deno.test({
  name: "WASM Derivative: Sqrt returns 0 for x <= 0",
  fn() {
    const zeroResult = wasmDerivative(SquashType.Sqrt, 0.0);
    assertClose(zeroResult, 0.0, "Sqrt derivative at x=0");
    const negResult = wasmDerivative(SquashType.Sqrt, -1.0);
    assertClose(negResult, 0.0, "Sqrt derivative at x=-1");
  },
});

// Test aggregate functions return 0 (they don't have traditional derivatives)
Deno.test({
  name: "WASM Derivative: Aggregate functions return 0",
  fn() {
    for (const x of testValues) {
      const minResult = wasmDerivative(SquashType.Minimum, x);
      assertClose(minResult, 0.0, `Minimum derivative at x=${x}`);

      const maxResult = wasmDerivative(SquashType.Maximum, x);
      assertClose(maxResult, 0.0, `Maximum derivative at x=${x}`);

      const ifResult = wasmDerivative(SquashType.If, x);
      assertClose(ifResult, 0.0, `If derivative at x=${x}`);
    }
  },
});
