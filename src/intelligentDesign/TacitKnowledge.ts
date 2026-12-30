/**
 * Tacit Knowledge management for Intelligent Design.
 *
 * Tacit knowledge says which squash suits a neuron, by the neuron's UUID. The
 * rules are in Rust, in `neat-ai/src/design/`.
 *
 * @module
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { NeuronExport } from "@architecture/NeuronInterfaces.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { longCall } from "@discovery/LongCall.ts";
import { scoringFields } from "@intelligentDesign/ScoringFields.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  callNeatAi,
  callNeatAiAbout,
  callNeatAiAboutAsync,
} from "@utils/NeatAiLibrary.ts";

/**
 * Tacit knowledge is a mapping from neuron UUID to squash function name.
 */
export type TacitKnowledgeMap = Record<string, string>;

/**
 * Creates a modified creature with a neuron's squash function changed. A tag on
 * the neuron says so.
 *
 * @param neuronUuid - The UUID of the neuron to modify
 * @param creatureExport - The creature export to modify, which stays as it is
 * @param nextSquash - The new squash function to apply
 * @returns The modified creature
 * @throws TopologyError when the neuron may not have that squash, or has it
 */
export function makeModifiedCreature(
  neuronUuid: string,
  creatureExport: CreatureExport,
  nextSquash: string,
): Creature {
  const { creatures: [creature] } = callNeatAiAbout(
    "design.giveSquash",
    creatureExport,
    { uuid: neuronUuid, squash: nextSquash },
  );
  return Creature.fromJSON(creature);
}

/**
 * The hidden neurons of a creature, by UUID, with the squash that each has now.
 *
 * @param creatureExport - The creature export to look at
 * @returns Map of neuron UUID to current squash function
 */
export function getValidNeuronSquashes(
  creatureExport: CreatureExport,
): Map<string, string> {
  const squashes = new Map<string, string>();
  for (const { type, uuid, squash } of creatureExport.neurons) {
    if (type === "hidden" && uuid && squash) squashes.set(uuid, squash);
  }
  return squashes;
}

/**
 * Cleans knowledge maps by removing entries for neurons that don't exist
 * in the creature. What the hive does not know of a neuron is added.
 *
 * @param validNeuronUUIDs - Map of valid neuron UUIDs
 * @param localKnowledge - Local knowledge to clean
 * @param hiveKnowledge - Hive knowledge to clean
 * @returns Cleaned knowledge maps
 */
export function cleanKnowledge(
  validNeuronUUIDs: Map<string, string>,
  localKnowledge: TacitKnowledgeMap,
  hiveKnowledge: TacitKnowledgeMap,
): { localKnowledge: TacitKnowledgeMap; hiveKnowledge: TacitKnowledgeMap } {
  const { local, hive, lines } = callNeatAi<{
    local: TacitKnowledgeMap;
    hive: TacitKnowledgeMap;
    lines: { level: "warn"; text: string }[];
  }>("design.cleanKnowledge", {
    neurons: Object.fromEntries(validNeuronUUIDs),
    local: localKnowledge,
    hive: hiveKnowledge,
  });
  for (const { level, text } of lines) getLogger()[level](text);
  return { localKnowledge: local, hiveKnowledge: hive };
}

/**
 * Combines local and hive knowledge with local taking precedence.
 *
 * @param localKnowledge - Local knowledge (takes precedence)
 * @param hiveKnowledge - Hive knowledge
 * @returns Combined knowledge map
 */
export function combineKnowledge(
  localKnowledge: TacitKnowledgeMap,
  hiveKnowledge: TacitKnowledgeMap,
): TacitKnowledgeMap {
  return { ...hiveKnowledge, ...localKnowledge };
}

/**
 * Gets neurons that need to be tested based on combined knowledge.
 *
 * Returns neurons where the combined knowledge suggests a different squash
 * function than currently used. A frozen neuron keeps its squash, so it is not
 * among them, nor is one that has the squash under another name.
 *
 * @param creatureExport - The creature export
 * @param combinedKnowledge - Combined tacit knowledge
 * @returns Array of neurons to test
 */
export function getNeuronsToTest(
  creatureExport: CreatureExport,
  combinedKnowledge: TacitKnowledgeMap,
): NeuronExport[] {
  const { answer: { squashes } } = callNeatAiAbout<
    { squashes: TacitKnowledgeMap }
  >("design.neuronsToTest", creatureExport, { known: combinedKnowledge });
  return creatureExport.neurons.filter(({ uuid }) =>
    uuid && Object.hasOwn(squashes, uuid)
  );
}

/**
 * Applies squash changes from a neuron map to a creature and scores the result.
 * A frozen neuron keeps its squash.
 *
 * @param creatureExport - The original creature export
 * @param neuronSquashMap - Map of neuron UUID to squash info
 * @param dataDir - Directory containing scoring data
 * @param options - Scoring options
 * @returns The final creature export with tags applied
 */
export async function applyNeuronChanges(
  creatureExport: CreatureExport,
  neuronSquashMap: Map<string, { squash: string }>,
  dataDir: string,
  options: NeatOptions,
): Promise<{ creature: CreatureExport; score: number; error: number }> {
  const squashes = Array.from(
    neuronSquashMap,
    ([uuid, { squash }]) => [uuid, squash],
  );
  const change = (run: string) =>
    callNeatAiAboutAsync<{ score: string; error: string }>(
      "design.change",
      creatureExport,
      {
        run,
        ...scoringFields(dataDir, options),
        squashes: Object.fromEntries(squashes),
      },
    );
  const { answer: { score, error }, creatures } = await longCall(change);
  return {
    creature: creatures.next().value!,
    score: Number(score),
    error: Number(error),
  };
}
