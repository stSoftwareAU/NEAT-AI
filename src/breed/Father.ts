/**
 * Gives a father his mother's neuron names, so that crossover can pair them.
 * NEAT-AI-core decides which neurons match (Issue #4478).
 */
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import {
  type AlignmentParent,
  coreFatherRenames,
} from "@wasm/WasmFatherAlignment.ts";

/** Mirrors `NeatArguments.syntheticAlignmentThreshold`. */
const DEFAULT_SYNTHETIC_ALIGNMENT_THRESHOLD = 0.2;

/** Changes `father`, which must be the caller's own copy. */
function rename(
  father: CreatureExport,
  renames: Map<string, string>,
): CreatureExport {
  // Fine-tuning notes name the neurons as they were.
  delete father.memetic;
  if (renames.size === 0) return father;
  for (const neuron of father.neurons) {
    neuron.uuid = renames.get(neuron.uuid!) ?? neuron.uuid;
  }
  for (const synapse of father.synapses) {
    synapse.fromUUID = renames.get(synapse.fromUUID!) ?? synapse.fromUUID;
    synapse.toUUID = renames.get(synapse.toUUID!) ?? synapse.toUUID;
  }
  return father;
}

function asParent(
  { input, neurons, synapses }: Creature,
): AlignmentParent {
  const listed: AlignmentParent["neurons"] = [];
  // An old genome can list fewer inputs than it has.
  const positions = neurons.map((neuron) =>
    neuron.type === "input"
      ? neuron.id
      : input - 1 + listed.push({ type: neuron.type, uuid: neuronUuid(neuron) })
  );
  const rows = new Float64Array(synapses.length * 3);
  let length = 0;
  for (const { from, to, weight } of synapses) {
    // Left out here, and reported as a corrupt parent when the father is loaded.
    if (positions[from] === undefined || positions[to] === undefined) continue;
    rows[length++] = positions[from];
    rows[length++] = positions[to];
    rows[length++] = weight;
  }
  return { input, neurons: listed, synapses: rows.subarray(0, length) };
}

/**
 * The father with each hidden and constant neuron that matches one of the
 * mother's carrying her UUID. Neither parent is changed.
 *
 * @param syntheticAlignmentThreshold - Match by place in the network too when
 *   the parents share a smaller part of their hidden neurons than this.
 */
export function createCompatibleFatherFromCreatures(
  mother: Creature,
  father: Creature,
  syntheticAlignmentThreshold: number = DEFAULT_SYNTHETIC_ALIGNMENT_THRESHOLD,
): CreatureExport {
  return rename(
    new CreatureExportBuilder(father).build(false, false),
    coreFatherRenames(
      asParent(mother),
      asParent(father),
      syntheticAlignmentThreshold,
    ),
  );
}
