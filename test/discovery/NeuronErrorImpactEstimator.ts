import { assertAlmostEquals, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureErrorImpactEstimator } from "@discovery/NeuronErrorImpactEstimator.ts";
import { makeDeepLayeredCreature } from "../fixtures/DeepLayeredCreature.ts";

// Integer IDs for neurons (deterministicIdFromUuid or fixed scheme).
// Input neurons: id = inputIndex (0, 1, ...)
// Output neurons: id = -(outputIndex + 1) (-1, -2, ...)
// Hidden neurons: deterministicIdFromUuid
const HIDDEN_A_ID = 1775329602; // "hidden-a"
const HIDDEN_B_ID = 1775329601; // "hidden-b"
const HIDDEN_C_ID = 1775329600; // "hidden-c"
const INPUT_0_ID = 0;
const INPUT_1_ID = 1;
const OUTPUT_0_ID = -1;

Deno.test("NeuronErrorImpactEstimator splits share across inbound synapses", () => {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-b", weight: 0.5 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: 1 },
    ],
  });
  creature.validate();

  const estimator = new CreatureErrorImpactEstimator(creature);
  const shareHiddenA = estimator.getNeuronShare(HIDDEN_A_ID);
  const shareHiddenB = estimator.getNeuronShare(HIDDEN_B_ID);
  const shareOutput = estimator.getNeuronShare(OUTPUT_0_ID);

  assertAlmostEquals(shareOutput, 1, 1e-6);
  assertAlmostEquals(shareHiddenA, 0.5, 1e-6);
  assertAlmostEquals(shareHiddenB, 0.5, 1e-6);
});

Deno.test("NeuronErrorImpactEstimator propagates recursively through multiple layers", () => {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-c", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 2 },
      { fromUUID: "input-1", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "hidden-b", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "hidden-c", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-c", toUUID: "output-0", weight: 1 },
    ],
  });
  creature.validate();

  const estimator = new CreatureErrorImpactEstimator(creature);

  // hidden-b and hidden-c split the output share (0.5 each)
  assertAlmostEquals(
    estimator.getNeuronShare(HIDDEN_B_ID),
    0.5,
    1e-6,
  );
  assertAlmostEquals(
    estimator.getNeuronShare(HIDDEN_C_ID),
    0.5,
    1e-6,
  );
  // hidden-a feeds both hidden-b and hidden-c, so it accumulates their shares
  assertAlmostEquals(
    estimator.getNeuronShare(HIDDEN_A_ID),
    1,
    1e-6,
  );
  // Inputs split hidden-a share proportional to absolute weights 2:1
  assertAlmostEquals(
    estimator.getNeuronShare(INPUT_0_ID),
    2 / 3,
    1e-6,
  );
  assertAlmostEquals(
    estimator.getNeuronShare(INPUT_1_ID),
    1 / 3,
    1e-6,
  );
});

Deno.test("NeuronErrorImpactEstimator averages contribution across multiple outputs", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "output-1", weight: 1 },
    ],
  });
  creature.validate();

  const estimator = new CreatureErrorImpactEstimator(creature);

  // Each output starts with share 0.5, so hidden-a accumulates 1.0 across both
  assertAlmostEquals(
    estimator.getNeuronShare(HIDDEN_A_ID),
    1,
    1e-6,
  );
  // Input inherits the hidden share because it is the only inbound connection
  assertAlmostEquals(
    estimator.getNeuronShare(INPUT_0_ID),
    1,
    1e-6,
  );
});

Deno.test("NeuronErrorImpactEstimator matches the sum over every path on an acyclic creature with shared upstream paths", () => {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 2 },
      { fromUUID: "input-1", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "hidden-b", weight: 1 },
      { fromUUID: "input-1", toUUID: "hidden-b", weight: 3 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: 3 },
    ],
  });
  creature.validate();

  const estimator = new CreatureErrorImpactEstimator(creature);
  // h2 = 3/4; h1 = 1/4 + 3/4 * 1/4 = 7/16; input-0 = 7/16 * 2/3 = 7/24;
  // input-1 = 7/16 * 1/3 + 3/4 * 3/4 = 17/24.
  assertAlmostEquals(estimator.getNeuronShare(OUTPUT_0_ID), 1, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_B_ID), 3 / 4, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_A_ID), 7 / 16, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(INPUT_0_ID), 7 / 24, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(INPUT_1_ID), 17 / 24, 1e-9);
});

Deno.test("NeuronErrorImpactEstimator finishes on a deep layered creature whose path count grows exponentially (Issue #4280)", () => {
  const creature = makeDeepLayeredCreature();

  // Positive control: the fixture really is the deep, wide network described.
  assertEquals(creature.neurons.length, 30 + 600 + 1);
  assertEquals(creature.synapses.length, 30 * 6 * 20 + 30);

  const estimator = new CreatureErrorImpactEstimator(creature);
  assertAlmostEquals(estimator.getNeuronShare(OUTPUT_0_ID), 1, 1e-9);
  for (const neuron of creature.neurons) {
    if (neuron.type === "output") continue;
    assertAlmostEquals(estimator.getNeuronShare(neuron.id), 1 / 30, 1e-9);
  }
});

Deno.test("NeuronErrorImpactEstimator credits a self-loop source once", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
    ],
  });
  // Positive control: the recurrent synapse survived loading.
  assertEquals(
    creature.synapses.some((s) => s.from === s.to),
    true,
  );

  const estimator = new CreatureErrorImpactEstimator(creature);
  assertAlmostEquals(estimator.getNeuronShare(OUTPUT_0_ID), 1, 1e-9);
  // Raw share 1 + 0.5 from the loop, capped at 1.
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_A_ID), 1, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(INPUT_0_ID), 0.5, 1e-9);
});

Deno.test("NeuronErrorImpactEstimator credits the source of a backward edge once", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "hidden-b", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: 1 },
    ],
  });
  // Positive control: the backward synapse survived loading.
  const a = creature.neurons.findIndex((n) => n.uuid === "hidden-a");
  const b = creature.neurons.findIndex((n) => n.uuid === "hidden-b");
  assertEquals(a < b, true);
  assertEquals(
    creature.synapses.some((s) => s.from === b && s.to === a),
    true,
  );

  const estimator = new CreatureErrorImpactEstimator(creature);
  assertAlmostEquals(estimator.getNeuronShare(OUTPUT_0_ID), 1, 1e-9);
  // h2: 1 from the output plus 0.5 from the backward edge, capped at 1.
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_B_ID), 1, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_A_ID), 1, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(INPUT_0_ID), 0.5, 1e-9);
});

Deno.test("NeuronErrorImpactEstimator stops at the source of a backward edge that was off the path (Issue #4280)", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "input-0", toUUID: "hidden-b", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
    ],
  });
  // Positive control: the backward synapse survived loading.
  const a = creature.neurons.findIndex((n) => n.uuid === "hidden-a");
  const b = creature.neurons.findIndex((n) => n.uuid === "hidden-b");
  assertEquals(a < b, true);
  assertEquals(
    creature.synapses.some((s) => s.from === b && s.to === a),
    true,
  );

  const estimator = new CreatureErrorImpactEstimator(creature);
  assertAlmostEquals(estimator.getNeuronShare(OUTPUT_0_ID), 1, 1e-9);
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_A_ID), 1, 1e-9);
  // hidden-b is credited 1/2 by the backward edge (0 if it were not credited).
  assertAlmostEquals(estimator.getNeuronShare(HIDDEN_B_ID), 1 / 2, 1e-9);
  // The credit stops at hidden-b: input-0 gets only its 1/2 through hidden-a.
  // The old walk carried on past hidden-b and gave 1.
  assertAlmostEquals(estimator.getNeuronShare(INPUT_0_ID), 1 / 2, 1e-9);
});
