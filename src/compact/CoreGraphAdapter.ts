/** UUID transport and runtime hydration for narrow canonical Rust operations. */
import { addTags } from "@stsoftware/tags/mod";
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Synapse } from "@architecture/Synapse.ts";
import { compareSynapses } from "@architecture/SynapseKey.ts";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  coreCompactCreature,
  type CoreCompactRequest,
  type CoreCompactSuccess,
} from "@wasm/WasmCompactCreature.ts";

/** Legacy integer-only exports acquire transport UUIDs at the boundary. */
export function runCoreGraphOperation(
  source: CreatureExport,
  options: Omit<CoreCompactRequest, "creature">,
): CoreCompactSuccess {
  const wire = structuredClone(source);
  normaliseCreatureExport(wire);
  const ids = new Map<number, string>();
  for (let i = 0; i < wire.input; i++) ids.set(i, `input-${i}`);
  let output = 0;
  wire.neurons = wire.neurons.map((neuron) => {
    neuron.uuid ??= neuron.type === "output"
      ? `output-${output}`
      : `legacy-neuron-${neuron.id}`;
    if (neuron.type === "output") output++;
    ids.set(neuron.id!, neuron.uuid);
    const { id: _id, ...transport } = neuron;
    return transport;
  });
  for (const synapse of wire.synapses) {
    synapse.fromUUID ??= ids.get(synapse.fromId!);
    synapse.toUUID ??= ids.get(synapse.toId!);
    delete synapse.fromId;
    delete synapse.toId;
  }
  const result = coreCompactCreature({ ...options, creature: wire });
  if (!result.ok) {
    throw new TopologyError(
      `Core ${options.mode} refused: ${result.reason}`,
      "INVALID_STATE",
    );
  }
  const reverse = new Map([...ids].map(([id, uuid]) => [uuid, id]));
  result.creature.neurons = result.creature.neurons.map((neuron) => ({
    ...neuron,
    id: reverse.get(neuron.uuid!),
  }));
  for (const synapse of result.creature.synapses) {
    synapse.fromId = reverse.get(synapse.fromUUID!);
    synapse.toId = reverse.get(synapse.toUUID!);
  }
  return result;
}

/** Apply returned topology without invoking load-time repair a second time. */
export function applyCoreGraph(
  creature: Creature,
  result: CreatureExport,
): void {
  const existing = new Map(
    creature.neurons.slice(creature.input).map((n) => [neuronUuid(n), n]),
  );
  const neurons = [...creature.neurons.slice(0, creature.input)];
  for (const wire of result.neurons) {
    const neuron = existing.get(wire.uuid!);
    if (!neuron) {
      throw new TopologyError(
        "Core returned an unknown neuron",
        "INVALID_STATE",
      );
    }
    neuron.type = wire.type;
    neuron.bias = wire.bias;
    neuron.setSquash(wire.squash);
    neuron.tags = undefined;
    if (wire.tags) addTags(neuron, wire);
    neuron.frozen = wire.frozen ?? false;
    neurons.push(neuron);
  }
  const indices = new Map<string, number>();
  neurons.forEach((neuron, index) => {
    neuron.index = index;
    indices.set(
      index < creature.input ? `input-${index}` : neuronUuid(neuron),
      index,
    );
  });
  creature.neurons = neurons;
  creature.synapses = result.synapses.map((wire) => {
    const synapse = new Synapse(
      indices.get(wire.fromUUID!)!,
      indices.get(wire.toUUID!)!,
      wire.weight,
      wire.type,
    );
    synapse.tags = wire.tags;
    synapse.frozen = wire.frozen ?? false;
    return synapse;
  }).sort(compareSynapses);
  delete creature.uuid;
  creature.clearCache();
}
