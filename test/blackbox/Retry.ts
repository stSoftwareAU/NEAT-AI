import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import { Creature } from "@creature";
import { fineTuneImprovementCooperatively } from "@blackbox/FineTune.ts";
import { retryCooperatively } from "@blackbox/Retry.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import { getTag } from "@stsoftware/tags/mod";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

function makeCreature() {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", id: 5003, uuid: "hidden-3", squash: "Cosine", bias: 3 },
      {
        type: "hidden",
        id: 5004,
        uuid: "hidden-4",
        squash: "CLIPPED",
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
  };
  const creature = Creature.fromJSON(json);
  creature.validate();

  return creature;
}

function makeFittest() {
  const creature = makeCreature();
  creature.score = -0.1;
  return creature;
}

function makePrevious() {
  const creature = makeCreature();
  creature.neurons[3].bias = 3.1;
  creature.synapses[2].weight = 0.5;
  creature.score = -0.2;

  return creature;
}

/** Fine-tuned candidates with memetic records, half scored above their source. */
async function retryPopulation(): Promise<Creature[]> {
  const fittest = makeFittest();
  const previous = makePrevious();

  const population = await fineTuneImprovementCooperatively(
    undefined,
    fittest,
    previous,
    false,
  );

  assert(population.length > 0);

  population.forEach((creature, indx) => {
    if (indx % 3 === 0) {
      delete creature.memetic;
    }
    if (indx % 2 === 0) {
      assert(previous.score);
      creature.score = previous.score + Math.random();
    } else {
      assert(previous.score);
      creature.score = previous.score - Math.random();
    }
  });

  return population;
}

/** A work controller that is abandoned once it has yielded `limit` times. */
function workAbandonedAfter(
  limit: number,
): EvolutionWork & { yields(): number } {
  let yields = 0;
  return {
    abandoned: () => yields >= limit,
    yield: () => {
      yields++;
      return Promise.resolve();
    },
    report: () => {},
    yields: () => yields,
  };
}

Deno.test("retry", async () => {
  const population = await retryPopulation();

  const retried = await retryCooperatively(population, false, "FORWARD");

  assertEquals(retried.length, 2);
  for (const creature of retried) {
    assertEquals(getTag(creature, "approach"), "retry");
  }
});

Deno.test("retry: a work controller abandoned before the first candidate admits none", async () => {
  const population = await retryPopulation();
  const work = workAbandonedAfter(1);

  const retried = await retryCooperatively(
    population,
    false,
    "FORWARD",
    undefined,
    work,
  );

  assertEquals(retried, []);
  assertEquals(work.yields(), 1);
});

Deno.test("retry: a work controller abandoned part-way returns only the candidates accepted so far", async () => {
  const population = await retryPopulation();
  const work = workAbandonedAfter(2);

  const retried = await retryCooperatively(
    population,
    false,
    "FORWARD",
    undefined,
    work,
  );

  // One candidate step ran between the two yields, so at most one candidate.
  assertEquals(work.yields(), 2);
  assert(retried.length <= 1, `kept ${retried.length} candidates`);
  for (const creature of retried) {
    assertEquals(getTag(creature, "approach"), "retry");
  }
});
