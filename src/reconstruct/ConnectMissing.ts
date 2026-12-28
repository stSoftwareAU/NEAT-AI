import { Creature } from "../../mod.ts";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import type { SynapseExport } from "@architecture/SynapseInterfaces.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { validateOrDiagnose } from "@utils/Diagnostics.ts";

/**
 * Connects missing neurons in the creature's brain by adding connections
 * from unconnected input neurons to random neurons in the network.
 *
 * This function identifies input neurons that have no outgoing connections
 * and creates new connections with small random weights to ensure all
 * inputs are utilized in the network.
 *
 * @param creature - The creature instance to modify
 * @returns The modified creature with missing connections added
 */
export function randomConnectMissing(creature: Creature): Creature {
  const exported = creature.exportJSON();
  normaliseCreatureExport(exported);
  const inputMissing = new Set<number>();
  for (let i = 0; i < exported.input; i++) {
    inputMissing.add(i);
  }
  exported.synapses.forEach((synapse: SynapseExport) => {
    if (synapse.fromId! >= 0 && synapse.fromId! < exported.input) {
      inputMissing.delete(synapse.fromId!);
    }
  });

  if (inputMissing.size === 0) return creature;

  const tmpCreature = Creature.fromJSON(exported);
  const planned = [...inputMissing].map((missing) => ({
    operator: "ADD_CONN" as const,
    focus: [missing],
  }));
  takeMutationTurn(tmpCreature, planned, { structuralWeightScale: 0.1 });

  validateOrDiagnose(
    tmpCreature,
    "connectMissing",
    tmpCreature.forwardOnly ? { forwardOnly: true } : undefined,
  );

  return tmpCreature;
}
