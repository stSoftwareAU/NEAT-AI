/**
 * A recorded success is found again on a neuron that is wired up alike (Issue
 * #2531). How the index works is tested in Rust: `neat-ai/tests/success_cache.rs`.
 */

import { assertEquals } from "@std/assert";
import {
  clearSubnetworkIndex,
  configureSubnetworkIndex,
  indexedCacheKeys,
  subnetworkIndexCount,
} from "@discovery/SubnetworkHashIndex.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { recordIndexedSuccess } from "../fixtures/discovery/IndexedSuccess.ts";

Deno.test("recordSuccessSync files the success in the subnetwork index", () => {
  configureSubnetworkIndex(50_000);
  try {
    const { key, base } = recordIndexedSuccess();
    assertEquals(subnetworkIndexCount(), 1);
    assertEquals(indexedCacheKeys(base), new Set([key]));

    clearSubnetworkIndex();
    assertEquals(subnetworkIndexCount(), 0);
    assertEquals(indexedCacheKeys(base), new Set());
  } finally {
    closeNeatAiLibrary();
  }
});

Deno.test("an index of size 0 stays empty", () => {
  configureSubnetworkIndex(0);
  try {
    const { base } = recordIndexedSuccess();
    assertEquals(subnetworkIndexCount(), 0);
    assertEquals(indexedCacheKeys(base), new Set());
  } finally {
    configureSubnetworkIndex(50_000);
    closeNeatAiLibrary();
  }
});
