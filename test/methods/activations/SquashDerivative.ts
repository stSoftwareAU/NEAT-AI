/**
 * Unit tests for individual activation function squash() and derivative()
 * methods, verifying mathematical correctness of each implementation.
 *
 * @module
 */

// Tolerances are 1e-10: WASM computes in f32 (relative error ~6e-8).
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { derivative, squash } from "@wasm/ActivationMethods.ts";

/**
 * WASM computes in f32, so a result that is not exactly representable (0.7,
 * ln 2, e, ...) is the nearest f32 to the exact value. Assert that value, to
 * within one f32 unit in the last place, rather than loosening the tolerance.
 */
function assertF32(actual: number, exact: number) {
  const expected = Math.fround(exact);
  assertAlmostEquals(
    actual,
    expected,
    Math.abs(expected) * 2 ** -23,
    `expected the f32 nearest ${exact} (${expected}), got ${actual}`,
  );
}

// --- IDENTITY ---
Deno.test("IDENTITY squash returns input unchanged", () => {
  const act = "IDENTITY";
  assertEquals(squash(act, 0), 0);
  assertEquals(squash(act, 1), 1);
  assertEquals(squash(act, -5), -5);
  assertEquals(squash(act, 100), 100);
});

Deno.test("IDENTITY derivative is always 1", () => {
  const act = "IDENTITY";
  assertEquals(derivative(act, 0), 1);
  assertEquals(derivative(act, 100), 1);
  assertEquals(derivative(act, -50), 1);
});

// --- ReLU ---
Deno.test("ReLU squash clips negative values to zero", () => {
  const act = "ReLU";
  assertEquals(squash(act, 5), 5);
  assertEquals(squash(act, 0), 0);
  assertEquals(squash(act, -3), 0);
});

Deno.test("ReLU derivative is 1 for positive, 0 for negative", () => {
  const act = "ReLU";
  assertEquals(derivative(act, 5), 1);
  assertEquals(derivative(act, -3), 0);
});

// --- ABSOLUTE ---
Deno.test("ABSOLUTE squash returns absolute value", () => {
  const act = "ABSOLUTE";
  assertEquals(squash(act, 3), 3);
  assertEquals(squash(act, -3), 3);
  assertEquals(squash(act, 0), 0);
});

Deno.test("ABSOLUTE derivative is sign function", () => {
  const act = "ABSOLUTE";
  assertEquals(derivative(act, 5), 1);
  assertEquals(derivative(act, -5), -1);
  assertEquals(derivative(act, 0), 0);
});

// --- STEP ---
Deno.test("STEP squash returns 1 for positive, 0 for non-positive", () => {
  const act = "STEP";
  assertEquals(squash(act, 1), 1);
  assertEquals(squash(act, 0), 0);
  assertEquals(squash(act, -1), 0);
});

Deno.test("STEP derivative is pseudo-gradient near threshold", () => {
  const act = "STEP";
  // Near zero: small pseudo-gradient
  assertAlmostEquals(derivative(act, 0.005), 0.01, 0.001);
  // Away from zero: zero gradient
  assertEquals(derivative(act, 1), 0);
  assertEquals(derivative(act, -1), 0);
});

// --- LOGISTIC (Sigmoid) ---
Deno.test("LOGISTIC squash returns 0.5 at x=0", () => {
  const act = "LOGISTIC";
  assertAlmostEquals(squash(act, 0), 0.5, 1e-10);
});

Deno.test("LOGISTIC squash is bounded in (0, 1)", () => {
  const act = "LOGISTIC";
  const high = squash(act, 100);
  const low = squash(act, -100);
  assertAlmostEquals(high, 1, 0.01, "LOGISTIC(100) should be near 1");
  assertAlmostEquals(low, 0, 0.01, "LOGISTIC(-100) should be near 0");
});

Deno.test("LOGISTIC derivative peaks at x=0", () => {
  const act = "LOGISTIC";
  // f'(0) = 0.5 * 0.5 = 0.25
  assertAlmostEquals(derivative(act, 0), 0.25, 1e-10);
  // Derivative should be smaller away from zero
  assert(derivative(act, 5) < 0.25, "derivative at 5 should be less than peak");
  assert(
    derivative(act, -5) < 0.25,
    "derivative at -5 should be less than peak",
  );
});

// --- TANH ---
Deno.test("TANH squash returns 0 at x=0", () => {
  const act = "TANH";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

Deno.test("TANH squash is bounded in (-1, 1)", () => {
  const act = "TANH";
  const high = squash(act, 100);
  const low = squash(act, -100);
  assertAlmostEquals(high, 1, 0.01, "TANH(100) should be near 1");
  assertAlmostEquals(low, -1, 0.01, "TANH(-100) should be near -1");
});

Deno.test("TANH derivative peaks at x=0", () => {
  const act = "TANH";
  // f'(0) = 1 - tanh(0)^2 = 1
  assertAlmostEquals(derivative(act, 0), 1, 1e-10);
  assert(
    derivative(act, 5) < 1,
    "TANH derivative at 5 should be less than peak",
  );
});

// --- GAUSSIAN ---
Deno.test("GAUSSIAN squash peaks at x=0", () => {
  const act = "GAUSSIAN";
  assertAlmostEquals(squash(act, 0), 1, 1e-10);
});

Deno.test("GAUSSIAN squash decays toward 0 for large |x|", () => {
  const act = "GAUSSIAN";
  // GAUSSIAN(5) = exp(-25) ≈ 0
  assertAlmostEquals(squash(act, 5), 0, 0.01, "GAUSSIAN(5) should be near 0");
  assertAlmostEquals(squash(act, -5), 0, 0.01, "GAUSSIAN(-5) should be near 0");
  assert(squash(act, 5) >= 0, "GAUSSIAN output should be non-negative");
});

Deno.test("GAUSSIAN derivative is 0 at x=0", () => {
  const act = "GAUSSIAN";
  // f'(0) = -2 * 0 * exp(0) = 0
  assertAlmostEquals(derivative(act, 0), 0, 1e-10);
});

Deno.test("GAUSSIAN derivative is negative for positive x", () => {
  const act = "GAUSSIAN";
  // f'(1) = -2 * 1 * exp(-1) ≈ -0.7358
  assertAlmostEquals(derivative(act, 1), -2 * Math.exp(-1), 1e-6);
});

// --- SELU ---
Deno.test("SELU squash is linear for positive x", () => {
  const act = "SELU";
  const scale = 1.0507009873554804934193349852946;
  assertF32(squash(act, 1), scale);
  assertF32(squash(act, 2), 2 * scale);
});

Deno.test("SELU squash returns 0 at x=0", () => {
  const act = "SELU";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

Deno.test("SELU squash is negative for negative x", () => {
  const act = "SELU";
  assert(squash(act, -1) < 0, "SELU(-1) should be negative");
  assert(squash(act, -10) < 0, "SELU(-10) should be negative");
});

Deno.test("SELU derivative equals scale for positive x", () => {
  const act = "SELU";
  const scale = 1.0507009873554804934193349852946;
  assertF32(derivative(act, 1), scale);
  assertF32(derivative(act, 10), scale);
});

// --- ELU ---
Deno.test("ELU squash is linear for positive x", () => {
  const act = "ELU";
  assertEquals(squash(act, 0), 0);
  assertEquals(squash(act, 5), 5);
});

Deno.test("ELU squash approaches -1 for large negative x", () => {
  const act = "ELU";
  const val = squash(act, -100);
  assertAlmostEquals(val, -1, 0.01);
});

// --- LeakyReLU ---
Deno.test("LeakyReLU squash passes positive values through", () => {
  const act = "LeakyReLU";
  assertEquals(squash(act, 5), 5);
});

Deno.test("LeakyReLU squash applies small slope to negative values", () => {
  const act = "LeakyReLU";
  const val = squash(act, -10);
  assert(val < 0, "LeakyReLU(-10) should be negative");
  // Leaky slope should make it much smaller in magnitude than input
  assert(Math.abs(val) < 10, "LeakyReLU(-10) magnitude should be less than 10");
});

// --- BIPOLAR ---
Deno.test("BIPOLAR squash returns 1 for positive, -1 for non-positive", () => {
  const act = "BIPOLAR";
  assertEquals(squash(act, 1), 1);
  assertEquals(squash(act, -1), -1);
  assertEquals(squash(act, 0), -1);
});

// --- COMPLEMENT ---
Deno.test("COMPLEMENT squash returns 1 - x", () => {
  const act = "COMPLEMENT";
  assertEquals(squash(act, 0), 1);
  assertEquals(squash(act, 1), 0);
  assertF32(squash(act, 0.3), 0.7);
});

Deno.test("COMPLEMENT derivative is always -1", () => {
  const act = "COMPLEMENT";
  assertEquals(derivative(act, 0), -1);
  assertEquals(derivative(act, 5), -1);
});

// --- Cosine ---
Deno.test("Cosine squash returns cos(x)", () => {
  const act = "Cosine";
  assertAlmostEquals(squash(act, 0), 1, 1e-10);
  assertAlmostEquals(squash(act, Math.PI), -1, 1e-10);
});

// --- SOFTSIGN ---
Deno.test("SOFTSIGN squash returns x/(1+|x|)", () => {
  const act = "SOFTSIGN";
  assertEquals(squash(act, 0), 0);
  assertAlmostEquals(squash(act, 1), 0.5, 1e-10);
  assertAlmostEquals(squash(act, -1), -0.5, 1e-10);
});

Deno.test("SOFTSIGN squash is bounded in (-1, 1)", () => {
  const act = "SOFTSIGN";
  // SOFTSIGN asymptotically approaches ±1 — verify bounds hold
  const high = squash(act, 1000);
  const low = squash(act, -1000);
  assert(
    high > 0 && high < 1,
    `SOFTSIGN(1000) should be in (0, 1), got ${high}`,
  );
  assert(
    low > -1 && low < 0,
    `SOFTSIGN(-1000) should be in (-1, 0), got ${low}`,
  );
  // Symmetry: SOFTSIGN(-x) = -SOFTSIGN(x)
  assertAlmostEquals(high, -low, 1e-6, "SOFTSIGN should be antisymmetric");
});

// --- Softplus ---
Deno.test("Softplus squash returns ln(1+exp(x))", () => {
  const act = "Softplus";
  assertF32(squash(act, 0), Math.log(2));
  assert(squash(act, 0) > 0, "Softplus(0) should be positive");
});

Deno.test("Softplus squash is always positive", () => {
  const act = "Softplus";
  assert(squash(act, -10) > 0, "Softplus(-10) should be positive");
  assert(squash(act, 10) > 0, "Softplus(10) should be positive");
});

// --- BENT_IDENTITY ---
Deno.test("BENT_IDENTITY squash at x=0 returns 0", () => {
  const act = "BENT_IDENTITY";
  // f(0) = (sqrt(0+1) - 1)/2 + 0 = 0
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

// --- ArcTan ---
Deno.test("ArcTan squash returns atan(x)", () => {
  const act = "ArcTan";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
  assertF32(squash(act, 1), Math.atan(1));
});

// --- BIPOLAR_SIGMOID ---
Deno.test("BIPOLAR_SIGMOID squash returns 0 at x=0", () => {
  const act = "BIPOLAR_SIGMOID";
  // 2/(1+exp(0)) - 1 = 2/2 - 1 = 0
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

// --- HARD_TANH / CLIPPED ---
Deno.test("HARD_TANH squash clips to [-1, 1]", () => {
  const act = "HARD_TANH";
  assertEquals(squash(act, 0.5), 0.5);
  assertEquals(squash(act, 2), 1);
  assertEquals(squash(act, -2), -1);
});

// --- SINE ---
Deno.test("SINE squash returns sin(x)", () => {
  const act = "SINE";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
  assertAlmostEquals(squash(act, Math.PI / 2), 1, 1e-10);
});

// --- Mish ---
Deno.test("Mish squash returns 0 at x=0", () => {
  const act = "Mish";
  // Mish(0) = 0 * tanh(ln(2)) ≈ 0
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

Deno.test("Mish squash approaches x for large positive x", () => {
  const act = "Mish";
  const val = squash(act, 10);
  // For large x, Mish(x) ≈ x
  assertAlmostEquals(val, 10, 0.01);
});

// --- Swish ---
Deno.test("Swish squash returns 0 at x=0", () => {
  const act = "Swish";
  // Swish(0) = 0 * sigmoid(0) = 0
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

// --- GELU ---
Deno.test("GELU squash returns 0 at x=0", () => {
  const act = "GELU";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

Deno.test("GELU squash approaches x for large positive x", () => {
  const act = "GELU";
  assertAlmostEquals(squash(act, 10), 10, 0.01);
});

// --- ReLU6 ---
Deno.test("ReLU6 squash clips to [0, 6]", () => {
  const act = "ReLU6";
  assertEquals(squash(act, -1), 0);
  assertEquals(squash(act, 3), 3);
  assertEquals(squash(act, 10), 6);
});

// --- ISRU ---
Deno.test("ISRU squash returns 0 at x=0", () => {
  const act = "ISRU";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
});

// --- SQUARE ---
Deno.test("SQUARE squash returns x*x", () => {
  const act = "SQUARE";
  assertEquals(squash(act, 3), 9);
  assertEquals(squash(act, -3), 9);
  assertEquals(squash(act, 0), 0);
});

// --- SQRT ---
Deno.test("SQRT squash returns sqrt(|x|) with sign", () => {
  const act = "SQRT";
  assertAlmostEquals(squash(act, 4), 2, 1e-10);
  assertEquals(squash(act, 0), 0);
});

// --- Cube ---
Deno.test("Cube squash returns x^3", () => {
  const act = "Cube";
  assertEquals(squash(act, 2), 8);
  assertEquals(squash(act, -2), -8);
  assertEquals(squash(act, 0), 0);
});

// --- Exponential ---
Deno.test("Exponential squash returns exp(x)", () => {
  const act = "Exponential";
  assertAlmostEquals(squash(act, 0), 1, 1e-10);
  assertF32(squash(act, 1), Math.E);
});

// --- LogSigmoid ---
Deno.test("LogSigmoid squash is negative for all x", () => {
  const act = "LogSigmoid";
  // LogSigmoid(0) = log(sigmoid(0)) = log(0.5) ≈ -0.6931
  assertAlmostEquals(squash(act, 0), Math.log(0.5), 1e-6);
  assert(squash(act, 10) < 0, "LogSigmoid(10) should be negative");
  assert(squash(act, -10) < 0, "LogSigmoid(-10) should be negative");
});

// --- TAN ---
Deno.test("TAN squash returns tan(x) at small values", () => {
  const act = "TAN";
  assertAlmostEquals(squash(act, 0), 0, 1e-10);
  assertAlmostEquals(squash(act, Math.PI / 4), 1, 1e-10);
});

// --- StdInverse ---
Deno.test("StdInverse squash returns 1/x for non-zero x", () => {
  const act = "StdInverse";
  assertAlmostEquals(squash(act, 2), 0.5, 1e-10);
  assertAlmostEquals(squash(act, 0.5), 2, 1e-10);
  assertAlmostEquals(squash(act, -1), -1, 1e-10);
});
