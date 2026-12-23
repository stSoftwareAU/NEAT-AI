/** Creature lifecycle adapters over the canonical Rust compaction engine. */
import { addTag, removeTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import type { CompactVariants } from "@compact/CompactVariants.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import {
  coreCompactCreature,
  type CoreCompactRefusal,
  type CoreCompactRequest,
  type CoreCompactSuccess,
  coreCompactVariants,
  type CoreCompactVariantsRequest,
  type CoreCompactVariantsSuccess,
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
function candidate(
  request: Pick<CoreCompactRequest, "creature">,
  result: CoreCompactSuccess | CoreCompactRefusal,
): Creature | undefined {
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
/**
 * The main-thread half of a variants compaction that comes before the core call:
 * the request, which may be sent to a worker isolate (Issue #4316).
 */
export function compactVariantsRequest(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): CoreCompactVariantsRequest {
  const request = requestFor(creature, feedbackLoop, mcmcTemperature);
  return {
    ...request,
    mode: "variants",
    frozenSynapses: request.creature.synapses.filter((synapse) =>
      synapse.frozen
    ).map((synapse) => ({
      fromUUID: synapse.fromUUID!,
      toUUID: synapse.toUUID!,
      type: synapse.type,
    })),
  };
}

/**
 * The half after the core call: turns core's answer to `request` into
 * Creatures. Tags the answer's creatures in place, so use an answer once.
 */
export function compactVariantsFromAnswer(
  request: CoreCompactVariantsRequest,
  answer: CoreCompactVariantsSuccess | CoreCompactRefusal,
): CompactVariants {
  if (!answer.ok) return {};
  const safe = candidate(request, answer.safe);
  if (!safe) return {};
  return { safe, aggressive: candidate(request, answer.aggressive) ?? safe };
}

export function compactCreatureVariants(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): CompactVariants {
  const request = compactVariantsRequest(
    creature,
    feedbackLoop,
    mcmcTemperature,
  );
  return compactVariantsFromAnswer(request, coreCompactVariants(request));
}
export function compactCreature(
  creature: Creature,
  feedbackLoop: boolean,
  mcmcTemperature?: number,
): Creature | undefined {
  const request = requestFor(creature, feedbackLoop, mcmcTemperature);
  return candidate(request, coreCompactCreature(request));
}
