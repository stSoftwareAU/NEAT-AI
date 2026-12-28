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
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { getDiscoveryVersion } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { buildDiscoveryWireRequest } from "@discovery/DiscoveryWireFormat.ts";
import { indexCandidateForCache } from "@discovery/SubnetworkHashIndex.ts";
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

function wireCandidate({ change, creature }: DiscoveryCandidate) {
  return { change, creature: exportJSON(creature) };
}

/** The name `candidate` is filed under, in this cache and the success cache. */
export function buildCacheKey(candidate: DiscoveryCandidate): string {
  const { key } = callNeatAi<{ key: string }>(
    "discovery.cacheKey",
    wireCandidate(candidate),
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
    { cacheDir, ...wireCandidate(candidate) },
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
  const { key, trace } = callNeatAi<{ key: string | null; trace?: string[] }>(
    "discovery.recordFailure",
    {
      cacheDir,
      ...wireCandidate(candidate),
      base: baseCreature && exportJSON(baseCreature),
      metadata,
      discoveryVersion: getDiscoveryVersion(),
      rustRequest: baseCreature &&
        buildDiscoveryWireRequest(baseCreature, candidate),
      trace: Deno.env.get("NEAT_AI_TRACE_PREDICTION") === "1",
    },
  );
  for (const line of trace ?? []) getLogger().info(line);
  if (key === null) return;

  indexCandidateForCache(baseCreature, candidate, {
    source: "failure",
    changeType: candidate.change.type,
    cacheKey: key,
  });
}
