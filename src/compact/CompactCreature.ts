/** Creature lifecycle adapters over the canonical Rust compaction engine. */
import { addTag, removeTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import type { CompactVariants } from "@compact/CompactVariants.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import {
  coreCompactCreature,
  type CoreCompactRequest,
} from "@wasm/WasmCompactCreature.ts";

function requestFor(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): CoreCompactRequest {
  return {
    creature: exportJSONUnchecked(creature),
    feedbackLoop,
    mode: "safe",
    ...(mcmcTemperature !== undefined && mcmcTemperature > 0
      ? {
        mcmc: {
          temperature: mcmcTemperature,
          draws: Array.from(
            { length: creature.neurons.length },
            () => Math.random(),
          ),
        },
      }
      : {}),
  };
}
function candidate(request: CoreCompactRequest): Creature | undefined {
  const result = coreCompactCreature(request);
  if (!result.ok || result.outcome === "noOp") return undefined;
  addTag(result.creature, "approach", "compact");
  removeTag(result.creature, "approach-logged");
  addTag(
    result.creature,
    "old-neurons",
    String(request.creature.neurons.length - request.creature.output),
  );
  delete result.creature.memetic;
  return Creature.fromJSON(result.creature, false, "compactCreature", {
    throwOnRecurrent: "never",
  });
}
export function compactCreatureVariants(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): CompactVariants {
  const request = requestFor(creature, feedbackLoop, mcmcTemperature);
  const safe = candidate(request);
  if (!safe) return {};
  // Replay the same acceptance draws so aggressive starts from the same safe floor.
  return {
    safe,
    aggressive: candidate({
      ...request,
      mode: "aggressive",
      frozenSynapses: request.creature.synapses.filter((synapse) =>
        synapse.frozen
      )
        .map((synapse) => ({
          fromUUID: synapse.fromUUID!,
          toUUID: synapse.toUUID!,
          type: synapse.type,
        })),
    }) ?? safe,
  };
}
export function compactCreature(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): Creature | undefined {
  return candidate(requestFor(creature, feedbackLoop, mcmcTemperature));
}
