/**
 * Issue #2219: Verify that named constants for backpropagation magic numbers
 * are correctly exported and used as defaults in configuration creation.
 */
import { assertAlmostEquals } from "@std/assert";
import {
  createBackPropagationConfig,
  LEARNING_RATE_DECAY_FACTOR,
} from "@propagate/BackPropagation.ts";

// ---------------------------------------------------------------------------
// Verify constant values match documented defaults
// ---------------------------------------------------------------------------

Deno.test("BackPropConstants - LEARNING_RATE_DECAY_FACTOR is 0.95", () => {
  assertAlmostEquals(LEARNING_RATE_DECAY_FACTOR, 0.95, 1e-10);
});

// ---------------------------------------------------------------------------
// Verify config defaults use the named constants
// ---------------------------------------------------------------------------

Deno.test("BackPropConstants - default learningRateDecay uses LEARNING_RATE_DECAY_FACTOR", () => {
  const config = createBackPropagationConfig();
  assertAlmostEquals(
    config.learningRateDecay,
    LEARNING_RATE_DECAY_FACTOR,
    1e-10,
  );
});
