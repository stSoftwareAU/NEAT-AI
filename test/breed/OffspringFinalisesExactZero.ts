/**
 * Issue #4267: standard crossover finalises exact-zero edges.
 *
 * `Offspring.breed` copies parent synapse weights verbatim, so an exact-zero
 * edge either parent carries survives into the child unless the breed batch
 * ends in NEAT-AI-core's narrow `exactZero` finalisation. The child handed to
 * scoring must therefore carry no `0` / `-0` weight.
 */
import { assert } from "@std/assert";
import { Offspring } from "@architecture/Offspring.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { makeExactZeroEdgeCreature } from "../fixtures/SimpleCreatures.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** Weights surviving into a creature, read from its live synapses. */
function weights(creature: { synapses: { weight: number }[] }): number[] {
  return creature.synapses.map((synapse) => synapse.weight);
}

Deno.test(
  "Offspring.breed finalises exact-zero edges inherited from a parent",
  async () => {
    await initWasmForTests();
    const mother = makeExactZeroEdgeCreature({ hiddenOutputWeight: 0.5 });
    const father = makeExactZeroEdgeCreature({
      inputHiddenWeight: 0.7,
      hiddenOutputWeight: 0.9,
    });

    // Setup: both parents carry the shared exact-zero edge.
    assert(
      weights(mother).includes(0),
      "fixture mother must carry an exact-zero edge",
    );
    assert(
      weights(father).includes(0),
      "fixture father must carry an exact-zero edge",
    );

    const previous = getRandomNumberGenerator();
    setRandomNumberGenerator(createSeededRng(4267));
    try {
      // Crossover may legitimately reject an offspring identical to a parent;
      // retry a few times so the assertion always runs against a real child.
      let offspring: ReturnType<typeof Offspring.breed>;
      for (let attempt = 0; attempt < 20; attempt++) {
        offspring = Offspring.breed(mother, father, { forwardOnly: true });
        if (offspring) break;
      }
      assert(offspring, "expected crossover to produce a distinct offspring");

      offspring.validate({ forwardOnly: true });
      const surviving = weights(offspring);
      assert(
        !surviving.some((weight) => weight === 0),
        `no 0/-0 weight may survive into the scored child; got ${
          surviving.join(", ")
        }`,
      );
    } finally {
      setRandomNumberGenerator(previous);
    }
  },
);
