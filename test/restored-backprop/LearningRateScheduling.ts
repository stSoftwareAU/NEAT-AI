/**
 * Restored from test/propagate/LearningRateScheduling.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 *
 * Restored here: the configuration tests, which still run against
 * `createBackPropagationConfig` unchanged.
 *
 * Not restored here, each with its reason:
 * - "warm_restart decays then resets", "warm_restart rate stays positive",
 *   "warm_restart uses cosine annealing schedule" and "warm_restart cosine
 *   reaches minimum at end of period" called the TypeScript
 *   `calculateLearningRate`, which no longer exists in NEAT-AI; the schedule
 *   now lives in the Rust trainer, which `trainDir` does not expose. They are
 *   restored as Rust unit tests in NEAT-AI-Backpropagation, at the fixed
 *   period of 10, alongside the fix that makes the Rust schedule match them.
 * - "warm_restart with default period" and "warm_restart period is clamped"
 *   tested the `warmRestartPeriod` option, which was removed and is now
 *   refused (#4259, by decision: port targetError only). Their reset-at-10
 *   check moves to the Rust tests above.
 */
import { assertAlmostEquals, assertEquals } from "@std/assert";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";

Deno.test("restored LearningRateScheduling - default learning rate is 0.01", () => {
  const config = createBackPropagationConfig();
  assertAlmostEquals(config.learningRate, 0.01, 1e-9);
});

Deno.test("restored LearningRateScheduling - default is consistent across calls", () => {
  for (let i = 0; i < 10; i++) {
    assertAlmostEquals(createBackPropagationConfig().learningRate, 0.01, 1e-9);
  }
});

Deno.test("restored LearningRateScheduling - explicit learningRate still respected", () => {
  const config = createBackPropagationConfig({ learningRate: 0.05 });
  assertAlmostEquals(config.learningRate, 0.05, 1e-9);
});

Deno.test("restored LearningRateScheduling - warm_restart is a valid strategy", () => {
  const config = createBackPropagationConfig({
    learningRateStrategy: "warm_restart",
    initialLearningRate: 0.1,
    learningRateDecay: 0.9,
  });
  assertEquals(config.learningRateStrategy, "warm_restart");
});

Deno.test("restored LearningRateScheduling - warm_restart included in random strategy pool", () => {
  const strategies = new Set<string>();
  for (let i = 0; i < 100; i++) {
    strategies.add(createBackPropagationConfig({}).learningRateStrategy);
  }
  assertEquals(
    strategies.has("warm_restart"),
    true,
    `Expected warm_restart in random pool, got: ${[...strategies].join(", ")}`,
  );
});

Deno.test("restored LearningRateScheduling - explicit strategy overrides default", () => {
  for (
    const strategy of ["fixed", "decay", "adaptive", "warm_restart"] as const
  ) {
    const config = createBackPropagationConfig({
      learningRateStrategy: strategy,
    });
    assertEquals(config.learningRateStrategy, strategy);
  }
});
