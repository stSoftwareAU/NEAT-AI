/**
 * A recorded success is found again on a neuron that is wired up alike (Issue
 * #2531). How the index works is tested in Rust: `neat-ai/tests/success_cache.rs`.
 */

import { assertEquals } from "@std/assert";
import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { subnetworkIndex } from "@discovery/SubnetworkHashIndex.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { recordIndexedSuccess } from "../fixtures/discovery/IndexedSuccess.ts";

/** What the index of this worker knows about the neurons of `creature`. */
function indexedKeys(creature: Creature): string[] {
  return callNeatAi<{ keys: string[] }>("discovery.indexedKeys", {
    creature: exportJSON(creature),
    ...subnetworkIndex(),
  }).keys;
}

Deno.test("a recorded success is in the index of this worker", () => {
  try {
    const { key, base } = recordIndexedSuccess();
    assertEquals(indexedKeys(base), [key]);
  } finally {
    closeNeatAiLibrary();
  }
});
