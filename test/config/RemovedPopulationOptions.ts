/**
 * Random-immigrant injection and adaptive population sizing were removed from
 * NEAT-AI. NEAT-AI does not reject unknown option keys, so a caller still
 * passing either would otherwise have it ignored without a word. Each is
 * refused instead, whatever its value.
 */

import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

const REMOVED: ReadonlyArray<readonly [string, string]> = [
  ["randomImmigrants", "random-immigrant injection was removed"],
  ["adaptivePopulation", "adaptive population sizing was removed"],
];

for (const [option, message] of REMOVED) {
  for (
    const value of [{ enabled: true }, { enabled: false }, {}, true, null]
  ) {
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

Deno.test("createNeatConfig accepts options without the removed population keys", () => {
  const config = createNeatConfig({ populationSize: 12 }) as unknown as Record<
    string,
    unknown
  >;
  for (const [option] of REMOVED) {
    assert(!(option in config), `${option} must not appear on the config`);
  }
});
