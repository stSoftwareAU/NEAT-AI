/**
 * A recorded success is found again on a neuron that is wired up alike (Issue
 * #2531). How the index works is tested in Rust: `neat-ai/tests/success_cache.rs`.
 */

import { assertEquals } from "@std/assert";
import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import {
  clearSubnetworkIndex,
  configureSubnetworkIndex,
  subnetworkIndex,
  subnetworkIndexCount,
} from "@discovery/SubnetworkHashIndex.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { recordIndexedSuccess } from "../fixtures/discovery/IndexedSuccess.ts";

/** What the index of this worker knows about the neurons of `creature`. */
function indexedKeys(creature: Creature): string[] {
  return callNeatAi<{ keys: string[] }>("discovery.indexedKeys", {
    creature: exportJSON(creature),
    ...subnetworkIndex(),
  }).keys;
}

Deno.test("a recorded success is in the index until it is cleared", () => {
  configureSubnetworkIndex(50_000);
  try {
    const { key, base } = recordIndexedSuccess();
    assertEquals(subnetworkIndexCount(), 1);
    assertEquals(indexedKeys(base), [key]);

    clearSubnetworkIndex();
    assertEquals(subnetworkIndexCount(), 0);
    assertEquals(indexedKeys(base), []);
  } finally {
    closeNeatAiLibrary();
  }
});

Deno.test("an index of size 0 stays empty", () => {
  configureSubnetworkIndex(0);
  try {
    const { base } = recordIndexedSuccess();
    assertEquals(subnetworkIndexCount(), 0);
    assertEquals(indexedKeys(base), []);
  } finally {
    configureSubnetworkIndex(50_000);
    closeNeatAiLibrary();
  }
});
