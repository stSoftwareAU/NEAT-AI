/** UUID transport and runtime hydration for narrow canonical Rust operations. */
import { addTags } from "@stsoftware/tags/mod";
import { assertNeuronRuntimeIndex } from "@architecture/CreatureValidate.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Neuron } from "@architecture/Neuron.ts";
import { nextNeuronId } from "@architecture/NeuronId.ts";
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

/** A creature as core reads it, and the way back to the ids it came with. */
export interface CoreWire {
  wire: CreatureExport;
  /** The name `wire` gives each neuron, by its runtime id. */
  uuids: ReadonlyMap<number, string>;
  /**
   * The runtime id each name stands for, as far as `fromWire` has met it. The
   * caller can add names that are not in `wire`.
   */
  ids: Map<string, number>;
  /**
   * Puts ids and original UUIDs back on what core made of `wire`. A neuron that
   * has no id is given a new one.
   */
  fromWire(result: CreatureExport): CreatureExport;
}

/**
 * Legacy integer-only exports acquire transport UUIDs at the boundary. `wire`
 * is rewritten in place, so hand over an export nothing else holds.
 */
export function toCoreWire(wire: CreatureExport): CoreWire {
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
  const reverse = new Map([...ids].map(([id, uuid]) => [uuid, id]));
  return {
    wire,
    uuids: ids,
    ids: reverse,
    fromWire: (result) => ({
      ...result,
      neurons: result.neurons.map((neuron) => {
        let id = reverse.get(neuron.uuid!);
        if (id === undefined) {
          id = nextNeuronId();
          reverse.set(neuron.uuid!, id);
        }
        return { ...neuron, id, uuid: originalUUIDs.get(id) ?? neuron.uuid };
      }),
      synapses: result.synapses.map((synapse) => {
        const fromId = reverse.get(synapse.fromUUID!);
        const toId = reverse.get(synapse.toUUID!);
        return {
          ...synapse,
          fromId,
          toId,
          fromUUID: originalUUIDs.get(fromId!) ?? synapse.fromUUID,
          toUUID: originalUUIDs.get(toId!) ?? synapse.toUUID,
        };
      }),
    }),
  };
}

export function runCoreGraphOperation(
  source: CreatureExport,
  options: Omit<CoreCompactRequest, "creature">,
  selectedNeuronId?: number,
): CoreCompactSuccess {
  const { wire, uuids, fromWire } = toCoreWire(
    structuredClone(source),
  );
  const request = { ...options, creature: wire };
  if (selectedNeuronId !== undefined) {
    request.neuronUUID = uuids.get(selectedNeuronId);
  }
  const result = coreCompactCreature(request);
  if (!result.ok) {
    throw new TopologyError(
      `Core ${options.mode} refused: ${result.reason}: ${result.message}`,
      "INVALID_STATE",
    );
  }
  result.creature = fromWire(result.creature);
  return result;
}

/**
 * Apply returned topology without invoking load-time repair a second time.
 * `mayAdd` is for an operation that can answer with neurons it was not given.
 */
export function applyCoreGraph(
  creature: Creature,
  result: CreatureExport,
  { mayAdd = false }: { mayAdd?: boolean } = {},
): void {
  const existing = new Map(
    creature.neurons.slice(creature.input).map((n) => [n.id, n]),
  );
  const neurons = [...creature.neurons.slice(0, creature.input)];
  for (const wire of result.neurons) {
    let neuron = existing.get(wire.id!);
    if (!neuron) {
      if (!mayAdd) {
        throw new TopologyError(
          "Core returned an unknown neuron",
          "INVALID_STATE",
        );
      }
      neuron = new Neuron(
        wire.id!,
        wire.type,
        wire.bias,
        creature,
        wire.squash,
        wire.uuid,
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
  creature.disposeWasm();
}
