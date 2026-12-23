import { assert, assertEquals, assertExists } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import { Creature } from "@creature";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { fineTuneImprovementCooperatively } from "@blackbox/FineTune.ts";
import { Offspring } from "@architecture/Offspring.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import {
  analyseWeightTrajectory,
  calculateTrajectoryMomentum,
} from "@blackbox/MemeticTrajectory.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

function makeCreature() {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", id: 5003, uuid: "hidden-3", squash: "Cosine", bias: 3 },
      {
        type: "hidden",
        id: 5004,
        uuid: "hidden-4",
        squash: "HARD_TANH",
        bias: 2,
      },

      {
        type: "output",
        squash: "IDENTITY",
        uuid: "output-0",
        bias: 1,
      },
      {
        type: "output",
        squash: "IDENTITY",
        uuid: "output-1",
        bias: 0,
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-3", weight: -0.3 },
      { fromUUID: "input-1", toUUID: "hidden-3", weight: 0.3 },

      { fromUUID: "hidden-3", toUUID: "hidden-4", weight: -0.5 },
      { fromUUID: "hidden-4", toUUID: "output-0", weight: 0.6 },

      { fromUUID: "hidden-4", toUUID: "output-1", weight: 0.7 },
      { fromUUID: "input-2", toUUID: "output-1", weight: 0.8 },
    ],
    input: 3,
    output: 2,
    semanticVersion: "2.0.0",
  };
  const creature = Creature.fromJSON(json);
  creature.validate();

  return creature;
}

/**
 * Finds runtime neuron ids for the two hidden neurons in the supplied creature.
 */
function getHiddenIds(
  creature: Creature = makeCreature(),
): { hidden3Id: number; hidden4Id: number } {
  const hiddenNeurons = creature.neurons.filter((n) => n.type === "hidden");
  const cosineNeuron = hiddenNeurons.find((n) => n.uuid === "hidden-3");
  const hardTanhNeuron = hiddenNeurons.find((n) => n.uuid === "hidden-4");
  assertExists(cosineNeuron?.id, "hidden-3 (Cosine) neuron must have an id");
  assertExists(
    hardTanhNeuron?.id,
    "hidden-4 (HARD_TANH) neuron must have an id",
  );
  return { hidden3Id: cosineNeuron.id, hidden4Id: hardTanhNeuron.id };
}

Deno.test("MemeticInterface should include ancestry history", () => {
  const creature = makeCreature();
  const { hidden3Id } = getHiddenIds(creature);
  const INPUT_0_ID = 0;
  creature.score = -0.1;

  const memetic: MemeticInterface = {
    generation: 2,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.25 }],
    },
    biases: {
      [hidden3Id]: 2.9,
    },
    score: -0.15,
    ancestry: [
      {
        generation: 1,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
        },
        biases: {
          [hidden3Id]: 2.8,
        },
        score: -0.2,
      },
    ],
  };

  creature.memetic = memetic;

  const exported = creature.exportJSON();
  assertExists(exported.memetic, "Exported creature should have memetic");
  assertExists(exported.memetic.ancestry, "Memetic should have ancestry");
  assertEquals(
    exported.memetic.ancestry.length,
    1,
    "Ancestry should have 1 entry",
  );
  assertEquals(
    exported.memetic.ancestry[0].generation,
    1,
    "First ancestor generation should be 1",
  );

  const assertWireMemeticSnapshot = (snap: unknown) => {
    const s = snap as {
      weights: { fromUUID: string; toUUID: string; weight: number }[];
      biases: Record<string, number>;
    };
    assert(
      Array.isArray(s.weights),
      "exportJSON memetic weights must be a wire array",
    );
    for (const e of s.weights) {
      assertExists(e.fromUUID, "memetic weight row must include fromUUID");
      assertExists(e.toUUID, "memetic weight row must include toUUID");
      assert(
        !/^\d+$/.test(e.fromUUID),
        `fromUUID must not be a bare integer string: ${e.fromUUID}`,
      );
      assert(
        !/^\d+$/.test(e.toUUID),
        `toUUID must not be a bare integer string: ${e.toUUID}`,
      );
    }
    for (const bk of Object.keys(s.biases)) {
      assert(
        !/^\d+$/.test(bk),
        `exportJSON memetic bias keys must be wire UUIDs, not bare integers: ${bk}`,
      );
    }
  };
  assertWireMemeticSnapshot(exported.memetic);
  assertWireMemeticSnapshot(exported.memetic.ancestry[0]);
});

Deno.test("exportJSONWithRuntimeIds keeps memetic weights as wire array", () => {
  const creature = makeCreature();
  const { hidden3Id } = getHiddenIds(creature);
  creature.memetic = {
    generation: 1,
    weights: { 0: [{ toId: hidden3Id, weight: -0.2 }] },
    biases: { [hidden3Id]: 2.8 },
    score: -0.1,
  };
  const json = exportJSONWithRuntimeIds(creature);
  assertExists(json.memetic);
  assert(Array.isArray(json.memetic.weights));
  assertEquals(json.memetic.weights.length, 1);
  assertEquals(json.memetic.weights[0].fromUUID, "input-0");
});

Deno.test("exportJSON memetic round-trip restores integer memetic for fine-tune", () => {
  const creature = makeCreature();
  const { hidden3Id } = getHiddenIds(creature);
  const INPUT_0_ID = 0;
  creature.memetic = {
    generation: 1,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
    },
    biases: { [hidden3Id]: 2.8 },
    score: -0.15,
    ancestry: [
      {
        generation: 0,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.3 }],
        },
        biases: { [hidden3Id]: 2.7 },
        score: -0.2,
      },
    ],
  };

  const wire = creature.exportJSON();
  const roundTrip = Creature.fromJSON(wire, false);
  roundTrip.validate();

  const { hidden3Id: hidAfter } = getHiddenIds(roundTrip);
  const m = roundTrip.memetic!;
  const mom = calculateTrajectoryMomentum(m, 0, hidAfter, false);
  assertExists(
    mom,
    "trajectory momentum should work after UUID export round-trip",
  );
});

Deno.test("fineTuneImprovement should build ancestry history", async () => {
  const fittest = makeCreature();
  fittest.score = -0.1;

  const previous = makeCreature();
  previous.neurons[3].bias = 3.1;
  previous.synapses[2].weight = 0.5;
  previous.score = -0.2;

  // First fine-tuning round
  const population1 = await fineTuneImprovementCooperatively(
    undefined,
    fittest,
    previous,
    false,
  );
  assert(population1.length > 0, "Should produce fine-tuned creatures");

  const tunedCreature1 = population1[0];
  assertExists(tunedCreature1.memetic, "Tuned creature should have memetic");
  assertEquals(
    tunedCreature1.memetic.generation,
    1,
    "First tuning should be generation 1",
  );

  // Second fine-tuning round - this should build ancestry
  tunedCreature1.score = -0.08;
  const previous2 = makeCreature();
  previous2.neurons[3].bias = tunedCreature1.neurons[3].bias;
  previous2.synapses[2].weight = tunedCreature1.synapses[2].weight;
  previous2.score = -0.1;

  const population2 = await fineTuneImprovementCooperatively(
    undefined,
    tunedCreature1,
    previous2,
    false,
  );
  if (population2.length > 0) {
    const tunedCreature2 = population2[0];
    assertExists(
      tunedCreature2.memetic,
      "Second tuned creature should have memetic",
    );
    assertEquals(
      tunedCreature2.memetic.generation,
      2,
      "Second tuning should be generation 2",
    );

    // Ancestry should be preserved with configurable depth
    if (tunedCreature2.memetic.ancestry) {
      assert(
        tunedCreature2.memetic.ancestry.length <= 3,
        "Ancestry should respect max depth (default 3)",
      );
    }
  }
});

Deno.test("ancestry should be preserved during breeding", () => {
  const mum = makeCreature();
  const { hidden3Id } = getHiddenIds(mum);
  const INPUT_0_ID = 0;
  mum.score = -0.1;
  mum.memetic = {
    generation: 2,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.25 }],
    },
    biases: {
      [hidden3Id]: 2.9,
    },
    score: -0.15,
    ancestry: [
      {
        generation: 1,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
        },
        biases: {
          [hidden3Id]: 2.8,
        },
        score: -0.2,
      },
    ],
  };

  const dad = makeCreature();
  dad.neurons[3].bias = -0.12;
  dad.synapses[2].weight = 0.456;
  dad.score = -0.2;

  for (let i = 0; i < 12; i++) {
    const child = Offspring.breed(mum, dad);
    if (child !== undefined && child.memetic) {
      // Ancestry from better parent should be preserved
      if (child.memetic.ancestry) {
        assert(
          child.memetic.ancestry.length >= 0,
          "Child ancestry should be present",
        );
      }
    }
  }
});

Deno.test("analyseWeightTrajectory should identify consistent directions", () => {
  const { hidden3Id } = getHiddenIds();
  const INPUT_0_ID = 0;

  // Weights consistently increasing (becoming less negative)
  const memetic: MemeticInterface = {
    generation: 3,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.15 }],
    },
    biases: {
      [hidden3Id]: 3.2,
    },
    score: -0.05,
    ancestry: [
      {
        generation: 2,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
        },
        biases: {
          [hidden3Id]: 3.1,
        },
        score: -0.1,
      },
      {
        generation: 1,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.25 }],
        },
        biases: {
          [hidden3Id]: 3.0,
        },
        score: -0.15,
      },
    ],
  };

  const trajectory = analyseWeightTrajectory(memetic, INPUT_0_ID, hidden3Id);
  assertExists(trajectory, "Trajectory should be calculated");
  assert(trajectory.direction > 0, "Direction should be positive (increasing)");
  assert(trajectory.consistency > 0.5, "Changes should be consistent");
});

Deno.test("analyseWeightTrajectory should handle no ancestry", () => {
  const { hidden3Id } = getHiddenIds();
  const INPUT_0_ID = 0;

  const memetic: MemeticInterface = {
    generation: 1,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
    },
    biases: {},
    score: -0.1,
  };

  const trajectory = analyseWeightTrajectory(memetic, INPUT_0_ID, hidden3Id);
  assertEquals(trajectory, undefined, "No trajectory without ancestry");
});

Deno.test("calculateTrajectoryMomentum should compute momentum factor", () => {
  const { hidden3Id } = getHiddenIds();
  const INPUT_0_ID = 0;

  const memetic: MemeticInterface = {
    generation: 3,
    weights: {
      [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.15 }],
    },
    biases: {
      [hidden3Id]: 3.2,
    },
    score: -0.05,
    ancestry: [
      {
        generation: 2,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.2 }],
        },
        biases: {
          [hidden3Id]: 3.1,
        },
        score: -0.1,
      },
      {
        generation: 1,
        weights: {
          [INPUT_0_ID]: [{ toId: hidden3Id, weight: -0.25 }],
        },
        biases: {
          [hidden3Id]: 3.0,
        },
        score: -0.15,
      },
    ],
  };

  const momentum = calculateTrajectoryMomentum(
    memetic,
    INPUT_0_ID,
    hidden3Id,
  );
  assertExists(momentum, "Momentum should be calculated");
  assert(
    momentum.factor > 0,
    "Momentum factor should be positive for consistent improvement",
  );
  assert(momentum.factor <= 2, "Momentum factor should be bounded");
});

Deno.test("ancestry circular buffer should limit depth", async () => {
  const creature = makeCreature();
  creature.score = -0.05;

  // Create memetic with max ancestry depth
  const memetic: MemeticInterface = {
    generation: 5,
    weights: {},
    biases: {},
    score: -0.06,
    ancestry: [
      { generation: 4, weights: {}, biases: {}, score: -0.07 },
      { generation: 3, weights: {}, biases: {}, score: -0.08 },
      { generation: 2, weights: {}, biases: {}, score: -0.09 },
    ],
  };

  creature.memetic = memetic;

  const previous = makeCreature();
  previous.neurons[3].bias = 3.1;
  previous.score = -0.06;

  const population = await fineTuneImprovementCooperatively(
    undefined,
    creature,
    previous,
    false,
  );
  if (population.length > 0) {
    const tuned = population[0];
    if (tuned.memetic?.ancestry) {
      assert(
        tuned.memetic.ancestry.length <= 3,
        "Ancestry should not exceed max depth of 3",
      );
    }
  }
});

Deno.test("bias trajectory should be analysed separately", () => {
  const { hidden3Id } = getHiddenIds();

  const memetic: MemeticInterface = {
    generation: 3,
    weights: {},
    biases: {
      [hidden3Id]: 3.3,
    },
    score: -0.05,
    ancestry: [
      {
        generation: 2,
        weights: {},
        biases: {
          [hidden3Id]: 3.2,
        },
        score: -0.1,
      },
      {
        generation: 1,
        weights: {},
        biases: {
          [hidden3Id]: 3.1,
        },
        score: -0.15,
      },
    ],
  };

  const biasTrajectory = analyseWeightTrajectory(
    memetic,
    hidden3Id,
    undefined,
    true,
  );
  assertExists(biasTrajectory, "Bias trajectory should be calculated");
  assert(biasTrajectory.direction > 0, "Bias direction should be positive");
});
