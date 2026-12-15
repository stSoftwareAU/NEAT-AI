/**
 * @module
 *
 * Issue #4260: `frozen` on a neuron and on a synapse stops bias and weight
 * mutation, and structural edits (add/remove synapse, remove neuron, squash
 * change, crossover) must leave a frozen neuron, and every frozen synapse, in
 * place.
 *
 * "In place" means:
 * - a frozen neuron still exists, is still frozen, and keeps its `type`,
 *   `bias`, `squash` and the same **set** of inward synapse keys
 *   `(from wire label, role)`. Weights of its non-frozen inward synapses may
 *   change: that is weight mutation, not structure. Its outward synapses are
 *   not part of it.
 * - a frozen synapse `(from, to, type)` still exists, is still frozen, and
 *   keeps its weight.
 *
 * Identity is the wire label (`input-N`, `output-N`, or the hidden/constant
 * uuid), never the runtime integer `id`, so the check holds across a reorder
 * of the neuron array.
 */
import type { Creature } from "@creature";
import { neuronWireLabelForDiagnostics } from "@neuron/NeuronSerialization.ts";

interface FrozenNeuronRecord {
  readonly type: string;
  readonly bias: number;
  readonly squash: string | undefined;
  /** Sorted `fromLabel|type` keys of every inward synapse. */
  readonly inward: readonly string[];
}

interface FrozenSynapseRecord {
  readonly from: string;
  readonly to: string;
  readonly weight: number;
}

/** What a creature's frozen parts looked like when captured. */
export interface FrozenStructure {
  readonly neurons: ReadonlyMap<string, FrozenNeuronRecord>;
  readonly synapses: ReadonlyMap<string, FrozenSynapseRecord>;
}

function synapseKey(from: string, to: string, type: string | undefined) {
  return `${from}|${to}|${type ?? "none"}`;
}

function wireLabels(creature: Creature): string[] {
  return creature.neurons.map((n, i) => neuronWireLabelForDiagnostics(n, i));
}

/**
 * Record the frozen neurons and synapses of `creature`.
 *
 * @returns `undefined` when nothing is frozen, so callers can skip all further
 * work with one cheap scan.
 */
export function captureFrozenStructure(
  creature: Creature,
): FrozenStructure | undefined {
  let anyFrozen = false;
  for (const neuron of creature.neurons) {
    if (neuron.frozen) {
      anyFrozen = true;
      break;
    }
  }
  if (!anyFrozen) {
    for (const synapse of creature.synapses) {
      if (synapse.frozen) {
        anyFrozen = true;
        break;
      }
    }
  }
  if (!anyFrozen) return undefined;

  const labels = wireLabels(creature);
  const inward = new Map<string, string[]>();
  const neurons = new Map<string, FrozenNeuronRecord>();
  const frozenNeuronLabels = new Set<string>();
  creature.neurons.forEach((neuron, i) => {
    if (neuron.frozen) {
      frozenNeuronLabels.add(labels[i]);
      inward.set(labels[i], []);
    }
  });

  const synapses = new Map<string, FrozenSynapseRecord>();
  for (const synapse of creature.synapses) {
    const from = labels[synapse.from];
    const to = labels[synapse.to];
    inward.get(to)?.push(`${from}|${synapse.type ?? "none"}`);
    if (synapse.frozen) {
      synapses.set(synapseKey(from, to, synapse.type), {
        from,
        to,
        weight: synapse.weight,
      });
    }
  }

  creature.neurons.forEach((neuron, i) => {
    if (neuron.frozen) {
      neurons.set(labels[i], {
        type: neuron.type,
        bias: neuron.bias,
        squash: neuron.squash,
        inward: inward.get(labels[i])!.sort(),
      });
    }
  });

  return { neurons, synapses };
}

/**
 * Check that `creature` still carries everything in `frozen` in place.
 *
 * @param creature - The creature after the edit.
 * @param frozen - What {@link captureFrozenStructure} recorded beforehand.
 * @param options.requirePresent - When `true` (default) a frozen element
 *   missing from `creature` is a violation. When `false` it is not, but one
 *   that is present must still be intact. Crossover uses `false` for the
 *   father, whose frozen parts only matter when the child took them.
 * @returns A short reason naming the first violated element, or `undefined`
 * when the frozen structure is intact.
 */
export function findFrozenStructureViolation(
  creature: Creature,
  frozen: FrozenStructure,
  options: { requirePresent?: boolean } = {},
): string | undefined {
  const requirePresent = options.requirePresent ?? true;
  const labels = wireLabels(creature);
  const indexByLabel = new Map<string, number>();
  labels.forEach((label, i) => indexByLabel.set(label, i));

  const inward = new Map<string, string[]>();
  for (const label of frozen.neurons.keys()) {
    if (indexByLabel.has(label)) inward.set(label, []);
  }
  const synapseByKey = new Map<string, number>();
  const frozenSynapseFlag = new Set<string>();
  for (const synapse of creature.synapses) {
    const from = labels[synapse.from];
    const to = labels[synapse.to];
    inward.get(to)?.push(`${from}|${synapse.type ?? "none"}`);
    const key = synapseKey(from, to, synapse.type);
    synapseByKey.set(key, synapse.weight);
    if (synapse.frozen) frozenSynapseFlag.add(key);
  }

  for (const [label, record] of frozen.neurons) {
    const index = indexByLabel.get(label);
    if (index === undefined) {
      if (requirePresent) return `frozen neuron ${label} lost`;
      continue;
    }
    const neuron = creature.neurons[index];
    if (!neuron.frozen) return `frozen neuron ${label} no longer frozen`;
    if (neuron.type !== record.type) {
      return `frozen neuron ${label} type changed`;
    }
    if (neuron.bias !== record.bias) {
      return `frozen neuron ${label} bias changed`;
    }
    if (neuron.squash !== record.squash) {
      return `frozen neuron ${label} squash changed`;
    }
    const now = inward.get(label)!.sort();
    if (
      now.length !== record.inward.length ||
      now.some((key, i) => key !== record.inward[i])
    ) {
      return `frozen neuron ${label} inward synapses changed`;
    }
  }

  for (const [key, record] of frozen.synapses) {
    const weight = synapseByKey.get(key);
    if (weight === undefined) {
      if (requirePresent) {
        return `frozen synapse ${record.from}->${record.to} removed`;
      }
      continue;
    }
    if (!frozenSynapseFlag.has(key)) {
      return `frozen synapse ${record.from}->${record.to} no longer frozen`;
    }
    if (weight !== record.weight) {
      return `frozen synapse ${record.from}->${record.to} weight changed`;
    }
  }

  return undefined;
}
