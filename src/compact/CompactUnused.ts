/** Thin trace and lifecycle adapter for canonical Rust compaction. */
import { assert } from "@std/assert";
import { addTag, getTag, removeTag } from "@stsoftware/tags/mod";
import { Creature, type CreatureTrace, CreatureUtil } from "../../mod.ts";
import {
  type CoreCompactCandidate,
  coreCompactCreature,
  type CoreCompactSuccess,
} from "@wasm/WasmCompactCreature.ts";
import {
  getRandomNumberGenerator,
  randomUUID,
} from "@utils/RandomNumberGenerator.ts";
import {
  ageNewbornGrace,
  newbornGraceRemaining,
} from "@architecture/NewbornGrace.ts";

const UNITY_SLOT_TAG = "compact-unity-slot";

function compactTrace(
  creature: Creature,
  candidates: CoreCompactCandidate[],
  shuffled: number[],
  plankConstant: number,
  compactFn?: (request: string) => string,
): CoreCompactSuccess | undefined {
  const exported = creature.exportJSON();
  const unitySlots = exported.neurons.flatMap((neuron) => {
    const slot = getTag(neuron, UNITY_SLOT_TAG);
    return neuron.type === "constant" && neuron.uuid &&
        (slot === "0" || slot === "1" || slot === "2")
      ? [{ uuid: neuron.uuid, slot: Number(slot) }]
      : [];
  });
  const result = coreCompactCreature({
    creature: exported,
    mode: "traceDependent",
    traceDependent: {
      candidates,
      shuffled,
      plankConstant,
      unitySlots,
      unityUuid: randomUUID((candidate) =>
        exported.neurons.some((n) => n.uuid === candidate)
      ),
      reconnectDraws: Array.from(
        { length: exported.synapses.length },
        () => getRandomNumberGenerator().random(),
      ),
    },
  }, compactFn);
  if (!result.ok || result.outcome === "noOp") return undefined;
  if (result.unityConstant) {
    const constant = result.creature.neurons.find((n) =>
      n.uuid === result.unityConstant!.uuid
    );
    if (constant) {
      addTag(constant, UNITY_SLOT_TAG, String(result.unityConstant.slot));
    }
  }
  return result;
}

export function compactUnused(
  traced: CreatureTrace,
  plankConstant: number,
  compactFn?: (request: string) => string,
): Creature | undefined {
  const start = Creature.fromJSON(traced);
  const aligned = start.traceJSON();
  const indices = Int32Array.from(
    { length: aligned.neurons.length },
    (_, i) => i,
  );
  CreatureUtil.shuffle(indices);
  const result = compactTrace(
    start,
    aligned.neurons.map((neuron) => ({
      // Bias/count unpacking can occur without an activation observation.
      // Treat its non-finite sentinels as absent evidence, never as null f64s.
      trace: neuron.trace && neuron.trace.count > 0 &&
          Number.isFinite(neuron.trace.count) &&
          Number.isFinite(neuron.trace.maximumActivation) &&
          Number.isFinite(neuron.trace.minimumActivation) &&
          (neuron.trace.totalActivation === undefined ||
            Number.isFinite(neuron.trace.totalActivation))
        ? {
          count: neuron.trace.count,
          maximumActivation: neuron.trace.maximumActivation,
          minimumActivation: neuron.trace.minimumActivation,
          totalActivation: neuron.trace.totalActivation,
        }
        : null,
      newbornGraceRemaining: newbornGraceRemaining(neuron),
    })),
    Array.from(indices),
    plankConstant,
    compactFn,
  );
  if (!result) return undefined;
  const compacted = Creature.fromJSON(result.creature);
  if (CreatureUtil.makeUUID(start) === CreatureUtil.makeUUID(compacted)) {
    return undefined;
  }
  ageNewbornGrace(compacted);
  const removed = result.steps.find((step) =>
    step.rule === "unusedNeuronRemoval"
  )?.removedNeurons[0];
  if (removed) addTag(compacted, "unused", removed);
  addTag(compacted, "approach", "compact");
  removeTag(compacted, "approach-logged");
  addTag(
    compacted,
    "old-neurons",
    String(start.neurons.length - start.input - start.output),
  );
  addTag(compacted, "old-synapses", String(start.synapses.length));
  delete compacted.memetic;
  return compacted;
}

/** Compatibility adapter for a nominated hidden neuron's observed activation. */
export function removeNeuron(
  id: number,
  creature: Creature,
  activation: number,
): boolean {
  const neuron = creature.neurons.find((n) => n.id === id);
  assert(neuron, "Neuron should not be undefined");
  if (!Number.isFinite(activation)) return false;
  const exported = creature.exportJSON();
  const selected = exported.neurons.findIndex((n) => n.uuid === neuron.uuid);
  const result = compactTrace(
    creature,
    exported.neurons.map((_, index) => ({
      trace: index === selected
        ? {
          count: 1,
          maximumActivation: activation,
          minimumActivation: activation,
        }
        : null,
      newbornGraceRemaining: 0,
    })),
    exported.neurons.map((_, index) => index),
    0,
  );
  if (!result) return false;
  creature.loadFrom(result.creature, false);
  return !creature.neurons.some((n) => n.uuid === neuron.uuid);
}
