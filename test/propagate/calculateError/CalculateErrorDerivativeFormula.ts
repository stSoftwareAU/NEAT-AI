/**
 * Parametric test verifying the derivative-based calculateError() formula
 * across all activation functions.
 *
 * For activations with a non-vanishing derivative at a given point, the
 * error should equal: (targetActivation - currentActivation) / derivative.
 *
 * This consolidates the per-activation `check()` helper pattern that was
 * previously duplicated across 32 individual test files.
 *
 * Closes #1601
 *
 * @module
 */

import { assert, assertAlmostEquals } from "@std/assert";
import { calculateError, derivative, squash } from "@wasm/ActivationMethods.ts";

/**
 * Activations that use the derivative formula: error = rawError / slope.
 * Activations like IDENTITY, ReLU, LeakyReLU, BIPOLAR, STEP, COMPLEMENT,
 * HARD_TANH, ABSOLUTE, ReLU6, SQRT, SQUARE, and StdInverse use different
 * approaches (direct rawError, unSquash-based, or custom logic).
 */
const DERIVATIVE_FORMULA_SQUASH_NAMES = [
  "ArcTan",
  "BENT_IDENTITY",
  "BIPOLAR_SIGMOID",
  "Cosine",
  "Cube",
  "ELU",
  "Exponential",
  "GAUSSIAN",
  "GELU",
  "ISRU",
  "LOGISTIC",
  "LogSigmoid",
  "Mish",
  "SELU",
  "SINE",
  "SOFTSIGN",
  "Softplus",
  "Swish",
  "TAN",
  "TANH",
];

/**
 * Value pairs (currentValue, targetValue) to test. These exercise both
 * the active-derivative and near-flat regions of various activations.
 */
const VALUE_PAIRS: [number, number][] = [
  [0.5, 1.0],
  [1.0, 0.5],
  [-0.5, 0.5],
  [0.3, 0.5],
  [1.0, 2.0],
  [-1.0, -0.5],
];

/**
 * Minimum derivative magnitude below which each activation uses a fallback
 * path rather than the derivative formula. We skip the formula check in
 * these regions since the fallback behaviour is tested separately.
 *
 * These thresholds match the actual implementation slope thresholds.
 */
const DERIVATIVE_THRESHOLDS: Record<string, number> = {
  "ELU": 1e-2,
  "GELU": 1e-2,
  "Mish": 1e-2,
  "SELU": 1e-2,
  "Swish": 1e-2,
};
const DEFAULT_DERIVATIVE_THRESHOLD = 1e-8;

/**
 * Swish, Mish and GELU fall to one global minimum and then rise. Below that
 * minimum NEAT-AI-core no longer divides by the (negative) slope: it returns
 * the exact pre-activation step to the target (stSoftwareAU/NEAT-AI-core#1057,
 * Issue #4296), so the derivative formula only holds from the minimum up. The
 * falling branch is covered by test/methods/activations/VanishingGradientError.ts.
 * Values are the minima's x to 4 decimal places, rounded towards +inf.
 */
const FALLING_BRANCH_BELOW: Record<string, number> = {
  "GELU": -0.7524,
  "Mish": -1.1923,
  "Swish": -1.2784,
};

// ============================================================================
// Parametric derivative formula verification
// ============================================================================
for (const name of DERIVATIVE_FORMULA_SQUASH_NAMES) {
  Deno.test(
    `${name}.calculateError: matches derivative formula in active region`,
    () => {
      for (const [currentValue, targetValue] of VALUE_PAIRS) {
        const minimumAt = FALLING_BRANCH_BELOW[name];
        if (minimumAt !== undefined && currentValue < minimumAt) continue;

        const act = squash(name, currentValue);
        const target = squash(name, targetValue);
        if (!Number.isFinite(act) || !Number.isFinite(target)) continue;

        const slope = derivative(name, currentValue);

        // Only test the derivative formula when slope is significant
        const threshold = DERIVATIVE_THRESHOLDS[name] ??
          DEFAULT_DERIVATIVE_THRESHOLD;
        if (Math.abs(slope) <= threshold) continue;

        const expectedError = (target - act) / slope;
        const error = calculateError(name, act, target, currentValue);

        assert(
          Number.isFinite(error),
          `${name}: error must be finite for (${currentValue}, ${targetValue})`,
        );

        // Clamp expected to [-100, 100] to match implementation clamping
        const clampedExpected = Math.max(
          Math.min(expectedError, 100),
          -100,
        );
        assertAlmostEquals(
          error,
          clampedExpected,
          0.001,
          `${name}: calculateError(${currentValue}, ${targetValue}) = ${error}, ` +
            `expected ≈ ${clampedExpected} [(target - act) / slope]`,
        );
      }
    },
  );
}

// ============================================================================
// Fallback behaviour: when derivative vanishes, error is still finite
// and directionally correct
// ============================================================================

/** Activations known to have vanishing derivatives in specific regions. */
const VANISHING_GRADIENT_CASES: { name: string; currentValue: number }[] = [
  { name: "TANH", currentValue: 5 }, // Near saturation
  { name: "TANH", currentValue: -5 },
  { name: "LOGISTIC", currentValue: 10 }, // Near saturation
  { name: "LOGISTIC", currentValue: -10 },
  { name: "GAUSSIAN", currentValue: 0 }, // Peak (derivative = 0)
  { name: "GAUSSIAN", currentValue: 4 }, // Tail
  { name: "ELU", currentValue: -10 }, // Deep negative
  { name: "SELU", currentValue: -10 },
  { name: "HARD_TANH", currentValue: 5 }, // Saturated region
  { name: "HARD_TANH", currentValue: -5 },
  { name: "ReLU", currentValue: -5 }, // Dead region
  { name: "ReLU6", currentValue: -5 }, // Below zero
  { name: "ReLU6", currentValue: 10 }, // Above 6
  { name: "Cosine", currentValue: 0 }, // cos'(0) = -sin(0) = 0
  { name: "ArcTan", currentValue: 20 }, // Flat tail
  { name: "LogSigmoid", currentValue: 20 }, // Flat tail
  { name: "Softplus", currentValue: -5 }, // Near-flat region
];

for (const { name, currentValue } of VANISHING_GRADIENT_CASES) {
  Deno.test(
    `${name}.calculateError: finite error in vanishing gradient region (x=${currentValue})`,
    () => {
      const act = squash(name, currentValue);
      // Use a nearby target that differs from current
      const targetValue = currentValue + 0.5;
      const target = squash(name, targetValue);
      if (!Number.isFinite(act) || !Number.isFinite(target)) return;

      const error = calculateError(name, act, target, currentValue);
      assert(
        Number.isFinite(error),
        `${name}: error must be finite at x=${currentValue}, got ${error}`,
      );
    },
  );
}

// ============================================================================
// Discrete activations: exact magnitude tests for threshold crossing
// ============================================================================

Deno.test("BIPOLAR.calculateError: magnitude when crossing threshold", () => {
  // From negative side to positive target
  const error1 = calculateError("BIPOLAR", -1, 1, -0.5);
  assertAlmostEquals(error1, 1.5, 1e-10, "Error should be 1.5 from -0.5");

  const error2 = calculateError("BIPOLAR", -1, 1, -5);
  assertAlmostEquals(error2, 6.0, 1e-10, "Error should be 6.0 from -5");

  // From positive side to negative target
  const error3 = calculateError("BIPOLAR", 1, -1, 1);
  assertAlmostEquals(error3, -2.0, 1e-10, "Error should be -2.0 from 1");
});

/**
 * WASM computes in f32, so an error that is not exactly representable is the
 * nearest f32 to the exact value. Expect that value at the original 1e-10
 * tolerance instead of loosening the tolerance.
 */
const F32 = Math.fround;

Deno.test("STEP.calculateError: magnitude when crossing threshold", () => {
  // From below threshold to target=1
  assertAlmostEquals(calculateError("STEP", 0, 1, -1), 2.0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 0, 1, -5), 6.0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 0, 1, -0.1), F32(1.1), 1e-10);

  // From above threshold to target=0
  assertAlmostEquals(calculateError("STEP", 1, 0, 1), -1.0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 1, 0, 5), -5.0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 1, 0, 0.1), F32(-0.1), 1e-10);
});

Deno.test("STEP.calculateError: at threshold boundary", () => {
  // At x=0, squash(0) = 0
  assertAlmostEquals(squash("STEP", 0), 0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 0, 1, 0), 1.0, 1e-10);
  assertAlmostEquals(calculateError("STEP", 0, 0, 0), 0.0, 1e-10);

  // Just above threshold
  const epsilon = 0.0001;
  assertAlmostEquals(
    calculateError("STEP", 1, 0, epsilon),
    F32(-epsilon),
    1e-10,
  );

  // Just below threshold
  assertAlmostEquals(
    calculateError("STEP", 0, 1, -epsilon),
    F32(1 + epsilon),
    1e-10,
  );
});

Deno.test("ReLU.calculateError: flat region with specific hint", () => {
  // currentActivation=0, targetActivation=1, raw=-10
  // Uses unSquash fallback: error = unSquash(1, -10) - (-10) = 1 - (-10) = 11
  const error = calculateError("ReLU", 0, 1, -10);
  assertAlmostEquals(error, 11.0, 1e-10);
});

Deno.test("ReLU6.calculateError: magnitude in active zone", () => {
  // In active zone (0 < x < 6), error = target - currentValue
  assertAlmostEquals(calculateError("ReLU6", 3, 4, 3), 1.0, 1e-10);
  assertAlmostEquals(calculateError("ReLU6", 2, 5, 2), 3.0, 1e-10);
  assertAlmostEquals(calculateError("ReLU6", 4, 1, 4), -3.0, 1e-10);
});

Deno.test("IDENTITY.calculateError: exact error values", () => {
  assertAlmostEquals(calculateError("IDENTITY", 0.5, 0.5, 0.5), 0, 1e-10);
  assertAlmostEquals(
    calculateError("IDENTITY", 0.2, 0.5, 0.2),
    F32(0.3),
    1e-10,
  );
  assertAlmostEquals(calculateError("IDENTITY", 1.0, 0.5, 1.0), -0.5, 1e-10);
});

Deno.test("IDENTITY.calculateError: extreme values are clamped", () => {
  const err = calculateError(
    "IDENTITY",
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );
  assertAlmostEquals(err, -100, 1e-10);
});
