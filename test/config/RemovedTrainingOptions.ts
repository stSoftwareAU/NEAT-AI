/**
 * Issue #4240: `trainingBatchSize` and `sparseRatio` were evolve options that
 * the run passed to `trainDir`, where the Rust trainer ignored them. Both are
 * removed. NEAT-AI does not reject unknown option keys, so a caller still
 * passing either is refused rather than left to believe it shaped training.
 */
import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

const REMOVED: [string, unknown, string][] = [
  ["trainingBatchSize", 100, "no mini-batch size option"],
  ["sparseRatio", 0.05, "updates every neuron"],
];

for (const [option, value, why] of REMOVED) {
  Deno.test(`Issue #4240: createNeatConfig refuses ${option}`, () => {
    const error = assertThrows(
      () =>
        createNeatConfig({ [option]: value } as unknown as NeatOptionsInput),
      ConfigurationError,
      why,
    );
    assert(error.reason === "REMOVED_OPTION");
    assert(error.message.startsWith(`${option}:`), error.message);
  });
}

Deno.test("Issue #4240: a resolved NeatConfig carries neither removed option", () => {
  const config = createNeatConfig({}) as unknown as Record<string, unknown>;
  for (const [option] of REMOVED) {
    assert(!(option in config), `${option} must not appear on the config`);
  }
});
