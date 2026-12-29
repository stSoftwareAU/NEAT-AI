import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { assertEquals, assertThrows } from "@std/assert";

/** What each unusable option is refused for. */
const REFUSED: [string, Record<string, unknown>, string][] = [
  ["text that is no number", { threads: "abc" }, "NOT_FINITE"],
  ["an infinite number", { threads: Infinity }, "NOT_FINITE"],
  ["the wrong type", { threads: true }, "INVALID_TYPE"],
  ["a part number", { threads: 3.5 }, "NOT_INTEGER"],
  ["a number out of range", { populationSize: 0 }, "OUT_OF_RANGE"],
  ["a sample rate below 0", { discoverySampleRate: -0.5 }, "OUT_OF_RANGE"],
];

for (const [what, options, reason] of REFUSED) {
  Deno.test(`createNeatConfig throws ConfigurationError for ${what}`, () => {
    const error = assertThrows(
      () => createNeatConfig(options as NeatOptions),
      ConfigurationError,
    );
    assertEquals(error.name, "ConfigurationError");
    assertEquals(error.reason, reason);
  });
}
