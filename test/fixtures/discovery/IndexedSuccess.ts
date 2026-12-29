import type { Creature } from "@creature";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { buildCacheKey } from "@discovery/FailureCache.ts";
import { recordSuccessSync } from "@discovery/SuccessCache.ts";
import { makeBaseCreature } from "../SimpleCreatures.ts";

/**
 * Records a success, which files it in the shared subnetwork index as well.
 * Returns its key and the creature it was found on.
 */
export function recordIndexedSuccess(): { key: string; base: Creature } {
  const base = makeBaseCreature();
  const neuronUuid = base.exportJSON().neurons.find(({ type }) =>
    type === "hidden"
  )!.uuid!;
  const candidate: DiscoveryCandidate = {
    creature: makeBaseCreature(),
    change: {
      type: "change-squash",
      squashCandidate: {
        neuronUuid,
        previousSquash: "IDENTITY",
        squash: "TANH",
        expectedCreatureScoreGain: 0.1,
        improvedError: 0.05,
        currentError: 0.1,
      },
    },
  };
  const cacheDir = Deno.makeTempDirSync({ prefix: "neat-ai-indexed-" });
  try {
    recordSuccessSync(
      cacheDir,
      candidate,
      { originalScore: 0.1, candidateScore: 0.2, scoreDelta: 0.1, error: 0.05 },
      base,
    );
  } finally {
    Deno.removeSync(cacheDir, { recursive: true });
  }
  return { key: buildCacheKey(candidate), base };
}
