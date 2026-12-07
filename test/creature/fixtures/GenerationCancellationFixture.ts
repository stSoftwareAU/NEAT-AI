/** Real evolution and teardown, run only in an externally bounded child. */
import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { evolveDir } from "@creature/CreatureTraining.ts";
import { armEventLoopWatchdog } from "@neat/EventLoopWatchdog.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Genus } from "@neat/Genus.ts";
import type { Neat } from "@neat/Neat.ts";
import { buildLargeCreatureJSON } from "../../fixtures/LargeCreatureFixture.ts";

async function main(): Promise<void> {
  const mode = Deno.args[0];
  assert(
    ["breeding-yield", "breeding", "mutation", "deduplication", "normal"]
      .includes(mode),
  );
  const seed = Creature.fromJSON(buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 1500,
    synapses: 10500,
    seed: 4219,
  }));
  seed.fix({ forwardOnly: true });
  if (mode === "breeding-yield") {
    const config = createNeatConfig({ seed: 4219 });
    const genus = new Genus();
    for (let i = 0; i < 3; i++) {
      const parent = seed.shallowClone();
      for (const synapse of parent.synapses) synapse.weight += i * 0.1;
      delete parent.uuid;
      CreatureUtil.makeUUID(parent);
      parent.score = 0.9 - i * 0.1;
      genus.addCreature(parent);
    }
    let timerRan = false;
    const timer = setTimeout(() => timerRan = true, 0);
    try {
      const offspring = await new ParallelBreeding(genus, config).breedBatch(6);
      assert(timerRan, "consecutive breeds starved the event loop");
      assert(offspring.length > 0, "the batch must breed real offspring");
      console.log("breeding-yield-result timers-serviced");
    } finally {
      clearTimeout(timer);
    }
    return;
  }
  const seeds = Array.from({ length: 3 }, (_, i) => {
    const clone = seed.shallowClone();
    clone.synapses[0].weight += (i + 1) * 0.1;
    delete clone.uuid;
    return clone.exportJSON();
  });
  const dataDir = makeDataDir([{
    input: new Float32Array(8),
    output: new Float32Array(4),
  }], 2000);
  const store = await Deno.makeTempDir({ prefix: "generation-cancellation-" });
  let neat!: Neat;
  let committed!: Creature[];
  let genomes!: ReturnType<Creature["exportJSON"]>[];
  let armed = false;
  let cancelled = false;
  let lateOperations = 0;
  let enteredOperators = 0;
  try {
    const result = await evolveDir(seed, dataDir, {
      creatures: seeds,
      seed: 4219,
      threads: 1,
      populationSize: 4,
      elitism: 2,
      trainPerGen: 0,
      discoverySampleRate: 0,
      creativeThinkingConnectionCount: 0,
      mutationRate: 1,
      mutationAmount: 20,
      mutation: [Mutation.MOD_WEIGHT],
      iterations: 1,
      timeoutMinutes: 6,
      creatureStore: store,
    }, {
      onNeatReady: (instance) => {
        neat = instance;
        committed = neat.population;
        for (const [index, creature] of committed.entries()) {
          creature.score = 0.9 - index * 0.1;
          addTag(creature, "score", String(creature.score));
          addTag(creature, "error", "0.1");
        }
        genomes = committed.map((c) => c.exportJSON());
      },
      armWatchdog: (options) => {
        const watchdog = armEventLoopWatchdog(options);
        return {
          ...watchdog,
          setPhase: (phase, operation) => {
            watchdog.setPhase(phase, operation);
            if (operation && cancelled) lateOperations++;
            if (operation?.startsWith("operation=mutation-operator:")) {
              enteredOperators++;
            }
            const target = mode === "mutation"
              ? operation?.startsWith("operation=mutation-operator:")
              : phase === mode;
            if (neat && target && !armed) {
              armed = true;
              // A real event-loop callback must interrupt construction before it finishes.
              setTimeout(() => {
                cancelled = true;
                neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
              }, 0);
            }
          },
        };
      },
    });
    if (mode === "normal") {
      assertEquals(result.generation, 1);
      assertEquals(cancelled, false);
    } else {
      assertEquals(cancelled, true, "cancellation callback was starved");
      assertEquals(result.terminationReason, "first-generation-wedged");
      assertEquals(result.generation, 0);
      assertEquals(neat.generationsCompleted, 0);
      assertEquals(lateOperations, 0);
      // Teardown disposes live members; the checkpoint must retain their genomes.
      const saved = [];
      for await (const entry of Deno.readDir(store)) {
        if (entry.name.endsWith(".json")) {
          saved.push(
            JSON.parse(await Deno.readTextFile(`${store}/${entry.name}`)),
          );
        }
      }
      assertEquals(saved.length, genomes.length);
      const keys = (creatures: typeof genomes) =>
        creatures.map((c) =>
          JSON.stringify([c.neurons, c.synapses, c.semanticVersion])
        ).sort();
      assertEquals(keys(saved), keys(genomes));
      if (mode === "mutation") {
        assert(
          enteredOperators >= 1 && enteredOperators < 20,
          "cancellation must stop inside the creature's batch",
        );
      }
    }
    console.log(
      `generation-cancellation-result ${
        JSON.stringify({
          mode,
          generation: result.generation,
          cancelled,
          lateOperations,
        })
      }`,
    );
  } finally {
    await Deno.remove(dataDir, { recursive: true });
    await Deno.remove(store, { recursive: true });
  }
}

if (import.meta.main) await main();
