import { assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import { buildDiscoveryCandidates } from "@discovery/DiscoveryCandidates.ts";
import {
  createSeededRng,
  createUnseededRng,
  getRandomNumberGenerator,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/**
 * The Rust library draws discovery's random numbers. A run with a `seed` has to
 * come out the same each time all the same.
 */

/** Runs `work` on the numbers of `rng`. */
function using<T>(rng: RandomNumberGenerator, work: () => T): T {
  const before = getRandomNumberGenerator();
  setRandomNumberGenerator(rng);
  try {
    return work();
  } finally {
    setRandomNumberGenerator(before);
  }
}

/** The UUIDs of the neurons that discovery adds. */
function addedNeurons(): string[] {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [{ type: "output", uuid: "output-0", squash: "TANH", bias: 0.1 }],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.5 }],
  });
  const candidates = buildDiscoveryCandidates(creature, {
    ID: "seeded",
    addHelpfulSynapses: undefined,
    addHelpfulNeurons: [{
      fromNeuronUuid: "input-1",
      toNeuronUuid: "output-0",
      squash: "TANH",
      bias: 0.2,
      incomingWeight: 0.3,
      outgoingWeight: 0.4,
      targetNeuronImpact: 1,
      expectedCreatureErrorReduction: 0.1,
      expectedCreatureScoreGain: 0.1,
      improvedCount: 6,
      totalCount: 7,
    }],
    removeHarmfulSynapse: undefined,
    removeHarmfulNeurons: undefined,
    removalCandidates: undefined,
    candidateSquashes: undefined,
  });
  return candidates.flatMap(({ creature }) =>
    creature.neurons.filter(({ type }) => type === "hidden")
      .map(({ uuid }) => uuid ?? "")
  );
}

Deno.test("a seed gives discovery's new neurons the same UUIDs each time", () => {
  const first = using(createSeededRng(7), addedNeurons);
  assertNotEquals(first, []);
  assertEquals(using(createSeededRng(7), addedNeurons), first);
  assertNotEquals(using(createSeededRng(8), addedNeurons), first);
});

Deno.test("without a seed, discovery's new neurons have new UUIDs each time", () => {
  const first = using(createUnseededRng(), addedNeurons);
  assertNotEquals(using(createUnseededRng(), addedNeurons), first);
});
