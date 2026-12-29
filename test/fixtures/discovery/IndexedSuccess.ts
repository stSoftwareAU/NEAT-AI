import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { subnetworkIndex } from "@discovery/SubnetworkHashIndex.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { makeBaseCreature } from "../SimpleCreatures.ts";

/**
 * Records a success, which files it in this worker's subnetwork index as well.
 * Returns its key and the creature it was found on.
 */
export function recordIndexedSuccess(): { key: string; base: Creature } {
  const base = makeBaseCreature();
  const creature = exportJSON(base);
  const cacheDir = Deno.makeTempDirSync({ prefix: "neat-ai-indexed-" });
  try {
    const { key } = callNeatAi<{ key: string }>("discovery.recordSuccess", {
      cacheDir,
      creature,
      base: creature,
      change: {
        type: "change-squash",
        squashCandidate: {
          neuronUuid: "hidden-1",
          previousSquash: "IDENTITY",
          squash: "TANH",
          expectedCreatureScoreGain: 0.1,
          improvedError: 0.05,
          currentError: 0.1,
        },
      },
      metadata: {
        originalScore: 0.1,
        candidateScore: 0.2,
        scoreDelta: 0.1,
        error: 0.05,
      },
      ...subnetworkIndex(),
    });
    return { key, base };
  } finally {
    Deno.removeSync(cacheDir, { recursive: true });
  }
}
