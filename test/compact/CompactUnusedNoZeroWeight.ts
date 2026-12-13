/**
 * Issue #4265: trace-dependent unused-neuron removal must never manufacture a
 * zero-weight synapse.
 *
 * Core issue #908 (core PR #935) removed the reconnect that used to join an
 * input to a newly uninformed output with weight `0.0`. The removal now drops
 * the outgoing synapse instead, so every synapse left in the compacted
 * creature carries real signal.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { compactUnused } from "@compact/CompactUnused.ts";

/**
 * A CLIPPED-like gate whose activation is the same for every observed input,
 * so the trace-dependent pass can fold it into the output biases.
 */
function makeCreature(): Creature {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-3", squash: "HARD_TANH", bias: 2.0 },
      { type: "output", squash: "IDENTITY", uuid: "output-0", bias: 1.0 },
      { type: "output", squash: "IDENTITY", uuid: "output-1", bias: 0.0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-3", weight: -0.3 },
      { fromUUID: "input-1", toUUID: "hidden-3", weight: 0.3 },
      { fromUUID: "input-2", toUUID: "output-1", weight: 0.8 },
      { fromUUID: "hidden-3", toUUID: "output-0", weight: 0.6 },
      { fromUUID: "hidden-3", toUUID: "output-1", weight: 0.7 },
    ],
    input: 3,
    output: 2,
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  return creature;
}

function recordState(creature: Creature, uuid: string, value: number): void {
  const neuron = creature.neurons.find((n) => n.uuid === uuid);
  assert(neuron, `fixture must carry neuron ${uuid}`);
  const state = creature.state.node(neuron.index);
  state.count = 1000;
  state.minimumActivation = value;
  state.maximumActivation = value;
  state.totalActivation = value * 1000;
}

Deno.test("compactUnused - trace-dependent removal leaves no zero-weight synapse", () => {
  const creature = makeCreature();
  try {
    // A constant observed activation makes hidden-3 removable: folding it into
    // the outputs preserves every output for the observed inputs.
    recordState(creature, "hidden-3", 1.0);
    recordState(creature, "output-0", 1.0);
    recordState(creature, "output-1", 1.0);

    const compacted = compactUnused(creature.traceJSON(), 1e-7);
    assert(compacted, "the trace-dependent pass must remove hidden-3");
    try {
      compacted.validate();
      assertEquals(
        compacted.neurons.some((n) => n.uuid === "hidden-3"),
        false,
        "hidden-3 must be removed",
      );
      for (const synapse of compacted.exportJSON().synapses) {
        assert(
          Math.abs(synapse.weight) > 0,
          `removal must not manufacture a zero-weight synapse: ` +
            `${synapse.fromUUID} -> ${synapse.toUUID} has weight ` +
            `${synapse.weight}`,
        );
      }
    } finally {
      compacted.dispose();
    }
  } finally {
    creature.dispose();
  }
});
