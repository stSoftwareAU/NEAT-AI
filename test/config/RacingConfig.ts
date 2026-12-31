/** The options of a race between creatures (Issue #3928). */
import { assertEquals, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { RacingConfig } from "@config/RacingConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

const resolve = (racing?: RacingConfig) => createNeatConfig({ racing }).racing;

Deno.test("a race is off, and careful, unless asked otherwise", () => {
  assertEquals(resolve(), {
    enabled: false,
    minCorpusFraction: 0.2,
    confidence: 0.01,
    errorRange: 1,
  });
});

Deno.test("an option of a race that is out of range is refused", () => {
  for (
    const racing of [
      { minCorpusFraction: 0 },
      { minCorpusFraction: 1.5 },
      { confidence: 0 },
      { confidence: 1 },
      { errorRange: 0 },
    ]
  ) {
    const [name] = Object.keys(racing);
    assertThrows(() => resolve(racing), ConfigurationError, name);
  }
});
