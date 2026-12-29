/**
 * Which discovery candidates to evaluate.
 *
 * The choice itself is in Rust: `neat-ai/src/discovery/candidate_selection.rs`.
 * This tells it what the caches say of each candidate and hands it the random
 * numbers.
 *
 * @module CandidateFiltering
 */

import type { NeatConfig } from "@config/NeatConfig.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { isCandidateCachedSync } from "@discovery/FailureCache.ts";
import { getSuccessfulRemovalNeuronIds } from "@discovery/SuccessCache.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

export interface FilterCandidatesForEvaluationDeps {
  /** Candidates that this failure cache holds are left out. */
  failureCacheDir?: string;
  /** Says whether the failure cache holds a candidate. Tests replace it. */
  isCandidateCached?: (dir: string, candidate: DiscoveryCandidate) => boolean;
  /** Answers a number from 0 up to 1. Called once for each candidate. */
  random?: () => number;
  /** Removals that this success cache holds are tried last. */
  successCacheDir?: string;
  /** The neurons that the success cache holds. Tests replace it. */
  getSuccessfulRemovalIds?: (dir: string) => Set<string>;
  /**
   * Discovery reports a drought: nothing new has helped for a while. With
   * `discoveryFailureCacheBypassOnDrought`, the best of the candidates that
   * failed before are then tried again (Issue #3072).
   */
  droughtEscalationActive?: boolean;
}

/**
 * Chooses which of `candidates` to evaluate on `threadCount` threads.
 *
 * @returns the chosen ones in order, those there was no slot for, and what to
 * log about it.
 * @throws when a cache file cannot be read or is damaged.
 */
export function filterCandidatesForEvaluation(
  candidates: DiscoveryCandidate[],
  threadCount: number,
  config: NeatConfig,
  {
    failureCacheDir,
    isCandidateCached = isCandidateCachedSync,
    random = Math.random,
    successCacheDir,
    getSuccessfulRemovalIds = getSuccessfulRemovalNeuronIds,
    droughtEscalationActive = false,
  }: FilterCandidatesForEvaluationDeps = {},
): {
  filtered: DiscoveryCandidate[];
  skipped: DiscoveryCandidate[];
  lines: string[];
} {
  const { selected, skipped, lines } = callNeatAi<
    { selected: number[]; skipped: number[]; lines: string[] }
  >("discovery.selectCandidates", {
    candidates: candidates.map((candidate) => ({
      change: candidate.change,
      cached: !!failureCacheDir &&
        isCandidateCached(failureCacheDir, candidate),
    })),
    threadCount,
    minimums: config.discoveryMinCandidatesPerCategory,
    retryFailures: droughtEscalationActive &&
      config.discoveryFailureCacheBypassOnDrought,
    successfulRemovals: successCacheDir
      ? [...getSuccessfulRemovalIds(successCacheDir)]
      : undefined,
    draws: candidates.map(() => random()),
  });
  return {
    filtered: selected.map((index) => candidates[index]),
    skipped: skipped.map((index) => candidates[index]),
    lines,
  };
}
