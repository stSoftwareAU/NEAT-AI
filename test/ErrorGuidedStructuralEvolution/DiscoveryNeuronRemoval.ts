/**
 * What discovery says would make up for a removed neuron is applied (Issue
 * #1691): the weight of a correlated neuron that stays, or the exact bias of
 * each neuron that listened to a constant.
 */

import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { coordinate } from "../discovery/_oneChange.ts";

Deno.test("removal in a plan: variance candidate bumps the survivor weight before removal", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    forwardOnly: true,
    semanticVersion: "3.2.1",
    neurons: [
      {
        uuid: "hidden-r",
        id: 5001,
        type: "hidden",
        squash: IDENTITY.NAME,
        bias: 0,
      },
      {
        uuid: "hidden-s",
        id: 5002,
        type: "hidden",
        squash: IDENTITY.NAME,
        bias: 0,
      },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-r", weight: 0.2 },
      { fromUUID: "input-0", toUUID: "hidden-s", weight: 0.3 },
      { fromUUID: "hidden-r", toUUID: "output-0", weight: 2.0 },
      { fromUUID: "hidden-s", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.05 },
    ],
  });

  const candidate: CoordinatedStructuralCandidate = {
    type: "coordinated_structural",
    expectedCreatureScoreGain: 0.01,
    operations: [{ type: "removeNeuron", neuronUuid: "hidden-r" }],
    removeNeuronCompensation: {
      targetNeuronUuid: "output-0",
      survivorNeuronUuid: "hidden-s",
      deltaWeight: 3.0,
      sampleCount: 5,
      candidateVariance: 4.5,
      survivorVariance: 2.0,
      covariance: 3.0,
      correlation: 1.0,
      biasOnlyResidualVariance: 18.0,
      redistributedResidualVariance: 0.0,
      varianceRecovered: 18.0,
      fullyCompensable: true,
    },
  };

  const mutated = coordinate(creature, candidate);
  const exported = mutated.exportJSON();

  assertEquals(exported.neurons.some((n) => n.uuid === "hidden-r"), false);
  const survivorSynapse = exported.synapses.find(
    (s) => s.fromUUID === "hidden-s" && s.toUUID === "output-0",
  );
  assert(survivorSynapse, "survivor synapse should survive removal");
  assertAlmostEquals(survivorSynapse!.weight, 3.5, 1e-6);
});

Deno.test("removal in a plan: constant candidate folds bias deltas before removal", () => {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    forwardOnly: true,
    semanticVersion: "3.2.1",
    neurons: [
      {
        uuid: "hidden-c",
        id: 5001,
        type: "hidden",
        squash: IDENTITY.NAME,
        bias: 0,
      },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0.3 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-c", weight: 0.2 },
      { fromUUID: "hidden-c", toUUID: "output-0", weight: 2.0 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.05 },
    ],
  });

  const candidate: CoordinatedStructuralCandidate = {
    type: "coordinated_structural",
    expectedCreatureScoreGain: 0.01,
    operations: [{ type: "removeNeuron", neuronUuid: "hidden-c" }],
    constantNeuronBiasFold: {
      constantActivation: 3.0,
      activationVariance: 0.0,
      maxResidual: 0.0,
      foldedTargets: [{ targetNeuronUuid: "output-0", biasDelta: 6.0 }],
    },
  };

  const mutated = coordinate(creature, candidate);
  const exported = mutated.exportJSON();

  assertEquals(exported.neurons.some((n) => n.uuid === "hidden-c"), false);
  const out = exported.neurons.find((n) => n.uuid === "output-0")!;
  // 0.3 + 6.0 = 6.3 folded exactly onto the output bias.
  assertAlmostEquals(out.bias ?? 0, 6.3, 1e-6);
});
