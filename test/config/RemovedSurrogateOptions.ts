/**
 * The surrogate experiment (evolution control and offspring pre-selection) was
 * removed from NEAT-AI. NEAT-AI does not reject unknown option keys, so a
 * caller still passing `evolutionControl` or `preSelection` would otherwise
 * have it ignored without a word. Each is refused instead, whatever its value.
 */

import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

for (const option of ["evolutionControl", "preSelection"]) {
  for (const value of [{ strategy: "none" }, { ratio: 1 }, {}, null]) {
    Deno.test(`createNeatConfig refuses ${option}: ${JSON.stringify(value)}`, () => {
      const error = assertThrows(
        () =>
          createNeatConfig(
            { [option]: value } as unknown as NeatOptionsInput,
          ),
        ConfigurationError,
        "surrogate experiment",
      );
      assert(error.reason === "REMOVED_OPTION");
      assert(error.message.startsWith(`${option}:`));
    });
  }
}
