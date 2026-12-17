/**
 * `warmRestartPeriod` and `biasWeightCoordinationFactor` are refused
 * (Issue #4241). Only the TypeScript trainer read them, and it went in #4240;
 * the Rust trainer has no such settings. NEAT-AI does not reject unknown option
 * keys, so a caller still setting one would have it ignored without a word.
 *
 * Issue #4240 removed the rest of the options the Rust trainer never read
 * (`generations`, `trainingMutationRate`, the bias and weight limits and
 * disables, `batchSize`, `initialLearningRate`, L1/L2 decay and `log`); they
 * are refused the same way.
 */

import { assert, assertThrows } from "@std/assert";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import type { BackPropagationOptions } from "@propagate/BackPropagation.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

const CASES: [string, unknown, string][] = [
  ["warmRestartPeriod", 10, "warm-restart cycle is fixed"],
  ["warmRestartPeriod", 2, "warm-restart cycle is fixed"],
  ["biasWeightCoordinationFactor", 0.2, "no bias-weight coordination step"],
  ["biasWeightCoordinationFactor", 1, "no bias-weight coordination step"],
  ["generations", 3, "no generational dampening"],
  ["trainingMutationRate", 0.5, "no training mutation step"],
  ["limitBiasScale", 500, "no bias magnitude limit"],
  ["limitWeightScale", 5000, "no weight magnitude limit"],
  ["disableBiasAdjustment", true, "always adjusts biases"],
  ["disableWeightAdjustment", false, "always adjusts weights"],
  ["batchSize", 32, "no mini-batch size"],
  ["initialLearningRate", 0.1, "starts every learning-rate strategy"],
  ["l1WeightDecay", 0.01, "no L1 or L2 regularisation"],
  ["l2WeightDecay", 0.01, "no L1 or L2 regularisation"],
  ["l1BiasDecay", 0.01, "no L1 or L2 regularisation"],
  ["l2BiasDecay", 0.01, "no L1 or L2 regularisation"],
  ["log", 1, "does not log per iteration"],
];

for (const [option, value, why] of CASES) {
  Deno.test(`createBackPropagationConfig refuses ${option}: ${value}`, () => {
    const error = assertThrows(
      () =>
        createBackPropagationConfig(
          { [option]: value } as unknown as BackPropagationOptions,
        ),
      ConfigurationError,
      why,
    );
    assert(error.reason === "REMOVED_OPTION");
    assert(error.message.startsWith(`${option}:`));
  });
}

Deno.test("createBackPropagationConfig ignores the removed options when undefined", () => {
  createBackPropagationConfig(
    {
      warmRestartPeriod: undefined,
      biasWeightCoordinationFactor: undefined,
    } as unknown as BackPropagationOptions,
  );
});

Deno.test("createBackPropagationConfig no longer carries the removed options", () => {
  const config = createBackPropagationConfig() as Record<string, unknown>;
  for (const [option] of CASES) {
    assert(!(option in config), `${option} must not appear on the config`);
  }
});
