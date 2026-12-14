/**
 * Issue #4267: the population-seed boundary finalises imported creatures.
 *
 * A legacy genome loaded from `config.creatures` can still carry exact-zero
 * edges that no earlier producer removed. `Neat.populatePopulation` finalises
 * the imported creatures (and the primary seed) once, before UUID
 * deduplication and scoring, through NEAT-AI-core's narrow `exactZero` mode.
 *
 * The seeded population is built from the committed `europa.json` fixture,
 * which carries one exact-zero edge (`input-2 -> europa:hidden-0002`).
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { Neat } from "@neat/Neat.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { initWasmForTests } from "../_initWasm.ts";

const EUROPA_URL = new URL(
  "../fixtures/cross-species/europa.json",
  import.meta.url,
);

/** Load the committed cross-species fixture as an export. */
async function loadEuropa(): Promise<CreatureExport> {
  return JSON.parse(await Deno.readTextFile(EUROPA_URL)) as CreatureExport;
}

/** The UUIDs of every neuron in an export, in a stable order. */
function neuronUuids(exported: CreatureExport): string[] {
  return exported.neurons
    .map((neuron) => neuron.uuid)
    .filter((uuid): uuid is string => typeof uuid === "string")
    .sort();
}

/** The weights of every synapse in an export. */
function weights(exported: CreatureExport): number[] {
  return exported.synapses.map((synapse) => synapse.weight);
}

/** Find the seeded member descending from the europa fixture. */
function findEuropaMember(population: Creature[]): Creature | undefined {
  return population.find((creature) =>
    creature.neurons.some((neuron) => neuron.uuid === "europa:hidden-0000")
  );
}

/** A tiny data directory of `4` inputs / `2` outputs for scoring. */
function createDataDir(): string {
  const records: DataRecordInterface[] = [];
  for (let i = 0; i < 8; i++) {
    records.push({
      input: new Float32Array([i / 8, 1 - i / 8, i % 3, 0.5]),
      output: new Float32Array([i / 8, 1 - i / 8]),
    });
  }
  return makeDataDir(records, 2000);
}

Deno.test(
  "populatePopulation finalises a legacy import before deduplication and scoring",
  async () => {
    await initWasmForTests();
    const europa = await loadEuropa();
    assert(
      weights(europa).includes(0),
      "fixture must carry an exact-zero edge",
    );
    const originalNeuronUuids = neuronUuids(europa);

    // One imported creature plus the seed fills a population of two, so the
    // seeded population is exactly [seed, import] before deduplication.
    const neat = new Neat(europa.input, europa.output, {
      populationSize: 2,
      creatures: [structuredClone(europa)],
    }, []);
    const seed = new Creature(europa.input, europa.output, {
      layers: [{ count: 3 }],
    });

    await neat.populatePopulation(seed);

    const seeded = findEuropaMember(neat.population);
    assert(seeded, "the imported creature must be seeded");

    // The seeded import must carry no exact-zero edge — proof the boundary
    // finalised the legacy genome rather than passing it through.
    const exported = seeded.exportJSON();
    const seededWeights = weights(exported);
    assert(
      !seededWeights.some((weight) => weight === 0),
      `the seeded import must be finalised; got ${seededWeights.join(", ")}`,
    );
    assertEquals(
      neuronUuids(exported),
      originalNeuronUuids,
      "finalisation must not change any neuron UUID",
    );

    // And its identity is the post-finalisation identity, not the raw genome's.
    const expected = Creature.fromJSON(structuredClone(europa), false);
    finaliseExactZero(expected);
    assertEquals(
      CreatureUtil.makeUUID(seeded),
      CreatureUtil.makeUUID(expected),
      "the seeded import must carry the post-finalisation identity",
    );
  },
);

Deno.test(
  "the creature scored after seeding is the finalised one",
  async () => {
    await initWasmForTests();
    const europa = await loadEuropa();
    const dataDir = createDataDir();
    const workers = [new WorkerHandler(dataDir, "MSE", true)];

    try {
      const neat = new Neat(europa.input, europa.output, {
        populationSize: 2,
        creatures: [structuredClone(europa)],
      }, workers);
      neat.setDataDir(dataDir);
      const seed = new Creature(europa.input, europa.output, {
        layers: [{ count: 3 }],
      });

      await neat.populatePopulation(seed);

      const seeded = findEuropaMember(neat.population);
      assert(seeded, "the imported creature must be seeded");

      // The creature about to be scored carries no exact-zero edge.
      const seededWeights = weights(seeded.exportJSON());
      assert(
        !seededWeights.some((weight) => weight === 0),
        `the scored creature must be finalised; got ${
          seededWeights.join(", ")
        }`,
      );

      const expected = Creature.fromJSON(structuredClone(europa), false);
      finaliseExactZero(expected);
      const postFinalisationUuid = CreatureUtil.makeUUID(expected);
      assertEquals(
        CreatureUtil.makeUUID(seeded),
        postFinalisationUuid,
        "the creature awaiting scoring must be the finalised import",
      );

      // The scorer entry the seed path uses: the first generation's sweep.
      await neat.fitness.calculate(neat.population);

      assert(
        seeded.score !== undefined,
        "the scored population member must carry a score",
      );
      assertEquals(
        CreatureUtil.makeUUID(seeded),
        postFinalisationUuid,
        "the scored creature must still be the finalised one",
      );
    } finally {
      await Promise.all(
        workers.map((worker) => worker.waitUntilReady().catch(() => {})),
      );
      for (const worker of workers) worker.terminate();
    }
  },
);
