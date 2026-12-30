import { computeAdvantageStats } from "@neat/GroupRelativeAdvantage.ts";
import type { Genus } from "@neat/Genus.ts";

/**
 * Issue #2527: Build a UUID → cohort std map for the M-H acceptance
 * signal in `groupRelative` mode. The std measures variation in
 * **fitness** across the species cohort and is used to normalise the
 * raw cost delta before feeding it to M-H. When the species has fewer
 * than `minCohortSize` finite-scored members, the entry is omitted so
 * the caller's generation-wide fallback std is used.
 *
 * @param genus - The genus containing the population
 * @param minCohortSize - Minimum species size for per-species std
 * @returns A map from creature UUID to species cohort std, plus the
 *   generation-wide fallback std
 */
export function buildCohortStdContext(
  genus: Genus,
  minCohortSize = 4,
): { stdByUuid: Map<string, number>; fallbackStd: number } {
  const stdByUuid = new Map<string, number>();

  // Generation-wide fallback std.
  const generationScores: number[] = [];
  for (const c of genus.population) {
    if (!c.uuid) continue;
    const score = c.score;
    if (score === undefined || score === null || !Number.isFinite(score)) {
      continue;
    }
    generationScores.push(score);
  }
  const fallbackStd = computeAdvantageStats(generationScores).std;

  for (const species of genus.speciesMap.values()) {
    const speciesUuids: string[] = [];
    const speciesScores: number[] = [];
    for (const c of species.creatures) {
      if (!c.uuid) continue;
      const score = c.score;
      if (score === undefined || score === null || !Number.isFinite(score)) {
        continue;
      }
      speciesUuids.push(c.uuid);
      speciesScores.push(score);
    }
    if (speciesScores.length < minCohortSize) continue;
    const std = computeAdvantageStats(speciesScores).std;
    if (!Number.isFinite(std) || std <= 0) continue;
    for (const uuid of speciesUuids) stdByUuid.set(uuid, std);
  }

  return { stdByUuid, fallbackStd };
}
