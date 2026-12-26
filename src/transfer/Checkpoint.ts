/**
 * Checkpoint.ts - Export and import creatures as transfer learning checkpoints.
 *
 * Issue #1861: Provides functions to:
 * 1. Export a trained creature as a checkpoint with metadata
 * 2. Import a checkpoint to create a creature for a new task
 * 3. Handle UUID mapping between different input/output configurations
 */

import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { assertValidCreatureShape } from "@creature/CreatureShapeValidation.ts";
import { neuronUuid as structuralUuid } from "@neuron/NeuronSerialization.ts";
import {
  checkpointFreezeTargets,
  convertFreezeTargets,
  type FreezeTargets,
} from "@transfer/CheckpointFreeze.ts";
import type {
  CheckpointInterface,
  CheckpointMetadata,
} from "@transfer/CheckpointInterface.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { synapseTripleKey } from "@architecture/SynapseKey.ts";
import { passesProducerCompileGate } from "@wasm/ProducerCompileGuard.ts";

function neuronUuid(n: Creature["neurons"][number]): string {
  return n.type === "input" ? `input-${n.index}` : structuralUuid(n);
}

/** Options for exporting a creature as a checkpoint. */
export interface CheckpointExportOptions {
  /** Human-readable name for the source task */
  sourceTask?: string;

  /** Description of what the creature was trained on */
  description?: string;

  /** Number of generations trained */
  generations?: number;

  /** Live runtime neuron IDs, resolved to wire UUIDs before persistence. */
  frozenNeuronIds?: number[];

  /** Runtime synapse pairs or triples (`fromId->toId:type`) to freeze. */
  frozenSynapseKeys?: string[];
}

/**
 * Exports a trained creature as a transfer learning checkpoint.
 *
 * The checkpoint includes the full creature topology and weights plus
 * metadata about the source task for UUID mapping during import.
 * Freeze options use runtime IDs; version 2 persists wire UUID targets.
 * @throws {TopologyError} For malformed or unmatched freeze selections.
 */
export function exportCheckpoint(
  creature: Creature,
  options?: CheckpointExportOptions,
): CheckpointInterface {
  if (
    options?.frozenNeuronIds !== undefined &&
    (!Array.isArray(options.frozenNeuronIds) ||
      options.frozenNeuronIds.some((id) =>
        typeof id !== "number" || !Number.isSafeInteger(id)
      ))
  ) {
    throw new TopologyError(
      "[Checkpoint] malformed frozenNeuronIds; supply live integer neuron IDs.",
      "INVALID_STATE",
    );
  }
  const creatureExport = exportJSON(creature);

  // Collect input IDs
  const sourceInputIds: number[] = [];
  for (let i = 0; i < creature.input; i++) {
    sourceInputIds.push(creature.neurons[i].id);
  }

  // Collect output IDs
  const sourceOutputIds: number[] = [];
  for (const neuron of creature.neurons) {
    if (neuron.type === "output") {
      sourceOutputIds.push(neuron.id);
    }
  }

  const metadata: CheckpointMetadata = {
    sourceTask: options?.sourceTask,
    description: options?.description,
    // Issue #2815: wall-clock instant — use Temporal for ISO timestamps.
    createdAt: Temporal.Now.instant().toString(),
    score: creature.score,
    generations: options?.generations,
    sourceInputCount: creature.input,
    sourceOutputCount: creature.output,
    sourceInputIds,
    sourceOutputIds,
  };

  const checkpoint: CheckpointInterface = {
    version: "2.0.0",
    creature: creatureExport,
    metadata,
  };

  const identities = new Map(
    creature.neurons.map((n) => [String(n.id), neuronUuid(n)]),
  );
  const targets = convertFreezeTargets(
    options?.frozenNeuronIds,
    options?.frozenSynapseKeys,
    (id) => identities.get(String(id)),
  );
  validateFreezeTargets(creature, targets);
  checkpoint.frozenNeuronUuids = targets.neurons;
  checkpoint.frozenSynapseKeys = targets.synapses;

  return checkpoint;
}

/**
 * Options for importing a checkpoint as a creature for a new task.
 */
export interface CheckpointImportOptions {
  /**
   * Mapping from source input IDs to target input IDs.
   * If not provided, inputs are mapped by position.
   */
  inputIdMapping?: Map<number, number>;

  /**
   * Mapping from source output IDs to target output IDs (negative canonical IDs).
   * If not provided, outputs are mapped by position.
   */
  outputIdMapping?: Map<number, number>;

  /**
   * Number of inputs in the target task.
   * Required when the target task has different input count.
   */
  targetInputCount?: number;

  /**
   * Number of outputs in the target task.
   * Required when the target task has different output count.
   */
  targetOutputCount?: number;

  /**
   * Whether to freeze all hidden neuron weights.
   * Training leaves the frozen weights in place (Issue #4240); call
   * `unfreezeAll()` to let it fine-tune them.
   * Default: false
   */
  freezeHidden?: boolean;
}

/**
 * Imports a checkpoint and creates a creature adapted for the target task.
 *
 * Handles UUID mapping when source and target tasks have different
 * input/output configurations. Hidden layer topology and weights are
 * preserved from the checkpoint.
 *
 * @throws {ValidationError} When the checkpoint's `creature.input` /
 *   `creature.output`, or an explicitly supplied `targetInputCount` /
 *   `targetOutputCount`, is not an integer in `[1, MAX_NEURON_COUNT]`
 *   (Issue #3714).
 * @throws {TopologyError} For malformed, unrecoverable or unmatched freeze targets.
 */
export function importCheckpoint(
  checkpoint: CheckpointInterface,
  options?: CheckpointImportOptions,
): Creature {
  // Issue #3714: a checkpoint is untrusted input — it is read off disk or the
  // network — and its counts drive allocation loops in `normaliseCreatureExport`
  // and `remapCreatureForTask` well before `Creature.fromJSON` gets to apply
  // the same guard. Validate at the deserialisation boundary, matching #3672.
  const sourceCreature = checkpoint.creature;
  assertValidCreatureShape(
    sourceCreature?.input,
    sourceCreature?.output,
    "importCheckpoint",
  );

  const targetInputCount = options?.targetInputCount ?? sourceCreature.input;
  const targetOutputCount = options?.targetOutputCount ?? sourceCreature.output;
  assertValidCreatureShape(
    targetInputCount,
    targetOutputCount,
    "importCheckpoint target",
  );

  // Resolve legacy aliases before normalisation can replace supplied handles.
  const targets = checkpointFreezeTargets(checkpoint);
  if (checkpoint.version === "1.0.0") {
    checkpoint.version = "2.0.0";
    checkpoint.frozenNeuronUuids = targets.neurons;
    checkpoint.frozenSynapseKeys = targets.synapses;
    delete checkpoint.frozenNeuronIds;
  }
  const source = sourceCreature;
  normaliseCreatureExport(source, { suppliedIds: true });
  // If input/output counts match and no mapping needed, simple import
  if (
    targetInputCount === sourceCreature.input &&
    targetOutputCount === sourceCreature.output &&
    !options?.inputIdMapping &&
    !options?.outputIdMapping
  ) {
    const creature = Creature.fromJSON(source, true);
    applyFreezeFlags(creature, targets, options);
    gateImportedCheckpoint(creature);
    return creature;
  }

  validateFreezeTargets(Creature.fromJSON(source, true), targets);

  // Build the remapped creature export
  const wireMapping = new Map<string, string>();
  const remapped = remapCreatureForTask(
    source,
    checkpoint.metadata,
    targetInputCount,
    targetOutputCount,
    options?.inputIdMapping,
    options?.outputIdMapping,
    wireMapping,
  );

  const creature = Creature.fromJSON(remapped, true);
  const mappedTargets = convertFreezeTargets(
    targets.neurons,
    targets.synapses,
    (uuid) =>
      wireMapping.has(String(uuid))
        ? wireMapping.get(String(uuid))
        : String(uuid),
  );
  applyFreezeFlags(creature, mappedTargets, options);
  gateImportedCheckpoint(creature);
  return creature;
}

/**
 * Issue #2671: Run the producer-side WASM compile gate on an imported
 * checkpoint before handing it to the caller. On failure, throw a
 * `TopologyError` so the caller drops the checkpoint rather than letting
 * a bad topology contaminate the population.
 */
function gateImportedCheckpoint(creature: Creature): void {
  if (!passesProducerCompileGate(creature, "Checkpoint/import")) {
    throw new TopologyError(
      `[Checkpoint] imported creature fails WASM compile probe ` +
        `(neurons=${creature.neurons.length}, ` +
        `inputs=${creature.input}, outputs=${creature.output}); ` +
        `drop the checkpoint or repair its topology before retrying.`,
      "INVALID_CONNECTION",
    );
  }
}

/**
 * Applies freeze flags to a creature based on checkpoint and import options.
 */
function validateFreezeTargets(
  creature: Creature,
  targets: FreezeTargets,
): void {
  const neurons = new Set(creature.neurons.map(neuronUuid));
  const pairs = new Set<string>();
  const triples = new Set<string>();
  for (const s of creature.synapses) {
    const from = neuronUuid(creature.neurons[s.from]);
    const to = neuronUuid(creature.neurons[s.to]);
    pairs.add(`${from}->${to}`);
    triples.add(synapseTripleKey(from, to, s.type));
  }
  for (const uuid of targets.neurons) {
    if (!neurons.has(uuid)) {
      throw new TopologyError(
        "[Checkpoint] unmatched frozen neuron; select an existing neuron and re-export the checkpoint.",
        "INVALID_STATE",
      );
    }
  }
  for (const key of targets.synapses) {
    if (!(key.includes(":") ? triples : pairs).has(key)) {
      throw new TopologyError(
        "[Checkpoint] unmatched frozen synapse; select an existing pair/role and re-export the checkpoint.",
        "INVALID_STATE",
      );
    }
  }
}

function applyFreezeFlags(
  creature: Creature,
  targets: FreezeTargets,
  options?: CheckpointImportOptions,
): void {
  validateFreezeTargets(creature, targets);
  const neurons = new Set(targets.neurons);
  const synapses = new Set(targets.synapses);
  for (const n of creature.neurons) {
    if (
      neurons.has(neuronUuid(n)) ||
      (options?.freezeHidden && n.type === "hidden")
    ) {
      creature.setNeuronFrozen(n.index, true);
    }
  }
  for (const s of creature.synapses) {
    const from = creature.neurons[s.from];
    const to = creature.neurons[s.to];
    const pair = `${neuronUuid(from)}->${neuronUuid(to)}`;
    if (
      synapses.has(pair) ||
      synapses.has(
        synapseTripleKey(neuronUuid(from), neuronUuid(to), s.type),
      ) ||
      (options?.freezeHidden && from.type === "hidden" && to.type === "hidden")
    ) s.frozen = true;
  }
}

/**
 * Remaps a creature export for a target task with different input/output counts.
 *
 * Strategy:
 * - Inputs present in both source and target are kept (via UUID mapping)
 * - Extra target inputs get new connections to existing hidden neurons
 * - Missing source inputs have their connections removed
 * - Output mapping works similarly
 * - Hidden layer topology is fully preserved
 */
function remapCreatureForTask(
  source: CreatureExport,
  metadata: CheckpointMetadata,
  targetInputCount: number,
  targetOutputCount: number,
  inputIdMapping?: Map<number, number>,
  outputIdMapping?: Map<number, number>,
  wireMapping = new Map<string, string>(),
): CreatureExport {
  // Issue #3714: `metadata` comes from the same untrusted payload, so a
  // checkpoint that omits the id arrays must not throw a raw TypeError out of
  // a public API. Missing arrays simply mean "nothing to map by position".
  const metadataInputIds = metadata?.sourceInputIds ?? [];
  const metadataOutputIds = metadata?.sourceOutputIds ?? [];

  // Build input UUID mapping (source UUID -> target UUID)
  const inputMap = new Map<number, number>();
  if (inputIdMapping) {
    for (const [sourceUUID, targetId] of inputIdMapping) {
      inputMap.set(sourceUUID, targetId);
    }
  } else {
    // Default: map by position for overlapping inputs
    const overlapInputs = Math.min(
      metadata?.sourceInputCount ?? metadataInputIds.length,
      targetInputCount,
      metadataInputIds.length,
    );
    for (let i = 0; i < overlapInputs; i++) {
      inputMap.set(metadataInputIds[i], i);
    }
  }

  // Build output UUID mapping (source UUID -> target UUID)
  const outputMap = new Map<number, number>();
  if (outputIdMapping) {
    for (const [sourceUUID, targetId] of outputIdMapping) {
      outputMap.set(sourceUUID, targetId);
    }
  } else {
    // Default: map by position for overlapping outputs
    const overlapOutputs = Math.min(
      metadata?.sourceOutputCount ?? metadataOutputIds.length,
      targetOutputCount,
      metadataOutputIds.length,
    );
    for (let i = 0; i < overlapOutputs; i++) {
      outputMap.set(metadataOutputIds[i], metadataOutputIds[i]);
    }
  }

  // Collect the set of source input UUIDs to know which synapses to remap
  const sourceInputIds = new Set(metadataInputIds);
  const sourceOutputIds = new Set(metadataOutputIds);

  for (const id of metadataInputIds) wireMapping.set(`input-${id}`, "");
  for (const n of source.neurons) {
    if (n.type === "output") wireMapping.set(n.uuid!, "");
  }
  // Remap neurons: keep hidden neurons as-is, remap outputs
  const remappedNeurons = source.neurons.map((n) => {
    if (n.type === "output" && sourceOutputIds.has(n.id!)) {
      const targetId = outputMap.get(n.id!);
      if (targetId !== undefined) {
        const uuid = `output-${-targetId - 1}`;
        wireMapping.set(n.uuid!, uuid);
        return { ...n, id: targetId, uuid };
      }
      // Output not in target - will be removed
      return null;
    }
    return { ...n };
  }).filter((n) => n !== null);

  // Add new output neurons for target outputs not in source
  const existingOutputUUIDs = new Set(
    remappedNeurons.filter((n) => n.type === "output").map((n) => n.id),
  );
  for (let i = 0; i < targetOutputCount; i++) {
    if (existingOutputUUIDs.size < targetOutputCount) {
      const newId = -(i + 1);
      if (existingOutputUUIDs.has(newId)) continue;
      remappedNeurons.push({
        type: "output",
        id: newId,
        uuid: `output-${i}`,
        bias: 0,
        squash: "LOGISTIC",
      });
      existingOutputUUIDs.add(newId);
    }
  }

  for (const [from, to] of inputMap) {
    wireMapping.set(`input-${from}`, `input-${to}`);
  }
  // Remap synapses: update UUIDs for inputs and outputs
  const remappedSynapses = source.synapses.map((s) => {
    let fromId = s.fromId!;
    let toId = s.toId!;

    // Remap source input UUID to target input UUID
    if (sourceInputIds.has(fromId)) {
      const mapped = inputMap.get(fromId);
      if (mapped === undefined) return null; // Source input not in target
      fromId = mapped;
    }

    // Remap source output UUID to target output UUID
    if (sourceOutputIds.has(toId!)) {
      const mapped = outputMap.get(toId!);
      if (mapped === undefined) return null; // Source output not in target
      toId = mapped;
    }

    if (sourceOutputIds.has(fromId!)) {
      const mapped = outputMap.get(fromId!);
      if (mapped === undefined) return null;
      fromId = mapped;
    }

    return {
      ...s,
      fromId,
      toId,
      fromUUID: s.fromUUID
        ? wireMapping.get(s.fromUUID) ?? s.fromUUID
        : undefined,
      toUUID: s.toUUID ? wireMapping.get(s.toUUID) ?? s.toUUID : undefined,
    };
  }).filter((s) => s !== null);

  return {
    input: targetInputCount,
    output: targetOutputCount,
    // Loading assigns canonical output IDs by position. Keep each output's
    // learned content in its target slot, matching the remapped endpoints.
    neurons: [
      ...remappedNeurons.filter((n) => n.type !== "output"),
      ...remappedNeurons.filter((n) => n.type === "output").sort((a, b) =>
        b.id! - a.id!
      ),
    ],
    synapses: remappedSynapses,
    semanticVersion: source.semanticVersion,
    forwardOnly: source.forwardOnly,
    tags: source.tags ? [...source.tags] : undefined,
  };
}
