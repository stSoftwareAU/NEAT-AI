/**
 * Unit tests for the Issue #3974 matched-baseline harness.
 *
 * The harness's own summarising is what the committed evidence is read from,
 * so it is tested like any other code: real inputs, asserted outputs.
 */
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertThrows,
} from "@std/assert";
import {
  assertValidSquashBiasConfig,
  CEILING_SQUASH,
  histogramEntropyBits,
  SQUASH_BIAS_DEFAULTS,
  withSquashBiasDefaults,
} from "./deep_chain_squash_bias.ts";
import { gradientDeadFraction } from "@methods/activations/GradientBlocking.ts";

Deno.test("squash-bias harness - entropy falls as the mix collapses", () => {
  assertEquals(histogramEntropyBits({}), 0);
  assertEquals(histogramEntropyBits({ TANH: 10 }), 0);
  assertAlmostEquals(histogramEntropyBits({ TANH: 5, ReLU: 5 }), 1, 1e-9);
  assert(
    histogramEntropyBits({ TANH: 9, ReLU: 1 }) <
      histogramEntropyBits({ TANH: 5, ReLU: 5 }),
    "a lopsided mix carries less entropy than an even one",
  );
});

Deno.test("squash-bias harness - the ceiling squash is free of dead derivative", () => {
  // The arm bounds what any squash choice could achieve, so its own squash
  // must never be the fault it excludes. `TANH` would be: its derivative
  // underflows to exactly zero past |x| ~ 20, which the run's fan-in of 1,265
  // reaches easily.
  assertEquals(
    gradientDeadFraction(CEILING_SQUASH),
    0,
    `${CEILING_SQUASH} must have no exactly-zero derivative on the grid`,
  );
});

Deno.test("squash-bias harness - the config refuses a meaningless comparison", () => {
  assertEquals(withSquashBiasDefaults({}), SQUASH_BIAS_DEFAULTS);
  assertThrows(
    () => assertValidSquashBiasConfig({ ...SQUASH_BIAS_DEFAULTS, bias: 0 }),
    RangeError,
    "bias",
  );
  assertThrows(
    () =>
      assertValidSquashBiasConfig({ ...SQUASH_BIAS_DEFAULTS, minLength: 1 }),
    RangeError,
    "minLength",
  );
  assertThrows(
    () =>
      assertValidSquashBiasConfig({ ...SQUASH_BIAS_DEFAULTS, mutations: 0 }),
    RangeError,
    "mutations",
  );
});
