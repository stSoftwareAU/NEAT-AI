/**
 * The evaluation archive and the training-gain log were removed from NEAT-AI.
 * NEAT-AI does not reject unknown option keys, so a caller still passing
 * `evaluationArchive` or `trainingGainLog` would otherwise wait for a file that
 * is never written. Each is refused instead, whatever its value.
 */

import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

const REMOVED = [
  ["evaluationArchive", "evaluation archive was removed"],
  ["trainingGainLog", "training-gain log was removed"],
] as const;

for (const [option, message] of REMOVED) {
  for (const value of [{ enabled: true }, { enabled: false }, {}, null]) {
    Deno.test(`createNeatConfig refuses ${option}: ${JSON.stringify(value)}`, () => {
      const error = assertThrows(
        () =>
          createNeatConfig(
            { [option]: value } as unknown as NeatOptionsInput,
          ),
        ConfigurationError,
        message,
      );
      assert(error.reason === "REMOVED_OPTION");
    });
  }
}

Deno.test("createNeatConfig accepts options without the removed recorders", () => {
  const config = createNeatConfig({}) as unknown as Record<string, unknown>;
  assert(!("evaluationArchive" in config));
  assert(!("trainingGainLog" in config));
});
