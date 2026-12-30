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
