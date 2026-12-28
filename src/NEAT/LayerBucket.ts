import type { Creature } from "@creature";
import { coreLayerBucket } from "@wasm/WasmTrainingSupport.ts";

/**
 * How deep a neuron is, in three steps. There are no more, so that each has
 * enough neurons to learn from.
 */
export type LayerBucket = "input-adjacent" | "mid" | "output-adjacent";

/**
 * Bucket the neuron at `neuronIndex` by its depth within `creature`. The squash
 * tracker and the mutation telemetry (Issue #3971) both use this.
 *
 * An output is `output-adjacent`, and so is the deepest hidden layer. Depth 1 and
 * above is `input-adjacent`. Core owns the rule.
 *
 * Each call works out every depth, so call it per mutation, never per synapse.
 */
export function computeLayerBucket(
  creature: Creature,
  neuronIndex: number,
): LayerBucket {
  return coreLayerBucket(creature, neuronIndex);
}
