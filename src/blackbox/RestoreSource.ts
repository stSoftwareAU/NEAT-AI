import { Creature } from "../../mod.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import { markLiveNeuronHandle } from "@architecture/NeuronId.ts";
import { exportCoreGraph, toCoreWire } from "@compact/CoreGraphAdapter.ts";
import { convertMemeticToIntIds } from "@creature/CreatureSerialization.ts";
import { convertMemeticExportToWireJson } from "@creature/MemeticWireExport.ts";
import { coreRestoreMemetic } from "@wasm/WasmMemetic.ts";

/** Whether every neuron that `memetic` itself speaks of has a name in `names`. */
function isNamed(
  // A record read from a file may lack either.
  { biases = {}, weights = {} }: MemeticInterface,
  names: ReadonlyMap<number, string>,
): boolean {
  const ids = Object.keys(biases).concat(Object.keys(weights)).map(Number);
  for (const fromId in weights) {
    for (const { toId } of weights[fromId]) ids.push(toId);
  }
  return ids.every((id) => names.has(id));
}

/**
 * Restores a creature from its memetic source data.
 *
 * NEAT-AI-core gives a copy of the creature the biases and weights that its
 * memetic record holds (Issue #4490). A synapse the record names and the
 * creature has lost comes back. The copy keeps the record, without what it says
 * of neurons the creature does not have.
 *
 * @param creature - The creature to restore from memetic data. It stays as it is.
 * @returns The restored creature, or undefined when there is no record, or it
 *   has no score, or names a neuron the creature does not have, or one of
 *   several synapses between the same two neurons
 *
 * @example
 * ```ts
 * const restoredCreature = restoreSource(creature);
 * if (restoredCreature) {
 *   getLogger().info("Creature restored from memetic data");
 * }
 * ```
 */
export function restoreSource(creature: Creature): Creature | undefined {
  const { memetic, score } = creature;
  // Nothing is tuned beside a creature without a score. A file has one of
  // -Infinity as null, and an old record can lack it.
  if (!memetic || !Number.isFinite(memetic.score)) return;

  const source = exportCoreGraph(creature);
  delete source.memetic;
  const { wire, uuids, ids, fromWire } = toCoreWire(source);
  // Going to the wire drops an id that no neuron has, so core would not see it.
  if (!isNamed(memetic, uuids)) return;

  const restored = coreRestoreMemetic({
    creature: wire,
    score,
    record: convertMemeticExportToWireJson(creature, memetic, uuids),
  });
  if (!restored) return;

  const { memetic: record, ...graph } = fromWire(restored);
  graph.neurons.forEach(markLiveNeuronHandle);
  const whole = Creature.fromJSON(graph);
  whole.memetic = convertMemeticToIntIds(record as MemeticWireData, ids)
    .memetic as MemeticInterface;
  whole.score = memetic.score;
  return whole;
}
