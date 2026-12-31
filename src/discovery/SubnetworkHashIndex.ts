/**
 * Which cached candidates were about a neuron wired up alike (Issue #2531).
 *
 * The index is in Rust: `neat-ai/src/discovery/subnetwork_index.rs`. Recording
 * a success or failure fills it. Each worker has its own.
 *
 * @module SubnetworkHashIndex
 */

/** The name that the library knows the index of this worker by. */
const index = crypto.randomUUID();

/** Says which index to use, for a call that fills it or looks in it. */
export function subnetworkIndex(): { index: string; indexSize: number } {
  return { index, indexSize: 50_000 };
}
