/**
 * The `customCost` option (a caller-supplied TypeScript cost module) was
 * removed from NEAT-AI: GRQ, its only consumer, now scores and trains with a
 * built-in `costName` plus `outputWeights`, both computed in Rust. NEAT-AI does
 * not reject unknown option keys, so a caller still passing `customCost` would
 * otherwise be scored with the default MSE without a word. It is refused
 * instead, whatever its value.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";

const VALUES = [
  { filePath: "./MyCost.ts" },
  { filePath: "" },
  {},
  null,
  undefined,
];

for (const value of VALUES) {
  Deno.test(`createNeatConfig refuses customCost: ${JSON.stringify(value)}`, () => {
    const error = assertThrows(
      () =>
        createNeatConfig(
          { customCost: value } as unknown as NeatOptionsInput,
        ),
      ConfigurationError,
      "customCost: the caller-supplied cost module was removed",
    );
    assertEquals(error.reason, "REMOVED_OPTION");
  });
}

Deno.test("createNeatConfig refuses customCost even beside a built-in costName and outputWeights", () => {
  const error = assertThrows(
    () =>
      createNeatConfig(
        {
          costName: "MSE",
          outputWeights: [1, 2],
          customCost: { filePath: "./MyCost.ts" },
        } as unknown as NeatOptionsInput,
      ),
    ConfigurationError,
    "use a built-in costName",
  );
  assertEquals(error.reason, "REMOVED_OPTION");
});

Deno.test("createNeatConfig without customCost carries no customCost key", () => {
  const config = createNeatConfig({}) as unknown as Record<string, unknown>;
  assert(!("customCost" in config));
  assertEquals(config.costName, "MSE");
});
