/**
 * Gives a father his mother's neuron names, so that crossover can pair them.
 * NEAT-AI-core decides which neurons match (Issue #4478).
 */
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { stripNumericIdsFromCreatureExport } from "@creature/CreatureSerialization.ts";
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

/**
 * Synapses as the match reads them. One whose end has no position is left out:
 * loading the father reports it, as a corrupt parent.
 */
function numbered<S extends { weight: number }>(
  synapses: S[],
  ends: (synapse: S) => [number | undefined, number | undefined],
): Float64Array {
  const rows = new Float64Array(synapses.length * 3);
  let length = 0;
  for (const synapse of synapses) {
    const [from, to] = ends(synapse);
    if (from === undefined || to === undefined) continue;
    rows[length++] = from;
    rows[length++] = to;
    rows[length++] = synapse.weight;
  }
  return rows.subarray(0, length);
}

function parentFromExport(
  { input, neurons, synapses }: CreatureExport,
): AlignmentParent {
  const positions = new Map<string | undefined, number>();
  for (let i = 0; i < input; i++) positions.set(`input-${i}`, i);
  neurons.forEach(({ uuid }, i) => positions.set(uuid, input + i));
  return {
    input,
    neurons: neurons.map(({ type, uuid }) => ({ type, uuid })),
    synapses: numbered(
      synapses,
      (s) => [positions.get(s.fromUUID), positions.get(s.toUUID)],
    ),
  };
}

function parentFromCreature(
  { input, neurons, synapses }: Creature,
): AlignmentParent {
  const listed: AlignmentParent["neurons"] = [];
  // An old genome can list fewer inputs than it has.
  const positions = neurons.map((neuron) =>
    neuron.type === "input"
      ? neuron.id
      : input - 1 + listed.push({ type: neuron.type, uuid: neuronUuid(neuron) })
  );
  return {
    input,
    neurons: listed,
    synapses: numbered(synapses, (s) => [positions[s.from], positions[s.to]]),
  };
}

/**
 * The father with each hidden and constant neuron that matches one of the
 * mother's carrying her UUID. Neither parent is changed.
 *
 * @param syntheticAlignmentThreshold - Match by place in the network too when
 *   the parents share a smaller part of their hidden neurons than this.
 */
export function createCompatibleFather(
  mother: CreatureExport,
  father: CreatureExport,
  syntheticAlignmentThreshold: number = DEFAULT_SYNTHETIC_ALIGNMENT_THRESHOLD,
): CreatureExport {
  return rename(
    stripNumericIdsFromCreatureExport(father),
    coreFatherRenames(
      parentFromExport(mother),
      parentFromExport(father),
      syntheticAlignmentThreshold,
    ),
  );
}

/** {@link createCompatibleFather} for two loaded creatures. */
export function createCompatibleFatherFromCreatures(
  mother: Creature,
  father: Creature,
  syntheticAlignmentThreshold: number = DEFAULT_SYNTHETIC_ALIGNMENT_THRESHOLD,
): CreatureExport {
  return rename(
    new CreatureExportBuilder(father).build(false, false),
    coreFatherRenames(
      parentFromCreature(mother),
      parentFromCreature(father),
      syntheticAlignmentThreshold,
    ),
  );
}
