import type { Creature } from "../../mod.ts";
import { coreGeneticCompatibility } from "@wasm/WasmGeneticCompatibility.ts";

/**
 * How alike two creatures are, as NEAT-AI-core measures it (Issue #4477): the
 * share of the smaller one's hidden neurons that the other has too, from 0 to 1.
 *
 * A neuron is shared when both hold its wire `uuid`. The `legacy-neuron-…` name
 * that a neuron from a file older than UUIDs is given never is: two unrelated
 * files can both hold it. Which creature comes first makes no difference, and
 * one without hidden neurons is compatible with any other.
 *
 * @example
 * ```ts
 * const compatibility = geneticCompatibility(father, mother);
 * if (compatibility > 0.5) {
 *   getLogger().info("Creatures are genetically compatible for breeding");
 * }
 * ```
 */
export function geneticCompatibility(
  father: Creature,
  mother: Creature,
): number {
  return coreGeneticCompatibility(
    mother.getHiddenNeuronWireKeys(),
    father.getHiddenNeuronWireKeys(),
  );
}
