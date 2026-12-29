/**
 * The candidates that made a creature better, one small file each, so that
 * later runs can try them on the creature of the day.
 *
 * The cache itself is in Rust: `neat-ai/src/discovery/success_cache.rs`. A file
 * that cannot be read or is damaged stops every call here, with its path.
 *
 * Delete the cache folder when the dataset changes a lot.
 *
 * @module SuccessCache
 */

import type { Creature } from "@creature";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { attemptFields } from "@discovery/DiscoveryCacheRequest.ts";
import type { DiscoveryWireRequest } from "@discovery/DiscoveryWireFormat.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** What is written down about a success, beside the candidate. */
export interface SuccessMetadata {
  originalScore: number;
  candidateScore: number;
  scoreDelta: number;
  /** The original creature's error, scored again with the candidate's. */
  originalError?: number;
  /** The candidate's error. */
  error: number;
  /** When it was found. Now, when left out. */
  timestamp?: string;
  /** The version of the NEAT-AI-Discovery library that proposed it. */
  discoveryVersion?: string;
}

/** What the file of a success holds. */
export interface SuccessCacheEntry extends SuccessMetadata {
  wireSchemaVersion: number;
  key: string;
  changeType: string;
  description?: string;
  rustRequest?: DiscoveryWireRequest;
  actualCreatureChange?: unknown;
}

/** A neuron that a creature did better without. */
export interface SuccessfulRemovalDetail {
  neuronUuid: string;
  /** By how much the score went up. */
  scoreDelta: number;
  /** The score without the neuron. */
  candidateScore: number;
  /** The score with the neuron. */
  originalScore: number;
  /** When that was found, or "" for an entry that does not say. */
  timestamp: string;
}

/**
 * Remembers that `candidate` helped. An earlier success of the same name stays
 * when it raised the score as much or more. `baseCreature` is the creature it
 * started from.
 */
export function recordSuccessSync(
  cacheDir: string,
  candidate: DiscoveryCandidate,
  metadata: SuccessMetadata,
  baseCreature?: Creature,
): void {
  callNeatAi(
    "discovery.recordSuccess",
    attemptFields(cacheDir, candidate, metadata, baseCreature),
  );
}

/** Every success in the cache, by kind of change and then by key. */
export function listSuccessEntriesSync(cacheDir: string): SuccessCacheEntry[] {
  const { entries } = callNeatAi<{ entries: SuccessCacheEntry[] }>(
    "discovery.listSuccesses",
    { cacheDir },
  );
  return entries;
}

/**
 * Moves a success that no longer helps out of the cache, to the folder
 * `obsolete` beside it. Nothing happens when it is no longer there.
 */
export function archiveSuccessByKeySync(
  cacheDir: string,
  changeType: string,
  key: string,
): void {
  callNeatAi("discovery.archiveSuccess", { cacheDir, changeType, key });
}

/** The neurons whose removal helped, each with its best result. */
export function getSuccessfulRemovalDetails(
  cacheDir: string,
): SuccessfulRemovalDetail[] {
  const { removals } = callNeatAi<{ removals: SuccessfulRemovalDetail[] }>(
    "discovery.successfulRemovals",
    { cacheDir },
  );
  return removals;
}

/** The names of the neurons whose removal helped. */
export function getSuccessfulRemovalNeuronIds(cacheDir: string): Set<string> {
  const removals = getSuccessfulRemovalDetails(cacheDir);
  return new Set(removals.map(({ neuronUuid }) => neuronUuid));
}
