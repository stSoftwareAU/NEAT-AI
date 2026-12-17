/**
 * WASM UnSquash Unit Tests
 *
 * Issue #1139 - WASM Migration Phase 7: Implement unSquash() in Rust/WASM
 *
 * These tests verify that the WASM unsquash() inverts the WASM squash() for the
 * standard activation functions and honours hints (the TypeScript maths was
 * removed in Issue #4295).
 */

import { assert, assertAlmostEquals } from "@std/assert";
import {
  initWasmActivation,
  isWasmActivationAvailable,
  SquashType,
  wasmSquash,
  wasmUnSquash,
} from "@wasm/mod.ts";

// Activation classes supply the (retained) output range
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { ReLU } from "@methods/activations/types/ReLU.ts";
import { ReLU6 } from "@methods/activations/types/ReLU6.ts";
import { LeakyReLU } from "@methods/activations/types/LeakyReLU.ts";
import { SELU } from "@methods/activations/types/SELU.ts";
import { ELU } from "@methods/activations/types/ELU.ts";
import { LOGISTIC } from "@methods/activations/types/LOGISTIC.ts";
import { TANH } from "@methods/activations/types/TANH.ts";
import { HARD_TANH } from "@methods/activations/types/HARD_TANH.ts";
import { SOFTSIGN } from "@methods/activations/types/SOFTSIGN.ts";
import { Softplus } from "@methods/activations/types/Softplus.ts";
import { Swish } from "@methods/activations/types/Swish.ts";
import { Mish } from "@methods/activations/types/Mish.ts";
import { GELU } from "@methods/activations/types/GELU.ts";
import { SINE } from "@methods/activations/types/SINE.ts";
import { Cosine } from "@methods/activations/types/Cosine.ts";
import { TAN } from "@methods/activations/types/TAN.ts";
import { ArcTan } from "@methods/activations/types/ArcTan.ts";
import { GAUSSIAN } from "@methods/activations/types/GAUSSIAN.ts";
import { BENT_IDENTITY } from "@methods/activations/types/BENT_IDENTITY.ts";
import { BIPOLAR_SIGMOID } from "@methods/activations/types/BIPOLAR_SIGMOID.ts";
import { COMPLEMENT } from "@methods/activations/types/COMPLEMENT.ts";
import { Cube } from "@methods/activations/types/Cube.ts";
import { SQRT } from "@methods/activations/types/SQRT.ts";
import { StdInverse } from "@methods/activations/types/StdInverse.ts";
import { Exponential } from "@methods/activations/types/Exponential.ts";
import { LogSigmoid } from "@methods/activations/types/LogSigmoid.ts";
import { ISRU } from "@methods/activations/types/ISRU.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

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
  name: "WASM UnSquash: Module initialisation",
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

/**
 * Test roundtrip: squash(x) -> unsquash(activation) should give back x
 * for invertible functions
 */
function testRoundtrip(
  name: string,
  squashType: SquashType,
  jsImpl: ActivationInterface,
  values: number[],
  tolerancePercent: number = 1.0,
) {
  for (const x of values) {
    // Squash the value
    const activation = wasmSquash(squashType, x);
    if (!Number.isFinite(activation)) continue;

    // Check that activation is in range for the JS implementation
    const range = jsImpl.range;
    if (activation < range.low || activation > range.high) continue;

    // UnSquash using WASM with x as hint
    const recovered = wasmUnSquash(squashType, activation, x);

    // Calculate percentage error
    const expected = x;
    const percentage = Math.abs(expected) > 1e-10
      ? Math.abs((recovered - expected) / expected) * 100
      : Math.abs(recovered - expected) * 100;

    assert(
      percentage <= tolerancePercent + 1e-7,
      `${name} roundtrip failed: x=${x}, activation=${activation}, recovered=${recovered}, error=${
        percentage.toFixed(2)
      }%`,
    );
  }
}

Deno.test({
  name: "WASM UnSquash: Identity",
  fn() {
    const jsImpl = new IDENTITY();
    testRoundtrip("Identity", SquashType.Identity, jsImpl, testValues);
  },
});

Deno.test({
  name: "WASM UnSquash: ReLU",
  fn() {
    const jsImpl = new ReLU();
    // ReLU is not invertible for x <= 0, use hint for those cases
    const positiveValues = [0.1, 0.5, 1.0, 2.0, 5.0, 10.0];
    testRoundtrip("ReLU", SquashType.Relu, jsImpl, positiveValues);

    // Test with hints for zero activation
    const zeroActivation = 0;
    const hint = -5;
    const wasmResult = wasmUnSquash(SquashType.Relu, zeroActivation, hint);
    assertClose(wasmResult, hint, "ReLU unSquash(0, -5)");
  },
});

Deno.test({
  name: "WASM UnSquash: ReLU6",
  fn() {
    const jsImpl = new ReLU6();
    // ReLU6 is invertible for 0 < x < 6
    const values = [0.1, 0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 5.9];
    testRoundtrip("ReLU6", SquashType.Relu6, jsImpl, values);

    // Test boundary cases with hints
  },
});

Deno.test({
  name: "WASM UnSquash: LeakyReLU",
  fn() {
    const jsImpl = new LeakyReLU();
    testRoundtrip("LeakyReLU", SquashType.LeakyRelu, jsImpl, testValues);
  },
});

Deno.test({
  name: "WASM UnSquash: SELU",
  fn() {
    const jsImpl = new SELU();
    // SELU is complex, test roundtrip with tolerance
    const values = [-2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0];
    testRoundtrip("SELU", SquashType.Selu, jsImpl, values, 5.0);
  },
});

Deno.test({
  name: "WASM UnSquash: ELU",
  fn() {
    const jsImpl = new ELU();
    const values = [-2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0];
    testRoundtrip("ELU", SquashType.Elu, jsImpl, values, 5.0);
  },
});

Deno.test({
  name: "WASM UnSquash: LOGISTIC",
  fn() {
    const jsImpl = new LOGISTIC();
    // Logistic output is in (0, 1), so test with inputs that stay in range
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("LOGISTIC", SquashType.Logistic, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: TANH",
  fn() {
    const jsImpl = new TANH();
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("TANH", SquashType.Tanh, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: HardTanh",
  fn() {
    const jsImpl = new HARD_TANH();
    // HardTanh is not fully invertible at saturation
    const values = [-0.9, -0.5, 0.0, 0.5, 0.9];
    testRoundtrip("HardTanh", SquashType.HardTanh, jsImpl, values);

    // Test saturation with hints
  },
});

Deno.test({
  name: "WASM UnSquash: Softsign",
  fn() {
    const jsImpl = new SOFTSIGN();
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("Softsign", SquashType.Softsign, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: Softplus",
  fn() {
    const jsImpl = new Softplus();
    const values = [-2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("Softplus", SquashType.Softplus, jsImpl, values, 2.0);
  },
});

Deno.test({
  name: "WASM UnSquash: Swish",
  fn() {
    const jsImpl = new Swish();
    // Swish uses Newton-Raphson, needs higher tolerance
    const values = [-2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("Swish", SquashType.Swish, jsImpl, values, 5.0);
  },
});

Deno.test({
  name: "WASM UnSquash: Mish",
  fn() {
    const jsImpl = new Mish();
    // Mish uses Newton-Raphson, needs higher tolerance
    const values = [-2.0, -1.0, 0.0, 1.0, 2.0];
    testRoundtrip("Mish", SquashType.Mish, jsImpl, values, 10.0);

    // Test that results are finite
    for (const x of [-5, 0, 5]) {
      const activation = wasmSquash(SquashType.Mish, x);
      const recovered = wasmUnSquash(SquashType.Mish, activation, x);
      assert(
        Number.isFinite(recovered),
        `Mish unSquash should be finite for x=${x}`,
      );
    }
  },
});

Deno.test({
  name: "WASM UnSquash: GELU",
  fn() {
    const jsImpl = new GELU();
    // GELU uses Newton-Raphson, needs higher tolerance
    const values = [-1.0, 0.0, 1.0, 2.0];
    testRoundtrip("GELU", SquashType.Gelu, jsImpl, values, 50.0);

    // Test that results are finite
    for (const x of [-2, 0, 2]) {
      const activation = wasmSquash(SquashType.Gelu, x);
      const recovered = wasmUnSquash(SquashType.Gelu, activation, x);
      assert(
        Number.isFinite(recovered),
        `GELU unSquash should be finite for x=${x}`,
      );
    }
  },
});

Deno.test({
  name: "WASM UnSquash: Sine",
  fn() {
    const jsImpl = new SINE();
    // Sine is periodic, test within one period with hints
    const values = [-1.0, -0.5, 0.0, 0.5, 1.0];
    testRoundtrip("Sine", SquashType.Sine, jsImpl, values, 5.0);

    // Test that result gives correct sine value
    for (const activation of [-0.5, 0, 0.5]) {
      const hint = 0;
      const result = wasmUnSquash(SquashType.Sine, activation, hint);
      const roundtrip = wasmSquash(SquashType.Sine, result);
      assertAlmostEquals(
        roundtrip,
        activation,
        0.01,
        `Sine unSquash(${activation})`,
      );
    }
  },
});

Deno.test({
  name: "WASM UnSquash: Cosine",
  fn() {
    const jsImpl = new Cosine();
    // Cosine is periodic, test with hints
    const values = [-1.0, 0.0, 1.0];
    testRoundtrip("Cosine", SquashType.Cosine, jsImpl, values, 5.0);

    // Test that result gives correct cosine value
    for (const activation of [-0.5, 0, 0.5, 1]) {
      const hint = 0;
      const result = wasmUnSquash(SquashType.Cosine, activation, hint);
      const roundtrip = wasmSquash(SquashType.Cosine, result);
      assertAlmostEquals(
        roundtrip,
        activation,
        0.01,
        `Cosine unSquash(${activation})`,
      );
    }
  },
});

Deno.test({
  name: "WASM UnSquash: Tan",
  fn() {
    const jsImpl = new TAN();
    // Tan is periodic with period pi
    const values = [-1.0, -0.5, 0.0, 0.5, 1.0];
    testRoundtrip("Tan", SquashType.Tan, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: ArcTan",
  fn() {
    const jsImpl = new ArcTan();
    const values = [-5.0, -1.0, 0.0, 1.0, 5.0];
    testRoundtrip("ArcTan", SquashType.ArcTan, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: Gaussian",
  fn() {
    const jsImpl = new GAUSSIAN();
    // Gaussian: sign ambiguity, use hints
    const values = [-2.0, -1.0, 0.0, 1.0, 2.0];
    testRoundtrip("Gaussian", SquashType.Gaussian, jsImpl, values, 5.0);

    // Test with positive and negative hints
    const activation = wasmSquash(SquashType.Gaussian, 1);
    const positiveResult = wasmUnSquash(SquashType.Gaussian, activation, 1);
    const negativeResult = wasmUnSquash(SquashType.Gaussian, activation, -1);
    assert(positiveResult >= 0, "Positive hint should give positive result");
    assert(negativeResult <= 0, "Negative hint should give negative result");
  },
});

Deno.test({
  name: "WASM UnSquash: BentIdentity",
  fn() {
    const jsImpl = new BENT_IDENTITY();
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("BentIdentity", SquashType.BentIdentity, jsImpl, values, 5.0);
  },
});

Deno.test({
  name: "WASM UnSquash: BipolarSigmoid",
  fn() {
    const jsImpl = new BIPOLAR_SIGMOID();
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("BipolarSigmoid", SquashType.BipolarSigmoid, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: Bipolar",
  fn() {
    // Bipolar is not invertible, uses hints

    // Test hint preservation when signs match
    const result = wasmUnSquash(SquashType.Bipolar, 1, 0.5);
    assertClose(result, 0.5, "Bipolar with positive hint");
  },
});

Deno.test({
  name: "WASM UnSquash: Complement",
  fn() {
    const jsImpl = new COMPLEMENT();
    testRoundtrip("Complement", SquashType.Complement, jsImpl, testValues);
  },
});

Deno.test({
  name: "WASM UnSquash: Absolute",
  fn() {
    // Absolute has sign ambiguity, use hints

    // Test that hint determines sign
    const positiveResult = wasmUnSquash(SquashType.Absolute, 2, 1);
    const negativeResult = wasmUnSquash(SquashType.Absolute, 2, -1);
    assertClose(positiveResult, 2, "Positive hint");
    assertClose(negativeResult, -2, "Negative hint");
  },
});

Deno.test({
  name: "WASM UnSquash: Square",
  fn() {
    // Square has sign ambiguity, use hints

    // Test that hint determines sign
    const positiveResult = wasmUnSquash(SquashType.Square, 4, 2);
    const negativeResult = wasmUnSquash(SquashType.Square, 4, -2);
    assertClose(positiveResult, 2, "Square positive hint");
    assertClose(negativeResult, -2, "Square negative hint");
  },
});

Deno.test({
  name: "WASM UnSquash: Cube",
  fn() {
    const jsImpl = new Cube();
    testRoundtrip("Cube", SquashType.Cube, jsImpl, testValues);
  },
});

Deno.test({
  name: "WASM UnSquash: Sqrt",
  fn() {
    const jsImpl = new SQRT();
    // Sqrt: unSquash squares the value

    // Test with positive input
    const positiveValues = [0.1, 0.5, 1.0, 2.0, 5.0];
    testRoundtrip("Sqrt", SquashType.Sqrt, jsImpl, positiveValues, 1.0);
  },
});

Deno.test({
  name: "WASM UnSquash: StdInverse",
  fn() {
    const jsImpl = new StdInverse();
    // StdInverse: unSquash is 1/x
    const values = [-5.0, -2.0, -1.0, -0.5, 0.5, 1.0, 2.0, 5.0];
    testRoundtrip("StdInverse", SquashType.StdInverse, jsImpl, values, 1.0);
  },
});

Deno.test({
  name: "WASM UnSquash: Exponential",
  fn() {
    const jsImpl = new Exponential();
    // Exponential: unSquash is log
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0];
    testRoundtrip("Exponential", SquashType.Exponential, jsImpl, values);
  },
});

Deno.test({
  name: "WASM UnSquash: LogSigmoid",
  fn() {
    const jsImpl = new LogSigmoid();
    const values = [-5.0, -2.0, -1.0, 0.0, 1.0, 2.0, 5.0];
    testRoundtrip("LogSigmoid", SquashType.LogSigmoid, jsImpl, values, 5.0);
  },
});

Deno.test({
  name: "WASM UnSquash: ISRU",
  fn() {
    const jsImpl = new ISRU();
    const values = [-2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0];
    testRoundtrip("ISRU", SquashType.Isru, jsImpl, values, 5.0);
  },
});

// Test aggregate functions return hint or activation (since they're not invertible)
Deno.test({
  name: "WASM UnSquash: Aggregate functions use hint",
  fn() {
    const testActivations = [0, 1, -1, 5];
    const hint = 42;

    for (const activation of testActivations) {
      // Aggregate functions should return hint when provided
      const minResult = wasmUnSquash(SquashType.Minimum, activation, hint);
      assert(
        minResult === hint || minResult === activation,
        `Minimum should return hint or activation`,
      );

      const maxResult = wasmUnSquash(SquashType.Maximum, activation, hint);
      assert(
        maxResult === hint || maxResult === activation,
        `Maximum should return hint or activation`,
      );

      const ifResult = wasmUnSquash(SquashType.If, activation, hint);
      assert(
        ifResult === hint || ifResult === activation,
        `If should return hint or activation`,
      );
    }
  },
});

// NOTE (Issue #3172): the former "Comprehensive roundtrip test" was removed as
// redundant. Every squash type it exercised (Identity, LeakyReLU, LOGISTIC,
// TANH, Softsign, Complement, Cube, BipolarSigmoid) already has a dedicated
// per-function test above that calls `testRoundtrip` over an equal-or-wider set
// of values with an equal-or-tighter tolerance, so the aggregate test covered no
// additional squash/unSquash code path.

// Test edge cases for numerical stability
Deno.test({
  name: "WASM UnSquash: Edge cases and numerical stability",
  fn() {
    // Test that results are always finite for valid inputs
    const squashTypes = [
      SquashType.Identity,
      SquashType.Relu,
      SquashType.LeakyRelu,
      SquashType.Logistic,
      SquashType.Tanh,
      SquashType.Softsign,
      SquashType.Complement,
    ];

    const edgeActivations = [0, Number.EPSILON, -Number.EPSILON];

    for (const squashType of squashTypes) {
      for (const activation of edgeActivations) {
        const result = wasmUnSquash(squashType, activation);
        assert(
          Number.isFinite(result),
          `UnSquash(${squashType}, ${activation}) should be finite, got ${result}`,
        );
      }
    }
  },
});
