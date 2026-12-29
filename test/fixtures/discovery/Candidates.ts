import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import type { DiscoveryCandidateChange } from "@discovery/DiscoveryCandidates.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** A creature that discovery would try, and what was changed to make it. */
export interface DiscoveryCandidate {
  creature: Creature;
  change: DiscoveryCandidateChange;
}

/** The creatures that a discovery cycle makes of what the search `found`. */
export function buildCandidates(
  creature: Creature,
  found: DiscoverResult,
  options: { singlesOnly?: boolean; failureCacheDir?: string } = {},
): DiscoveryCandidate[] {
  const { candidates } = callNeatAi<{
    candidates: { creature: string; change: DiscoveryCandidateChange }[];
  }>("discovery.buildCandidates", {
    creature: exportJSON(creature),
    seed: seedForElsewhere(),
    discovery: found,
    ...options,
  });
  return candidates.map(({ creature: file, change }) => {
    const changed = Creature.fromJSON(JSON.parse(file));
    CreatureUtil.makeUUID(changed);
    return { creature: changed, change };
  });
}
