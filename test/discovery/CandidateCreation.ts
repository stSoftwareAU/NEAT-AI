/**
 * What each of discovery's proposals becomes: one candidate, with its type, its
 * description and what it should gain.
 */

import { assertEquals, assertMatch, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type { CandidateSynapse } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { buildDiscoveryCandidates } from "@discovery/DiscoveryCandidates.ts";
import { NOTHING } from "./_oneChange.ts";

/**
 * Creates a baseline creature for candidate creation tests.
 * Topology: input-0, input-1 → hidden-1 → output-0
 *                               hidden-2 → output-0
 */
function makeBaseCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      {
        type: "hidden",
        uuid: "hidden-1",
        id: 5001,
        squash: "IDENTITY",
        bias: 0,
      },
      {
        type: "hidden",
        uuid: "hidden-2",
        id: 5002,
        squash: "IDENTITY",
        bias: 0.5,
      },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-2", weight: 0.3 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.2 },
      { fromUUID: "hidden-2", toUUID: "output-0", weight: -0.3 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

function synapse(from: string, to: string, weight: number): CandidateSynapse {
  return {
    fromNeuronUuid: from,
    toNeuronUuid: to,
    weight,
    targetNeuronImpact: 0.1,
    expectedCreatureErrorReduction: 0.05,
    expectedCreatureScoreGain: 0.03,
    improvedCount: 5,
    totalCount: 10,
  };
}

/** Each kind of proposal, and what its candidate says of itself. */
const PROPOSALS: {
  found: Partial<DiscoverResult>;
  type: string;
  description: RegExp;
  gain?: number;
  samples?: number;
}[] = [
  {
    found: { addHelpfulSynapses: [synapse("input-0", "hidden-2", 0.4)] },
    type: "add-synapses",
    description: /Added helpful synapse/,
    gain: 0.03,
    samples: 10,
  },
  {
    found: {
      addHelpfulNeurons: [{
        ...synapse("input-0", "output-0", 0),
        incomingWeight: 0.5,
        outgoingWeight: 0.3,
        squash: "TANH",
        bias: 0.1,
      }],
    },
    type: "add-neurons",
    description: /Added neuron/,
    gain: 0.03,
    samples: 10,
  },
  {
    found: {
      candidateSquashes: [{
        neuronUuid: "hidden-1",
        previousSquash: "IDENTITY",
        squash: "TANH",
        expectedCreatureScoreGain: 0.05,
        improvedError: 0.02,
        currentError: 0.1,
      }],
    },
    type: "change-squash",
    description: /Changed activation function/,
    gain: 0.05,
  },
  {
    found: {
      removalCandidates: [{
        neuronUuid: "hidden-2",
        totalError: 0.01,
        impact: 0.0001,
        reason: "low-impact",
      }],
    },
    type: "remove-low-impact",
    description: /Removed neuron/,
  },
  {
    found: {
      removeHarmfulNeurons: [{
        neuronUuid: "hidden-1",
        errorMagnitude: 0.5,
        expectedCreatureScoreGain: 0.1,
        sampleCount: 20,
        averageActivation: 0.3,
      }],
    },
    type: "remove-neuron",
    description: /Removed harmful neuron/,
    gain: 0.1,
    samples: 20,
  },
  {
    found: { removeHarmfulSynapse: synapse("hidden-2", "output-0", -0.3) },
    type: "remove-synapse",
    description: /Removed harmful synapse/,
    gain: 0.03,
    samples: 10,
  },
];

for (const { found, type, description, gain, samples } of PROPOSALS) {
  Deno.test(`a proposal becomes one ${type} candidate`, () => {
    const base = makeBaseCreature();
    const candidates = buildDiscoveryCandidates(
      base,
      { ...NOTHING, ...found },
      { skipCombinedCandidates: true },
    );

    assertEquals(candidates.length, 1);
    const { change, creature } = candidates[0];
    assertEquals(change.type, type);
    assertMatch(change.description ?? "", description);
    assertEquals(change.expectedErrorReduction, gain);
    assertEquals(change.sampleSize, samples);
    creature.validate();
    assertNotEquals(CreatureUtil.makeUUID(creature), base.uuid);
  });
}

Deno.test("no proposals become no candidates", () => {
  const base = makeBaseCreature();
  const empty: DiscoverResult = {
    ID: "test",
    addHelpfulSynapses: [],
    addHelpfulNeurons: [],
    removeHarmfulSynapse: undefined,
    removeHarmfulNeurons: [],
    removalCandidates: [],
    candidateSquashes: [],
  };

  assertEquals(buildDiscoveryCandidates(base, NOTHING), []);
  assertEquals(buildDiscoveryCandidates(base, empty), []);
});

Deno.test("removing a neuron that is not there is no candidate", () => {
  const found = {
    ...NOTHING,
    removalCandidates: [{
      neuronUuid: "hidden-7000",
      totalError: 0.01,
      impact: 0.001,
      reason: "low-impact" as const,
    }],
  };

  assertEquals(buildDiscoveryCandidates(makeBaseCreature(), found), []);
});
