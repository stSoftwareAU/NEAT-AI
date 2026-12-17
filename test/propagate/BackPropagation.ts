/**
 * Consolidated tests for BackPropagation — verifying configuration
 * creation, clamping, defaults, learning rate strategies, and limitValue.
 *
 * Merged from BackPropagation.ts, BackPropagationConfig.ts,
 * BackPropagationConfigBehaviour.ts as part of Issue #1766
 * (propagation module test audit).
 */
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertGreater,
  assertGreaterOrEqual,
  assertLessOrEqual,
} from "@std/assert";
import {
  createBackPropagationConfig,
  limitValue,
} from "@propagate/BackPropagation.ts";

// ---------------------------------------------------------------------------
// createBackPropagationConfig - frozen and defaults
// ---------------------------------------------------------------------------

Deno.test("BackPropConfig - config is frozen", () => {
  const config = createBackPropagationConfig({ disableRandomSamples: true });
  assert(Object.isFrozen(config), "Config must be frozen");
});

Deno.test("BackPropConfig - default sparseRatio is 1", () => {
  const config = createBackPropagationConfig();
  assertAlmostEquals(config.sparseRatio, 1, 1e-9);
});

Deno.test("BackPropConfig - disableRandomSamples defaults to false", () => {
  const config = createBackPropagationConfig();
  assertEquals(config.disableRandomSamples, false);
});

// ---------------------------------------------------------------------------
// createBackPropagationConfig - explicit overrides
// ---------------------------------------------------------------------------

Deno.test("BackPropConfig - respects explicit options", () => {
  const config = createBackPropagationConfig({
    disableRandomSamples: true,
    learningRate: 0.1,
    maximumBiasAdjustmentScale: 2,
    maximumWeightAdjustmentScale: 3,
    plankConstant: 1e-8,
    learningRateStrategy: "fixed",
    sparseRatio: 0.8,
  });

  assertEquals(config.disableRandomSamples, true);
  assertEquals(config.learningRate, 0.1);
  assertEquals(config.maximumBiasAdjustmentScale, 2);
  assertEquals(config.maximumWeightAdjustmentScale, 3);
  assertAlmostEquals(config.plankConstant, 1e-8, 1e-15);
  assertEquals(config.learningRateStrategy, "fixed");
  assertAlmostEquals(config.sparseRatio, 0.8, 1e-9);
});

// ---------------------------------------------------------------------------
// createBackPropagationConfig - clamping
// ---------------------------------------------------------------------------

Deno.test("BackPropConfig - learningRate clamped to [0.001, 1]", () => {
  const low = createBackPropagationConfig({
    learningRate: 0.0001,
    learningRateStrategy: "fixed",
  });
  assertEquals(low.learningRate, 0.001);

  const high = createBackPropagationConfig({
    learningRate: 5,
    learningRateStrategy: "fixed",
  });
  assertEquals(high.learningRate, 1);

  const neg = createBackPropagationConfig({ learningRate: -0.5 });
  assertGreater(neg.learningRate, 0);
});

Deno.test("BackPropConfig - learningRateDecay clamped to [0.1, 1]", () => {
  const low = createBackPropagationConfig({ learningRateDecay: 0.01 });
  assertGreaterOrEqual(low.learningRateDecay, 0.1);

  const high = createBackPropagationConfig({ learningRateDecay: 2 });
  assertLessOrEqual(high.learningRateDecay, 1);
});

Deno.test("BackPropConfig - maximumBiasAdjustmentScale cannot be negative", () => {
  const config = createBackPropagationConfig({
    maximumBiasAdjustmentScale: -5,
  });
  assertGreaterOrEqual(config.maximumBiasAdjustmentScale, 0);
});

Deno.test("BackPropConfig - maximumWeightAdjustmentScale cannot be negative", () => {
  const config = createBackPropagationConfig({
    maximumWeightAdjustmentScale: -5,
  });
  assertGreaterOrEqual(config.maximumWeightAdjustmentScale, 0);
});

// ---------------------------------------------------------------------------
// createBackPropagationConfig - strategy selection
// ---------------------------------------------------------------------------

Deno.test("BackPropConfig - explicit learningRate selects fixed strategy", () => {
  const config = createBackPropagationConfig({
    learningRate: 0.05,
  });
  assertEquals(config.learningRateStrategy, "fixed");
});

Deno.test("BackPropConfig - explicit strategy override works", () => {
  const config = createBackPropagationConfig({
    learningRateStrategy: "decay",
    learningRate: 0.1,
  });
  assertEquals(config.learningRateStrategy, "decay");
});

// ---------------------------------------------------------------------------
// limitValue
// ---------------------------------------------------------------------------

Deno.test("limitValue - passes through normal values", () => {
  assertEquals(limitValue(0), 0);
  assertEquals(limitValue(42), 42);
  assertEquals(limitValue(-42), -42);
  assertAlmostEquals(limitValue(0.001), 0.001, 1e-12);
});

Deno.test("limitValue - very small values pass through", () => {
  assertAlmostEquals(limitValue(1e-15), 1e-15, 1e-20);
  assertAlmostEquals(limitValue(-1e-15), -1e-15, 1e-20);
});

Deno.test("limitValue - clamps large positive values to 1e12", () => {
  assertEquals(limitValue(1e13), 1e12);
  assertEquals(limitValue(1e20), 1e12);
});

Deno.test("limitValue - clamps large negative values to -1e12", () => {
  assertEquals(limitValue(-1e13), -1e12);
  assertEquals(limitValue(-1e20), -1e12);
});

Deno.test("limitValue - returns 0 for NaN", () => {
  assertEquals(limitValue(NaN), 0);
});

Deno.test("limitValue - clamps Infinity to 1e12", () => {
  assertEquals(limitValue(Infinity), 1e12);
});

Deno.test("limitValue - clamps -Infinity to -1e12", () => {
  assertEquals(limitValue(-Infinity), -1e12);
});

Deno.test("limitValue - boundary value 1e12 passes through", () => {
  assertAlmostEquals(limitValue(1e12), 1e12, 1);
  assertAlmostEquals(limitValue(-1e12), -1e12, 1);
});

Deno.test("limitValue - just over boundary is clamped", () => {
  assertEquals(limitValue(1e12 + 1), 1e12);
  assertEquals(limitValue(-1e12 - 1), -1e12);
});

Deno.test("limitValue - converts computed NaN values to 0", () => {
  assertEquals(limitValue(0 / 0), 0);
  assertEquals(limitValue(Infinity - Infinity), 0);
  assertEquals(limitValue(Infinity * 0), 0);
});

Deno.test("limitValue - handles negative zero", () => {
  assertEquals(limitValue(-0), 0);
});
