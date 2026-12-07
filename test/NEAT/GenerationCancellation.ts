import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import {
  computeFirstGenerationDeadlineTS,
  computeHardDeadlineTS,
  computeWatchdogDeadlineEpochMS,
  DEFAULT_WATCHDOG_MARGIN_MS,
} from "@neat/HardDeadline.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";

Deno.test("a six-minute run retains its 36-minute first generation and five-minute watchdog margin", () => {
  assertEquals(computeHardDeadlineTS(0, 6), 720_000);
  assertEquals(computeFirstGenerationDeadlineTS(0, 6), 2_160_000);
  assertEquals(
    computeWatchdogDeadlineEpochMS(0, 2_160_000, 0, DEFAULT_WATCHDOG_MARGIN_MS),
    2_460_000,
  );
});

function scoredNeat(): Neat {
  const seed = Creature.fromJSON(buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 1500,
    synapses: 10500,
    seed: 4219,
  }));
  const neat = new Neat(8, 4, {
    seed: 4219,
    populationSize: 4,
    elitism: 2,
    trainPerGen: 0,
    discoverySampleRate: 0,
    creativeThinkingConnectionCount: 0,
    mutationRate: 1,
    mutationAmount: 2,
  }, []);
  neat.population = Array.from({ length: 4 }, (_, i) => {
    const creature = seed.shallowClone();
    creature.synapses[0].weight += i * 0.01;
    delete creature.uuid;
    CreatureUtil.makeUUID(creature);
    creature.score = 0.9 - i * 0.1;
    addTag(creature, "error", "0.1");
    addTag(creature, "score", String(creature.score));
    return creature;
  });
  return neat;
}

Deno.test("evolve: cancellation during deduplication preserves the committed population", async () => {
  const neat = scoredNeat();
  const committed = neat.population;
  const before = committed.map((creature) => creature.exportJSON());
  let cancelled = false;
  neat.setPhaseObserver((phase) => {
    if (phase === "deduplication" && !cancelled) {
      cancelled = true;
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
    }
  });
  await neat.evolve();
  assertEquals(cancelled, true, "the fixture must reach deduplication");
  assertEquals(neat.terminationReason, "first-generation-wedged");
  assert(
    neat.population === committed,
    "abandoned generation replaced the committed population",
  );
  assertEquals(
    neat.population.map((creature) => creature.exportJSON()),
    before,
  );
  assertEquals(neat.generationsCompleted, 0);
});

Deno.test("evolve: a cancelled breeding completion does not read creatures already disposed by teardown", async () => {
  const neat = scoredNeat();
  let cancelled = false;
  neat.setPhaseObserver((phase) => {
    if (phase === "breeding" && !cancelled) {
      cancelled = true;
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
      for (const creature of neat.population) creature.dispose();
    }
  });
  const result = await neat.evolve();
  assertEquals(cancelled, true);
  assertEquals(result.fittest.neurons.length, 1512);
  assertEquals(neat.generationsCompleted, 0);
});
