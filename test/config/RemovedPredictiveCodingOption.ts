/**
 * Predictive coding was removed from NEAT-AI. NEAT-AI does not reject unknown
 * option keys, so a caller still passing `predictiveCoding` would otherwise
 * have it ignored without a word. It is refused instead, whatever its value.
 */

import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

for (
  const value of [{ enabled: true }, { enabled: false }, {}, true, null]
) {
  Deno.test(`createNeatConfig refuses predictiveCoding: ${JSON.stringify(value)}`, () => {
    const error = assertThrows(
      () =>
        createNeatConfig(
          { predictiveCoding: value } as unknown as NeatOptionsInput,
        ),
      ConfigurationError,
      "predictive coding was removed",
    );
    assert(error.reason === "REMOVED_OPTION");
  });
}

Deno.test("createNeatConfig accepts options without predictiveCoding", () => {
  createNeatConfig({});
});
