/**
 * The compatibility arithmetic is tested in NEAT-AI-core. This checks that
 * TypeScript sends core the wire UUIDs and not the runtime ids (Issues #1958,
 * #4481). No recorded case in core varies the bias, so that is checked here.
 */
import { assertEquals } from "@std/assert";
import { Creature, type CreatureExport, CreatureUtil } from "../../mod.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";

/**
 * Creates a creature with the specified hidden neuron UUIDs.
 */
function createCreatureWithHiddenNeurons(
  hiddenUUIDs: string[],
  bias = 0.1,
): Creature {
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];

  for (const uuid of hiddenUUIDs) {
    neurons.push({
      type: "hidden",
      uuid: uuid,
      squash: "LOGISTIC",
      bias,
    });
    synapses.push({
      fromUUID: "input-0",
      toUUID: uuid,
      weight: 0.5,
    });
    synapses.push({
      fromUUID: uuid,
      toUUID: "output-0",
      weight: 0.8,
    });
  }

  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0,
  });

  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons,
    synapses,
  };

  const creature = Creature.fromJSON(json);
  CreatureUtil.makeUUID(creature);
  return creature;
}

Deno.test(
  "GeneticCompatibility: same wire uuids stay 1.0 even if runtime neuron ids differ",
  () => {
    const a = createCreatureWithHiddenNeurons(["hidden-1", "hidden-2"]);
    const b = createCreatureWithHiddenNeurons(["hidden-1", "hidden-2"]);

    for (const n of a.neurons) {
      if (n.type === "hidden") n.id = 12_345_678;
    }
    for (const n of b.neurons) {
      if (n.type === "hidden") n.id = 87_654_321;
    }
    a.clearCache(-1, -1);
    b.clearCache(-1, -1);

    assertEquals(geneticCompatibility(a, b), 1);
  },
);

Deno.test(
  "GeneticCompatibility: same topology with different biases yields 1.0",
  () => {
    const a = createCreatureWithHiddenNeurons(["h1", "h2"], 0.1);
    const b = createCreatureWithHiddenNeurons(["h1", "h2"], 10.1);

    assertEquals(
      geneticCompatibility(a, b),
      1,
      "Bias differences should not affect compatibility",
    );
  },
);
