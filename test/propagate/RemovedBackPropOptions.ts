/**
 * `warmRestartPeriod` and `biasWeightCoordinationFactor` are refused
 * (Issue #4241). Only the TypeScript trainer read them, and it went in #4240;
 * the Rust trainer has no such settings. NEAT-AI does not reject unknown option
 * keys, so a caller still setting one would have it ignored without a word.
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
  assert(!("warmRestartPeriod" in config));
  assert(!("biasWeightCoordinationFactor" in config));
});
