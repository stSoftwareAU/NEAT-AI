/**
 * Two limits of discovery's replay had no effect, because replay does not try
 * changes in pairs or triples. They are refused, so that nobody believes that
 * they do something (Issue #4592).
 */

import { assert, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

const REMOVED = [
  ["discoveryReplayMaxPairwise", "does not try pairs"],
  ["discoveryReplayMaxTriples", "does not try triples"],
] as const;

for (const [option, message] of REMOVED) {
  Deno.test(`createNeatConfig refuses ${option}`, () => {
    for (const value of [0, 10, null]) {
      const error = assertThrows(
        () => createNeatConfig({ [option]: value } as NeatOptionsInput),
        ConfigurationError,
        message,
      );
      assert(error.reason === "REMOVED_OPTION");
    }
  });
}
