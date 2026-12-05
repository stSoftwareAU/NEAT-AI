/** UUID transport and runtime hydration for narrow canonical Rust operations. */
import { addTags } from "@stsoftware/tags/mod";
import { assertNeuronRuntimeIndex } from "@architecture/CreatureValidate.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Synapse } from "@architecture/Synapse.ts";
import { compareSynapses } from "@architecture/SynapseKey.ts";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  coreCompactCreature,
  type CoreCompactRequest,
  type CoreCompactSuccess,
} from "@wasm/WasmCompactCreature.ts";

/** Preserve host-only failure identity before serialisation loses index caches. */
export function exportCoreGraph(creature: Creature): CreatureExport {
  creature.neurons.forEach(assertNeuronRuntimeIndex);
  return new CreatureExportBuilder(creature).build(true);
}

/** Legacy integer-only exports acquire transport UUIDs at the boundary. */
export function runCoreGraphOperation(
  source: CreatureExport,
  options: Omit<CoreCompactRequest, "creature">,
  selectedNeuronId?: number,
): CoreCompactSuccess {
  const wire = structuredClone(source);
  normaliseCreatureExport(wire);
  const ids = new Map<number, string>();
  const originalUUIDs = new Map<number, string>();
  const used = new Set<string>();
  for (let i = 0; i < wire.input; i++) {
    ids.set(i, `input-${i}`);
    originalUUIDs.set(i, `input-${i}`);
    used.add(`input-${i}`);
  }
  const outputUUIDs = new Set(
    wire.neurons.filter((n) => n.type === "output")
      .map((n, index) => n.uuid ?? `output-${index}`),
  );
  const occupied = new Set([...used, ...wire.neurons.map((n) => n.uuid)]);
  let alias = 0;
  let output = 0;
  wire.neurons = wire.neurons.map((neuron) => {
    neuron.uuid ??= neuron.type === "output"
      ? `output-${output}`
      : `legacy-neuron-${neuron.id}`;
    if (neuron.type === "output") output++;
    originalUUIDs.set(neuron.id!, neuron.uuid);
    let uuid = neuron.uuid;
    // In-flight repairs can contain a hidden UUID such as output-0. Runtime
    // handles still distinguish those neurons; request-local aliases preserve
    // that identity without asking core to merge or repair ambiguous labels.
    if (used.has(uuid) || (neuron.type !== "output" && outputUUIDs.has(uuid))) {
      do {
        uuid = `__core_transport_${alias++}`;
      } while (occupied.has(uuid));
    }
    used.add(uuid);
    occupied.add(uuid);
    ids.set(neuron.id!, uuid);
    const { id: _id, ...transport } = neuron;
    return { ...transport, uuid };
  });
  for (const synapse of wire.synapses) {
    synapse.fromUUID = ids.get(synapse.fromId!) ?? synapse.fromUUID;
    synapse.toUUID = ids.get(synapse.toId!) ?? synapse.toUUID;
    delete synapse.fromId;
    delete synapse.toId;
  }
  const request = { ...options, creature: wire };
  if (selectedNeuronId !== undefined) {
    request.neuronUUID = ids.get(selectedNeuronId);
  }
  const result = coreCompactCreature(request);
  if (!result.ok) {
    throw new TopologyError(
      `Core ${options.mode} refused: ${result.reason}: ${result.message}`,
      "INVALID_STATE",
    );
  }
  const reverse = new Map([...ids].map(([id, uuid]) => [uuid, id]));
  result.creature.neurons = result.creature.neurons.map((neuron) => {
    const id = reverse.get(neuron.uuid!);
    return { ...neuron, id, uuid: originalUUIDs.get(id!) ?? neuron.uuid };
  });
  for (const synapse of result.creature.synapses) {
    synapse.fromId = reverse.get(synapse.fromUUID!);
    synapse.toId = reverse.get(synapse.toUUID!);
    synapse.fromUUID = originalUUIDs.get(synapse.fromId!) ?? synapse.fromUUID;
    synapse.toUUID = originalUUIDs.get(synapse.toId!) ?? synapse.toUUID;
  }
  return result;
}

/** Apply returned topology without invoking load-time repair a second time. */
export function applyCoreGraph(
  creature: Creature,
  result: CreatureExport,
): void {
  const existing = new Map(
    creature.neurons.slice(creature.input).map((n) => [n.id, n]),
  );
  const neurons = [...creature.neurons.slice(0, creature.input)];
  for (const wire of result.neurons) {
    const neuron = existing.get(wire.id!);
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
  const indices = new Map<number, number>();
  neurons.forEach((neuron, index) => {
    neuron.index = index;
    indices.set(neuron.id, index);
  });
  creature.neurons = neurons;
  creature.synapses = result.synapses.map((wire) => {
    const synapse = new Synapse(
      indices.get(wire.fromId!)!,
      indices.get(wire.toId!)!,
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
