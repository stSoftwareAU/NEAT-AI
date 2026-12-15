/**
 * Configuration tests for `createBackPropagationConfig`, the TypeScript
 * function that turns `trainDir` options into the request the Rust trainer
 * reads. This TypeScript code stays in NEAT-AI, so these tests stay here.
 *
 * History (Issue #4241): deleted with the TypeScript trainer in 65b1766,
 * restored under `test/restored-backprop/` (#4275), and moved back here when
 * the rest of that folder moved into NEAT-AI-Backpropagation's
 * `tests/restored_backprop/` (NEAT-AI-Backpropagation #243). The
 * warm-restart schedule tests that called the old TypeScript
 * `calculateLearningRate` live in NEAT-AI-Backpropagation's
 * `tests/learning_rate_schedule.rs`; the `warmRestartPeriod` option they
 * covered is refused since #4259.
 */
import { assertAlmostEquals, assertEquals } from "@std/assert";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";

Deno.test("LearningRateScheduling - default learning rate is 0.01", () => {
  const config = createBackPropagationConfig();
  assertAlmostEquals(config.learningRate, 0.01, 1e-9);
});

Deno.test("LearningRateScheduling - default is consistent across calls", () => {
  for (let i = 0; i < 10; i++) {
    assertAlmostEquals(createBackPropagationConfig().learningRate, 0.01, 1e-9);
  }
});

Deno.test("LearningRateScheduling - explicit learningRate still respected", () => {
  const config = createBackPropagationConfig({ learningRate: 0.05 });
  assertAlmostEquals(config.learningRate, 0.05, 1e-9);
});

Deno.test("LearningRateScheduling - warm_restart is a valid strategy", () => {
  const config = createBackPropagationConfig({
    learningRateStrategy: "warm_restart",
    initialLearningRate: 0.1,
    learningRateDecay: 0.9,
  });
  assertEquals(config.learningRateStrategy, "warm_restart");
});

Deno.test("LearningRateScheduling - warm_restart included in random strategy pool", () => {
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

Deno.test("LearningRateScheduling - explicit strategy overrides default", () => {
  for (
    const strategy of ["fixed", "decay", "adaptive", "warm_restart"] as const
  ) {
    const config = createBackPropagationConfig({
      learningRateStrategy: strategy,
    });
    assertEquals(config.learningRateStrategy, strategy);
  }
});
