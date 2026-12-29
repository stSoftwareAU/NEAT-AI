/**
 * Which cached candidates were about a neuron wired up alike (Issue #2531).
 *
 * The index is in Rust: `neat-ai/src/discovery/subnetwork_index.rs`. Recording
 * a success or failure fills it. Each worker has its own.
 *
 * @module SubnetworkHashIndex
 */

import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

let limit = 50_000;
/** An evolution without discovery has no index and needs no library. */
let isFilled = false;

/** How many entries the index may hold, for a request that adds one. */
export function subnetworkIndexSize(): number {
  if (!isFilled) {
    // The thread may still hold the index of an isolate that ran on it before.
    callNeatAi("discovery.clearIndex", {});
    isFilled = true;
  }
  return limit;
}

/** Empties the index and sets how many entries it may hold. 0 turns it off. */
export function configureSubnetworkIndex(maxEntries: number): void {
  clearSubnetworkIndex();
  limit = Math.max(0, Math.floor(maxEntries));
}

/** Empties the index. */
export function clearSubnetworkIndex(): void {
  if (!isFilled) return;
  callNeatAi("discovery.clearIndex", {});
  isFilled = false;
}

/** How many entries the index holds. */
export function subnetworkIndexCount(): number {
  if (!isFilled) return 0;
  return callNeatAi<{ count: number }>("discovery.indexCount", {}).count;
}

/** The keys of the candidates about a neuron wired up like one in `creature`. */
export function indexedCacheKeys(creature: Creature): Set<string> {
  if (!isFilled || limit === 0) return new Set();
  const { keys } = callNeatAi<{ keys: string[] }>("discovery.indexedKeys", {
    creature: exportJSON(creature),
  });
  return new Set(keys);
}
