/**
 * The candidates that made a creature no better, one small file each, so that
 * later runs skip them.
 *
 * The cache itself is in Rust: `neat-ai/src/discovery/`. This hands it the
 * candidate and logs what it says.
 *
 * @module FailureCache
 */

import type { Creature } from "@creature";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import {
  attemptFields,
  candidateFields,
} from "@discovery/DiscoveryCacheRequest.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** What is written down about a failure, beside the candidate. */
export interface FailureMetadata {
  originalScore: number;
  candidateScore: number;
  scoreDelta: number;
  error: number;
  /** The original creature's error, scored again with the candidate's. */
  originalError?: number;
}

/** The name `candidate` is filed under, in this cache and the success cache. */
export function buildCacheKey(candidate: DiscoveryCandidate): string {
  const { key } = callNeatAi<{ key: string }>(
    "discovery.cacheKey",
    candidateFields(candidate),
  );
  return key;
}

/**
 * Whether `candidate` failed before.
 *
 * @throws when its file is there but cannot be read or is damaged.
 */
export function isCandidateCachedSync(
  cacheDir: string,
  candidate: DiscoveryCandidate,
): boolean {
  const { cached } = callNeatAi<{ cached: boolean }>(
    "discovery.isFailureCached",
    { cacheDir, ...candidateFields(candidate) },
  );
  return cached;
}

/**
 * Remembers that `candidate` failed. `baseCreature` is the creature it started
 * from. Set `NEAT_AI_TRACE_PREDICTION=1` to log what was expected of it.
 *
 * @throws when the file cannot be written.
 */
export function recordFailureSync(
  cacheDir: string,
  candidate: DiscoveryCandidate,
  metadata: FailureMetadata,
  baseCreature?: Creature,
): void {
  const { trace } = callNeatAi<{ trace?: string[] }>(
    "discovery.recordFailure",
    {
      ...attemptFields(cacheDir, candidate, metadata, baseCreature),
      trace: Deno.env.get("NEAT_AI_TRACE_PREDICTION") === "1",
    },
  );
  for (const line of trace ?? []) getLogger().info(line);
}
