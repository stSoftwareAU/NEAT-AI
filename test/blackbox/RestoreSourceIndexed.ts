/**
 * Issue #4316 — `restoreSource` looks neurons and synapses up through indexes
 * built once per call. These tests drive the public `restoreSource` entry point
 * and pin the outcomes that the index must not change: which neuron or synapse
 * a memetic row lands on, the single synapse re-added for a missing pair, the
 * Issue #3873 refusal on an ambiguous `(from, to)` pair, and the bail-out on a
 * row that does not resolve.
 */
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";

/** A neuron id that no creature in this file carries. */
const GHOST_NEURON_ID = 987654321;

/**
 * Inputs `input-0` (runtime id 0) and `input-1` (runtime id 1) feed two hidden
 * neurons, which feed `output-0`. There is no `input-1 -> hidden-0` synapse.
 */
function baseExport(): CreatureExport {
  return {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "IDENTITY", bias: 0.1 },
      { uuid: "hidden-1", type: "hidden", squash: "IDENTITY", bias: 0.2 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.2 },
      { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.3 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.25 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.35 },
    ],
  };
}

function idOf(creature: Creature, uuid: string): number {
  const neuron = creature.neurons.find((n) => n.uuid === uuid);
  assert(neuron, `fixture must carry ${uuid}`);
  return neuron.id;
}

function exportedBias(json: CreatureExport, uuid: string): number {
  const matches = json.neurons.filter((n) => n.uuid === uuid);
  assertEquals(matches.length, 1, `exactly one neuron ${uuid}`);
  const bias = matches[0].bias;
  assert(bias !== undefined, `${uuid} must carry a bias`);
  return bias;
}

function exportedSynapses(
  json: CreatureExport,
  fromUUID: string,
  toUUID: string,
): CreatureExport["synapses"] {
  return json.synapses.filter((s) =>
    s.fromUUID === fromUUID && s.toUUID === toUUID
  );
}

function exportedWeight(
  json: CreatureExport,
  fromUUID: string,
  toUUID: string,
): number {
  const matches = exportedSynapses(json, fromUUID, toUUID);
  assertEquals(matches.length, 1, `exactly one ${fromUUID} -> ${toUUID}`);
  return matches[0].weight;
}

Deno.test(
  "Issue #4316: restoreSource applies recorded biases and weights to the named neurons and synapses",
  () => {
    const creature = Creature.fromJSON(baseExport());
    creature.score = -0.1;
    creature.memetic = {
      generation: 2,
      score: -0.3,
      biases: {
        [idOf(creature, "hidden-0")]: 0.9,
        [idOf(creature, "hidden-1")]: 0.8,
      },
      weights: {
        // input-0 is runtime id 0 and input-1 is runtime id 1.
        0: [{ toId: idOf(creature, "hidden-0"), weight: 0.41 }],
        [idOf(creature, "hidden-1")]: [
          { toId: idOf(creature, "output-0"), weight: 0.66 },
        ],
      },
    };

    const restored = restoreSource(creature);
    assert(restored, "a valid record must produce a creature");
    const json = restored.exportJSON();

    assertAlmostEquals(exportedBias(json, "hidden-0"), 0.9);
    assertAlmostEquals(exportedBias(json, "hidden-1"), 0.8);
    assertAlmostEquals(exportedBias(json, "output-0"), 0);

    assertAlmostEquals(exportedWeight(json, "input-0", "hidden-0"), 0.41);
    assertAlmostEquals(exportedWeight(json, "hidden-1", "output-0"), 0.66);
    // Rows the record does not name keep their live weights.
    assertAlmostEquals(exportedWeight(json, "input-1", "hidden-1"), 0.3);
    assertAlmostEquals(exportedWeight(json, "hidden-0", "output-0"), 0.25);
    assertEquals(json.synapses.length, 4);
  },
);

Deno.test(
  "Issue #4316: a memetic row naming a missing pair re-adds that synapse with the recorded weight",
  () => {
    const creature = Creature.fromJSON(baseExport());
    creature.score = -0.1;
    creature.memetic = {
      generation: 2,
      score: -0.3,
      biases: {},
      // input-1 (runtime id 1) -> hidden-0 is absent from the live creature.
      weights: {
        1: [{ toId: idOf(creature, "hidden-0"), weight: 0.42 }],
      },
    };

    const restored = restoreSource(creature);
    assert(restored, "a valid record must produce a creature");
    const json = restored.exportJSON();

    assertEquals(json.synapses.length, 5);
    assertAlmostEquals(exportedWeight(json, "input-1", "hidden-0"), 0.42);
  },
);

Deno.test(
  "Issue #4316: two memetic rows naming the same missing pair yield one synapse carrying the later weight",
  () => {
    const creature = Creature.fromJSON(baseExport());
    creature.score = -0.1;
    creature.memetic = {
      generation: 2,
      score: -0.3,
      biases: {},
      weights: {
        1: [
          { toId: idOf(creature, "hidden-0"), weight: 0.42 },
          { toId: idOf(creature, "hidden-0"), weight: 0.57 },
        ],
      },
    };

    const restored = restoreSource(creature);
    assert(restored, "a valid record must produce a creature");
    const json = restored.exportJSON();

    // The second row must update the synapse the first row pushed, not add a
    // second one for the same pair.
    assertEquals(json.synapses.length, 5);
    assertEquals(exportedSynapses(json, "input-1", "hidden-0").length, 1);
    assertAlmostEquals(exportedWeight(json, "input-1", "hidden-0"), 0.57);
  },
);

/**
 * `if-0` is an `IF` neuron fed by `input-1` in two roles (`negative` and
 * `positive`), plus a `condition` from `input-0`. `(input-1, if-0)` is
 * therefore ambiguous; `(input-0, if-0)` is not.
 */
function ifFixture(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "if-0", type: "hidden", squash: "IF", bias: 0.1 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "if-0", weight: 0.5, type: "condition" },
      { fromUUID: "input-1", toUUID: "if-0", weight: 0.25, type: "negative" },
      { fromUUID: "input-1", toUUID: "if-0", weight: 0.6, type: "positive" },
      { fromUUID: "if-0", toUUID: "output-0", weight: 0.8 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.score = -0.1;
  return creature;
}

Deno.test(
  "Issue #4316: restoreSource refuses a memetic row naming an IF pair fed in two roles",
  () => {
    const creature = ifFixture();
    creature.memetic = {
      generation: 2,
      score: -0.3,
      biases: {},
      weights: {
        1: [{ toId: idOf(creature, "if-0"), weight: 0.3 }],
      },
    };

    assertEquals(restoreSource(creature), undefined);
  },
);

Deno.test(
  "Issue #4316: restoreSource restores a memetic row naming an unambiguous IF pair",
  () => {
    const creature = ifFixture();
    creature.memetic = {
      generation: 2,
      score: -0.3,
      biases: {},
      weights: {
        0: [{ toId: idOf(creature, "if-0"), weight: 0.3 }],
      },
    };

    const restored = restoreSource(creature);
    assert(restored, "an unambiguous pair must produce a creature");
    const json = restored.exportJSON();
    assertAlmostEquals(exportedWeight(json, "input-0", "if-0"), 0.3);
    assertEquals(exportedSynapses(json, "input-1", "if-0").length, 2);
  },
);

Deno.test(
  "Issue #4316: restoreSource returns undefined for a memetic row whose neuron id does not resolve",
  () => {
    const ghostBias = Creature.fromJSON(baseExport());
    ghostBias.score = -0.1;
    ghostBias.memetic = {
      generation: 2,
      score: -0.3,
      biases: { [GHOST_NEURON_ID]: 0.7 },
      weights: {},
    };
    assertEquals(restoreSource(ghostBias), undefined);

    const ghostTo = Creature.fromJSON(baseExport());
    ghostTo.score = -0.1;
    ghostTo.memetic = {
      generation: 2,
      score: -0.3,
      biases: {},
      weights: {
        0: [{ toId: GHOST_NEURON_ID, weight: 0.1 }],
      },
    };
    assertEquals(restoreSource(ghostTo), undefined);

    const valid = Creature.fromJSON(baseExport());
    valid.score = -0.1;
    valid.memetic = {
      generation: 2,
      score: -0.3,
      biases: { [idOf(valid, "hidden-0")]: 0.7 },
      weights: {},
    };
    assert(restoreSource(valid), "a valid row must produce a creature");
  },
);
