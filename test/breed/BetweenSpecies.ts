/**
 * Crosses two parents of different species in the way a test names. Core picks
 * the way by its first random number (Issue #4479).
 */
import { Offspring } from "@architecture/Offspring.ts";
import type { Creature } from "@creature";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

function breedWith(
  firstDraw: number,
  mother: Creature,
  father: Creature,
): Creature | undefined {
  const rng = getRandomNumberGenerator();
  let next: number | undefined = firstDraw;
  setRandomNumberGenerator({
    seeded: rng.seeded,
    seed: rng.seed,
    random() {
      const draw = next ?? rng.random();
      next = undefined;
      return draw;
    },
    randomInt: (min, max) => rng.randomInt(min, max),
    choice: (items) => rng.choice(items),
  });
  try {
    return Offspring.breed(mother, father, {
      geneticCompatibilityThreshold: 0.3,
      interSpeciesCrossoverThreshold: 0.1,
    });
  } finally {
    setRandomNumberGenerator(rng);
  }
}

/** The mother with a piece of the father planted in her. */
export function subgraphTransplant(mother: Creature, father: Creature) {
  return breedWith(0, mother, father);
}

/** The mother with some of the father's weights blended into hers. */
export function inputWeightCrossover(mother: Creature, father: Creature) {
  return breedWith(0.5, mother, father);
}
