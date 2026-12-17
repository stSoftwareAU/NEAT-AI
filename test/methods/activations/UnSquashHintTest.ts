import { assertAlmostEquals } from "@std/assert";
import { squash, unSquash } from "@wasm/ActivationMethods.ts";

// Test helper function
function testUnSquashWithHint(
  activation: string,
  testCases: Array<{
    activation: number;
    hint: number;
    expected: number;
    tolerance?: number;
  }>,
) {
  testCases.forEach((testCase) => {
    const { activation: act, hint, expected, tolerance = 0.01 } = testCase;

    // First verify that the expected value produces the given activation
    const expectedActivation = squash(activation, expected);
    assertAlmostEquals(
      expectedActivation,
      act,
      tolerance,
      `${activation} squash(${expected}) should produce ${act}, got ${expectedActivation}`,
    );

    // Then verify that unSquash with the hint produces a value that:
    // 1. Produces the same activation when squashed
    // 2. Is as close as possible to the hint while satisfying condition 1
    const result = unSquash(activation, act, hint);
    const resultActivation = squash(activation, result);

    // First check that the result produces the same activation
    assertAlmostEquals(
      resultActivation,
      act,
      tolerance,
      `${activation} squash(${result}) should produce ${act}, got ${resultActivation}`,
    );

    // Then check that the result is close to the expected value
    assertAlmostEquals(
      result,
      expected,
      tolerance,
      `${activation} unSquash(${act}, ${hint}) should be close to ${expected}, got ${result}`,
    );
  });
}

// GELU tests
Deno.test("GELU unSquash with hint", () => {
  const gelu = "GELU";
  testUnSquashWithHint(gelu, [
    // Test zero activation
    { activation: 0, hint: -10, expected: -10 },
    // Test positive activations
    { activation: squash(gelu, 1), hint: 1, expected: 1 },
    { activation: squash(gelu, 2), hint: 2, expected: 2 },
    { activation: squash(gelu, 3), hint: 3, expected: 3 },
    // Test negative activations
    { activation: squash(gelu, -1), hint: -1, expected: -1 },
    { activation: squash(gelu, -2), hint: -2, expected: -2 },
    { activation: squash(gelu, -3), hint: -3, expected: -3 },
    // Test with hint far from expected
    { activation: squash(gelu, 0.5), hint: 10, expected: 0.5 },
    // Test very small activations
    { activation: 0.0001, hint: -5, expected: -5 },
    // Test very large activations
    { activation: squash(gelu, 10), hint: 10, expected: 10 },
  ]);
});

// COS tests (cyclic function)
Deno.test("COS unSquash with hint", () => {
  const cos = "Cosine";
  testUnSquashWithHint(cos, [
    { activation: squash(cos, 0), hint: 0, expected: 0 },
    {
      activation: squash(cos, Math.PI / 2),
      hint: Math.PI / 2,
      expected: Math.PI / 2,
    },
    { activation: squash(cos, Math.PI), hint: Math.PI, expected: Math.PI },
    {
      activation: squash(cos, 3 * Math.PI / 2),
      hint: 3 * Math.PI / 2,
      expected: 3 * Math.PI / 2,
    },
    {
      activation: squash(cos, 2 * Math.PI),
      hint: 2 * Math.PI,
      expected: 2 * Math.PI,
    },
    // Test with hint far from the expected value
    {
      activation: squash(cos, 42),
      hint: 100,
      expected: 98.54866776461627, // This is the value closest to 100 that produces the same cosine as 42
      tolerance: 0.1,
    },
    // Test with negative hint
    {
      activation: squash(cos, 42),
      hint: -100,
      expected: -98.54866, // This is the value closest to -100 that produces the same cosine as 42
      tolerance: 0.1,
    },
    // Test with activation at extremes
    { activation: 1, hint: 0, expected: 0 },
    { activation: -1, hint: Math.PI, expected: Math.PI },
  ]);
});

// SIN tests (cyclic function)
Deno.test("SIN unSquash with hint", () => {
  const sin = "SINE";
  testUnSquashWithHint(sin, [
    { activation: squash(sin, 0), hint: 0, expected: 0 },
    {
      activation: squash(sin, Math.PI / 2),
      hint: Math.PI / 2,
      expected: Math.PI / 2,
    },
    { activation: squash(sin, Math.PI), hint: Math.PI, expected: Math.PI },
    {
      activation: squash(sin, 3 * Math.PI / 2),
      hint: 3 * Math.PI / 2,
      expected: 3 * Math.PI / 2,
    },
    {
      activation: squash(sin, 2 * Math.PI),
      hint: 2 * Math.PI,
      expected: 2 * Math.PI,
    },
    // Test with hint far from the expected value
    {
      activation: squash(sin, 42),
      hint: 100,
      expected: 99.3716694115407, // This is the value closest to 100 that produces the same sine as 42
      tolerance: 0.1,
    },
    // Test with negative hint
    {
      activation: squash(sin, 42),
      hint: -100,
      expected: -101.689, // This is the value closest to -100 that produces the same sine as 42
      tolerance: 0.1,
    },
    // Test with activation at extremes
    { activation: 1, hint: Math.PI / 2, expected: Math.PI / 2 },
    { activation: -1, hint: -Math.PI / 2, expected: -Math.PI / 2 },
  ]);
});

// TAN tests (cyclic function)
Deno.test("TAN unSquash with hint", () => {
  const tan = "TAN";
  testUnSquashWithHint(tan, [
    { activation: squash(tan, 0), hint: 0, expected: 0 },
    {
      activation: squash(tan, Math.PI / 4),
      hint: Math.PI / 4,
      expected: Math.PI / 4,
    },
    // Test with hint far from the expected value
    {
      activation: squash(tan, 42),
      hint: 100,
      expected: 42 + Math.round((100 - 42) / Math.PI) * Math.PI, // Closest value to 100 that produces the same tangent as 42
      tolerance: 0.1,
    },
    // Test with negative hint
    {
      activation: squash(tan, 42),
      hint: -100,
      expected: 42 + Math.round((-100 - 42) / Math.PI) * Math.PI, // Closest value to -100 that produces the same tangent as 42
      tolerance: 0.1,
    },
  ]);
});

// TANH tests
Deno.test("TANH unSquash with hint", () => {
  const tanh = "TANH";
  testUnSquashWithHint(tanh, [
    { activation: squash(tanh, 0), hint: 0, expected: 0 },
    { activation: squash(tanh, 1), hint: 1, expected: 1 },
    { activation: squash(tanh, -1), hint: -1, expected: -1 },
    { activation: squash(tanh, 0.5), hint: 0.5, expected: 0.5 },
    // Test with hint far from expected
    { activation: squash(tanh, 0.5), hint: 10, expected: 0.5 },
    // Test with activation at extremes
    { activation: 0.999, hint: 5, expected: 3.8002011672502 }, // Actual value that produces 0.999
    { activation: -0.999, hint: -5, expected: -3.8002011672502 }, // Actual value that produces -0.999
  ]);
});

// SIGMOID tests
Deno.test("SIGMOID unSquash with hint", () => {
  const sigmoid = "LOGISTIC";
  testUnSquashWithHint(sigmoid, [
    { activation: squash(sigmoid, 0), hint: 0, expected: 0 },
    { activation: squash(sigmoid, 1), hint: 1, expected: 1 },
    { activation: squash(sigmoid, -1), hint: -1, expected: -1 },
    { activation: squash(sigmoid, 0.5), hint: 0.5, expected: 0.5 },
    // Test with hint far from expected
    { activation: squash(sigmoid, 0.5), hint: 10, expected: 0.5 },
    // Test with activation at extremes
    { activation: 0.999, hint: 10, expected: 6.906754778648553 }, // Actual value that produces 0.999
    { activation: 0.001, hint: -10, expected: -6.906754778648553 }, // Actual value that produces 0.001
  ]);
});

// RELU tests
Deno.test("RELU unSquash with hint", () => {
  const relu = "ReLU";
  testUnSquashWithHint(relu, [
    { activation: squash(relu, 0), hint: 0, expected: 0 },
    { activation: squash(relu, 1), hint: 1, expected: 1 },
    { activation: squash(relu, 5), hint: 5, expected: 5 },
    // Test negative hint with zero activation
    // For RELU, any negative input produces zero activation
    // So with a negative hint and zero activation, we expect the hint value
    { activation: squash(relu, 0), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(relu, 100), hint: 100, expected: 100 },
  ]);
});

// LEAKY_RELU tests
Deno.test("LEAKY_RELU unSquash with hint", () => {
  const leakyRelu = "LeakyReLU";
  testUnSquashWithHint(leakyRelu, [
    { activation: squash(leakyRelu, 0), hint: 0, expected: 0 },
    { activation: squash(leakyRelu, 1), hint: 1, expected: 1 },
    { activation: squash(leakyRelu, 5), hint: 5, expected: 5 },
    { activation: squash(leakyRelu, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(leakyRelu, 100), hint: 100, expected: 100 },
    { activation: squash(leakyRelu, -100), hint: -100, expected: -100 },
  ]);
});

// ELU tests
Deno.test("ELU unSquash with hint", () => {
  const elu = "ELU";
  testUnSquashWithHint(elu, [
    { activation: squash(elu, 0), hint: 0, expected: 0 },
    { activation: squash(elu, 1), hint: 1, expected: 1 },
    { activation: squash(elu, 5), hint: 5, expected: 5 },
    { activation: squash(elu, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(elu, 100), hint: 100, expected: 100 },
    // Test with very negative values
    { activation: -0.999, hint: -10, expected: -6.907755278982136 }, // Actual value that produces -0.999
  ]);
});

// SWISH tests
Deno.test("SWISH unSquash with hint", () => {
  const swish = "Swish";
  testUnSquashWithHint(swish, [
    { activation: squash(swish, 0), hint: 0, expected: 0 },
    { activation: squash(swish, 1), hint: 1, expected: 1 },
    { activation: squash(swish, -1), hint: -1, expected: -1 },
    { activation: squash(swish, 0.5), hint: 0.5, expected: 0.5 },
    // Test with large values
    { activation: squash(swish, 10), hint: 10, expected: 10 },
    { activation: squash(swish, -10), hint: -10, expected: -10 },
  ]);
});

// MISH tests
Deno.test("MISH unSquash with hint", () => {
  const mish = "Mish";
  testUnSquashWithHint(mish, [
    { activation: squash(mish, 0), hint: 0, expected: 0 },
    { activation: squash(mish, 1), hint: 1, expected: 1 },
    { activation: squash(mish, -1), hint: -1, expected: -1 },
    { activation: squash(mish, 0.5), hint: 0.5, expected: 0.5 },
    // Test with large values
    { activation: squash(mish, 10), hint: 10, expected: 10 },
    { activation: squash(mish, -10), hint: -10, expected: -10 },
  ]);
});

// SOFTPLUS tests
Deno.test("SOFTPLUS unSquash with hint", () => {
  const softplus = "Softplus";
  testUnSquashWithHint(softplus, [
    { activation: squash(softplus, 0), hint: 0, expected: 0 },
    { activation: squash(softplus, 1), hint: 1, expected: 1 },
    { activation: squash(softplus, -1), hint: -1, expected: -1 },
    { activation: squash(softplus, 0.5), hint: 0.5, expected: 0.5 },
    // Test with large values
    { activation: squash(softplus, 10), hint: 10, expected: 10 },
    { activation: squash(softplus, -10), hint: -10, expected: -10 },
  ]);
});

// ReLU6 tests
Deno.test("ReLU6 unSquash with hint", () => {
  const relu6 = "ReLU6";
  testUnSquashWithHint(relu6, [
    { activation: squash(relu6, 0), hint: 0, expected: 0 },
    { activation: squash(relu6, 1), hint: 1, expected: 1 },
    { activation: squash(relu6, 5), hint: 5, expected: 5 },
    { activation: squash(relu6, 6), hint: 6, expected: 6 },
    // Test with hint above 6
    { activation: squash(relu6, 6), hint: 10, expected: 10 }, // For ReLU6, any input >= 6 produces 6
    // Test negative hint with zero activation
    { activation: squash(relu6, 0), hint: -1, expected: -1 },
  ]);
});

// SELU tests
Deno.test("SELU unSquash with hint", () => {
  const selu = "SELU";
  testUnSquashWithHint(selu, [
    { activation: squash(selu, 0), hint: 0, expected: 0 },
    { activation: squash(selu, 1), hint: 1, expected: 1 },
    { activation: squash(selu, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(selu, 10), hint: 10, expected: 10 },
    // Test with very negative values
    { activation: squash(selu, -10), hint: -10, expected: -10 },
  ]);
});

// STEP tests
Deno.test("STEP unSquash with hint", () => {
  const step = "STEP";
  testUnSquashWithHint(step, [
    { activation: squash(step, 0), hint: 0, expected: 0 },
    { activation: squash(step, 1), hint: 1, expected: 1 },
    { activation: squash(step, -1), hint: -1, expected: -1 },
    // Test with hint at threshold
    { activation: 0, hint: -1, expected: -1 }, // STEP(-1) = 0
    { activation: 1, hint: 1, expected: 1 }, // STEP(1) = 1
  ]);
});

// ABSOLUTE tests
Deno.test("ABSOLUTE unSquash with hint", () => {
  const absolute = "ABSOLUTE";
  testUnSquashWithHint(absolute, [
    { activation: squash(absolute, 0), hint: 0, expected: 0 },
    { activation: squash(absolute, 1), hint: 1, expected: 1 },
    { activation: squash(absolute, -1), hint: -1, expected: -1 },
    // Test with hint of opposite sign
    { activation: squash(absolute, 1), hint: -1, expected: -1 },
    { activation: squash(absolute, -1), hint: 1, expected: 1 },
  ]);
});

// ArcTan tests
Deno.test("ArcTan unSquash with hint", () => {
  const arcTan = "ArcTan";
  testUnSquashWithHint(arcTan, [
    { activation: squash(arcTan, 0), hint: 0, expected: 0 },
    { activation: squash(arcTan, 1), hint: 1, expected: 1 },
    { activation: squash(arcTan, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(arcTan, 10), hint: 10, expected: 10 },
    { activation: squash(arcTan, -10), hint: -10, expected: -10 },
  ]);
});

// BIPOLAR tests
Deno.test("BIPOLAR unSquash with hint", () => {
  const bipolar = "BIPOLAR";
  testUnSquashWithHint(bipolar, [
    { activation: squash(bipolar, 0), hint: 0, expected: 0 },
    { activation: squash(bipolar, 1), hint: 1, expected: 1 },
    { activation: squash(bipolar, -1), hint: -1, expected: -1 },
    // Test with hint of opposite sign
    { activation: -1, hint: -1, expected: -1 }, // BIPOLAR(-1) = -1
    { activation: 1, hint: 1, expected: 1 }, // BIPOLAR(1) = 1
  ]);
});

// COMPLEMENT tests
Deno.test("COMPLEMENT unSquash with hint", () => {
  const complement = "COMPLEMENT";
  testUnSquashWithHint(complement, [
    { activation: squash(complement, 0), hint: 0, expected: 0 },
    { activation: squash(complement, 1), hint: 1, expected: 1 },
    // Test with hint at complement
    { activation: 0, hint: 1, expected: 1 },
    { activation: 1, hint: 0, expected: 0 },
  ]);
});

// GAUSSIAN tests
Deno.test("GAUSSIAN unSquash with hint", () => {
  const gaussian = "GAUSSIAN";
  testUnSquashWithHint(gaussian, [
    { activation: squash(gaussian, 0), hint: 0, expected: 0 },
    { activation: squash(gaussian, 1), hint: 1, expected: 1 },
    { activation: squash(gaussian, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(gaussian, 3), hint: 3, expected: 3 },
    { activation: squash(gaussian, -3), hint: -3, expected: -3 },
  ]);
});

// HARD_TANH tests
Deno.test("HARD_TANH unSquash with hint", () => {
  const hardTanh = "HARD_TANH";
  testUnSquashWithHint(hardTanh, [
    { activation: squash(hardTanh, 0), hint: 0, expected: 0 },
    { activation: squash(hardTanh, 1), hint: 1, expected: 1 },
    { activation: squash(hardTanh, -1), hint: -1, expected: -1 },
    // Test with values outside range
    { activation: 1, hint: 2, expected: 2 },
    { activation: -1, hint: -2, expected: -2 },
  ]);
});

// IDENTITY tests
Deno.test("IDENTITY unSquash with hint", () => {
  const identity = "IDENTITY";
  testUnSquashWithHint(identity, [
    { activation: squash(identity, 0), hint: 0, expected: 0 },
    { activation: squash(identity, 1), hint: 1, expected: 1 },
    { activation: squash(identity, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(identity, 100), hint: 100, expected: 100 },
    { activation: squash(identity, -100), hint: -100, expected: -100 },
  ]);
});

// SOFTSIGN tests
Deno.test("SOFTSIGN unSquash with hint", () => {
  const softsign = "SOFTSIGN";
  testUnSquashWithHint(softsign, [
    { activation: squash(softsign, 0), hint: 0, expected: 0 },
    { activation: squash(softsign, 1), hint: 1, expected: 1 },
    { activation: squash(softsign, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(softsign, 10), hint: 10, expected: 10 },
    { activation: squash(softsign, -10), hint: -10, expected: -10 },
  ]);
});

// LogSigmoid tests
Deno.test("LogSigmoid unSquash with hint", () => {
  const logSigmoid = "LogSigmoid";
  testUnSquashWithHint(logSigmoid, [
    { activation: squash(logSigmoid, 0), hint: 0, expected: 0 },
    { activation: squash(logSigmoid, 1), hint: 1, expected: 1 },
    { activation: squash(logSigmoid, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(logSigmoid, 10), hint: 10, expected: 10 },
    { activation: squash(logSigmoid, -10), hint: -10, expected: -10 },
  ]);
});

// ISRU tests
Deno.test("ISRU unSquash with hint", () => {
  const isru = "ISRU";
  testUnSquashWithHint(isru, [
    { activation: squash(isru, 0), hint: 0, expected: 0 },
    { activation: squash(isru, 1), hint: 1, expected: 1 },
    { activation: squash(isru, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(isru, 10), hint: 10, expected: 10 },
    { activation: squash(isru, -10), hint: -10, expected: -10 },
  ]);
});

// BIPOLAR_SIGMOID tests
Deno.test("BIPOLAR_SIGMOID unSquash with hint", () => {
  const bipolarSigmoid = "BIPOLAR_SIGMOID";
  testUnSquashWithHint(bipolarSigmoid, [
    { activation: squash(bipolarSigmoid, 0), hint: 0, expected: 0 },
    { activation: squash(bipolarSigmoid, 1), hint: 1, expected: 1 },
    { activation: squash(bipolarSigmoid, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(bipolarSigmoid, 10), hint: 10, expected: 10 },
    { activation: squash(bipolarSigmoid, -10), hint: -10, expected: -10 },
  ]);
});

// Cube tests
Deno.test("Cube unSquash with hint", () => {
  const cube = "Cube";
  testUnSquashWithHint(cube, [
    { activation: squash(cube, 0), hint: 0, expected: 0 },
    { activation: squash(cube, 1), hint: 1, expected: 1 },
    { activation: squash(cube, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(cube, 10), hint: 10, expected: 10 },
    { activation: squash(cube, -10), hint: -10, expected: -10 },
  ]);
});

// Exponential tests
Deno.test("Exponential unSquash with hint", () => {
  const exponential = "Exponential";
  testUnSquashWithHint(exponential, [
    { activation: squash(exponential, 0), hint: 0, expected: 0 },
    { activation: squash(exponential, 1), hint: 1, expected: 1 },
    // Test with large values
    { activation: squash(exponential, 10), hint: 10, expected: 10 },
  ]);
});

// BENT_IDENTITY tests
Deno.test("BENT_IDENTITY unSquash with hint", () => {
  const bentIdentity = "BENT_IDENTITY";
  testUnSquashWithHint(bentIdentity, [
    { activation: squash(bentIdentity, 0), hint: 0, expected: 0 },
    { activation: squash(bentIdentity, 1), hint: 1, expected: 1 },
    { activation: squash(bentIdentity, -1), hint: -1, expected: -1 },
    // Test with large values
    { activation: squash(bentIdentity, 10), hint: 10, expected: 10 },
    { activation: squash(bentIdentity, -10), hint: -10, expected: -10 },
  ]);
});
