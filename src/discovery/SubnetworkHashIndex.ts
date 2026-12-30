/**
 * Which cached candidates were about a neuron wired up alike (Issue #2531).
 *
 * The index is in Rust: `neat-ai/src/discovery/subnetwork_index.rs`. Recording
 * a success or failure fills it. Each worker has its own.
 *
 * @module SubnetworkHashIndex
 */

import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** The name that the library knows the index of this worker by. */
const index = crypto.randomUUID();
let limit = 50_000;
/** An evolution without discovery has no index and needs no library. */
let isFilled = false;

/** Says which index to use, for a call that fills it or looks in it. */
export function subnetworkIndex(): { index: string; indexSize: number } {
  isFilled = true;
  return { index, indexSize: limit };
}

/** Empties the index and sets how many entries it may hold. 0 turns it off. */
export function configureSubnetworkIndex(maxEntries: number): void {
  clearSubnetworkIndex();
  limit = Math.max(0, Math.floor(maxEntries));
}

/** Empties the index. */
export function clearSubnetworkIndex(): void {
  if (!isFilled) return;
  callNeatAi("discovery.clearIndex", { index });
  isFilled = false;
}

/** How many entries the index holds. */
export function subnetworkIndexCount(): number {
  if (!isFilled) return 0;
  return callNeatAi<{ count: number }>("discovery.indexCount", { index }).count;
}
