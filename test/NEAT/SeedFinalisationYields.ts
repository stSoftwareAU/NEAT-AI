/**
 * Issue #4283: the population-seed boundary finalises creatures cooperatively.
 *
 * `Neat.populatePopulation` finalises the imported creatures and the primary
 * seed through `finaliseExactZero`. The batch yields between creatures through
 * the run's EvolutionWork, labels each one `seed-finalise` so a watchdog breach
 * names it, and stops when the run is abandoned. The deferred warm-up seed
 * batch behaves the same way once the seed warm-up structural lock lifts.
 *
 * The seeded population is built from the committed `europa.json` fixture,
 * which carries one exact-zero edge (`input-2 -> europa:hidden-0002`).
 */
import { assert, assertEquals } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  creatureForDataset,
  WARMUP_GENERATIONS_TAG,
} from "@architecture/CreatureFactory.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { Neat } from "@neat/Neat.ts";
import { initWasmForTests } from "../_initWasm.ts";

const EUROPA_URL = new URL(
  "../fixtures/cross-species/europa.json",
  import.meta.url,
);

const WARMUP_GENERATIONS = 2;

/** Load the committed cross-species fixture as an export. */
async function loadEuropa(): Promise<CreatureExport> {
  return JSON.parse(await Deno.readTextFile(EUROPA_URL)) as CreatureExport;
}

/** Count exact-zero synapse weights on a creature. */
function zeroWeights(creature: Creature): number {
  return creature.synapses.filter((synapse) => synapse.weight === 0).length;
}

/** The `progress=` value of each `seed-finalise` label, in order. */
function progressOf(labels: readonly string[]): string[] {
  return labels.map((label) =>
    label.match(/ progress=(\S+)/)?.[1] ?? "missing"
  );
}

/**
 * Records with a dead input: `input[1]` is the same value in every row, so
 * `creatureForDataset` zeroes every synapse sourced from it.
 */
function deadInputRecords(): DataRecordInterface[] {
  const records: DataRecordInterface[] = [];
  for (let i = 0; i < 12; i++) {
    records.push({
      input: new Float32Array([i / 12, 0.5]),
      output: new Float32Array([i / 12]),
    });
  }
  return records;
}

Deno.test(
  "populatePopulation yields between imported creatures and labels each one (Issue #4283)",
  async () => {
    await initWasmForTests();
    const europa = await loadEuropa();
    // Each read advances 20 ms, so every cooperative boundary takes a task turn.
    let t = 0;
    const clock = { now: () => (t += 20), startMS: 0 };
    const neat = new Neat(
      europa.input,
      europa.output,
      {
        populationSize: 4,
        creatures: [
          structuredClone(europa),
          structuredClone(europa),
          structuredClone(europa),
        ],
      },
      [],
      undefined,
      clock,
    );
    const imports = [...neat.population];
    const seed = new Creature(europa.input, europa.output, {
      layers: [{ count: 3 }],
    });

    const seedLabels: string[] = [];
    const seen: { whenTimerRan?: number } = {};
    neat.setPhaseObserver((_phase, operation) => {
      if (!operation?.startsWith("operation=seed-finalise")) return;
      seedLabels.push(operation);
      if (seedLabels.length === 1) {
        setTimeout(() => {
          seen.whenTimerRan = seedLabels.length;
        }, 0);
      }
    });

    await neat.populatePopulation(seed);

    assertEquals(progressOf(seedLabels), ["1/4", "2/4", "3/4", "4/4"]);
    for (const label of seedLabels) {
      assert(
        label.includes("neurons="),
        `each seed-finalise label must name the creature; got ${label}`,
      );
    }
    assert(
      seen.whenTimerRan !== undefined,
      "a task turn must run while the batch is in progress",
    );
    assert(
      seen.whenTimerRan < 3,
      `the timer must run between two imported creatures, not after the last import or the seed; ran at ${seen.whenTimerRan}`,
    );

    // The batch still finalises every imported creature.
    for (const creature of imports) {
      assert(
        !creature.synapses.some((synapse) => synapse.weight === 0),
        "every imported creature must be finalised",
      );
    }
  },
);

Deno.test(
  "an abandoned run stops seed finalisation mid-batch (Issue #4283)",
  async () => {
    await initWasmForTests();
    const europa = await loadEuropa();
    let t = 0;
    const clock = { now: () => (t += 20), startMS: 0 };
    const neat = new Neat(
      europa.input,
      europa.output,
      {
        populationSize: 4,
        creatures: [
          structuredClone(europa),
          structuredClone(europa),
          structuredClone(europa),
        ],
      },
      [],
      undefined,
      clock,
    );
    const imports = [...neat.population];
    const seed = new Creature(europa.input, europa.output, {
      layers: [{ count: 3 }],
    });
    // Control: the third import carries the exact-zero edge before the call.
    assert(
      zeroWeights(imports[2]) > 0,
      "control: the third import must start with an exact-zero edge",
    );

    const seedLabels: string[] = [];
    neat.setPhaseObserver((_phase, operation) => {
      if (!operation?.startsWith("operation=seed-finalise")) return;
      seedLabels.push(operation);
      // Abandoning the run is what shedInFlightWork does.
      if (operation.includes("progress=2/4")) neat.abandonEpoch++;
    });

    await neat.populatePopulation(seed);

    assertEquals(progressOf(seedLabels), ["1/4", "2/4"]);
    assertEquals(zeroWeights(imports[0]), 0, "import 1 must be finalised");
    assertEquals(zeroWeights(imports[1]), 0, "import 2 must be finalised");
    assert(
      zeroWeights(imports[2]) > 0,
      "import 3 must not be finalised after the run is abandoned",
    );
  },
);

Deno.test(
  "finaliseDeferredWarmupSeeds labels each deferred seed and stops when the run is abandoned (Issue #4283)",
  async () => {
    await initWasmForTests();

    /** A warm-up seed and a population of two imports plus the seed. */
    const warmNeat = () => {
      const seed = creatureForDataset(deadInputRecords(), {
        warmupGenerations: WARMUP_GENERATIONS,
      });
      assertEquals(
        getTag(seed, WARMUP_GENERATIONS_TAG),
        String(WARMUP_GENERATIONS),
        "the dataset seed must carry the warm-up tag",
      );
      const neat = new Neat(2, 1, {
        populationSize: 3,
        creatures: [
          new Creature(2, 1, { layers: [{ count: 2 }] }).exportJSON(),
          new Creature(2, 1, { layers: [{ count: 2 }] }).exportJSON(),
        ],
      }, []);
      return { neat, seed, deferredZeros: zeroWeights(seed) };
    };

    // Abandoned mid-batch: the seed keeps its zeros.
    const abandoned = warmNeat();
    assert(
      abandoned.deferredZeros > 0,
      "fixture must defer at least one zeroed dead-input edge",
    );
    await abandoned.neat.populatePopulation(abandoned.seed);
    assertEquals(
      zeroWeights(abandoned.neat.population[0]),
      abandoned.deferredZeros,
      "the lock is active, so the seed's zeroed edges must be kept",
    );

    // The lock lifts.
    abandoned.neat.currentGeneration = WARMUP_GENERATIONS + 1;
    const abandonedLabels: string[] = [];
    abandoned.neat.setPhaseObserver((_phase, operation) => {
      if (!operation?.startsWith("operation=seed-finalise")) return;
      abandonedLabels.push(operation);
      if (operation.includes("progress=1/3")) abandoned.neat.abandonEpoch++;
    });
    const abandonedFinished = await abandoned.neat.finaliseDeferredWarmupSeeds(
      abandoned.neat.evolutionWork("untracked", abandoned.neat.abandonEpoch),
    );
    assertEquals(abandonedFinished, false, "an abandoned run must not finish");
    assertEquals(progressOf(abandonedLabels), ["1/3"]);
    assertEquals(
      zeroWeights(abandoned.neat.population[0]),
      abandoned.deferredZeros,
      "the abandoned batch must not finalise the seed",
    );

    // Control: the same setup with no abandon finalises everything.
    const control = warmNeat();
    await control.neat.populatePopulation(control.seed);
    assertEquals(
      zeroWeights(control.neat.population[0]),
      control.deferredZeros,
      "control: the lock is active, so the seed's zeroed edges must be kept",
    );
    control.neat.currentGeneration = WARMUP_GENERATIONS + 1;
    const controlLabels: string[] = [];
    control.neat.setPhaseObserver((_phase, operation) => {
      if (!operation?.startsWith("operation=seed-finalise")) return;
      controlLabels.push(operation);
    });
    const controlFinished = await control.neat.finaliseDeferredWarmupSeeds(
      control.neat.evolutionWork("untracked", control.neat.abandonEpoch),
    );
    assertEquals(
      controlFinished,
      true,
      "a run that is not abandoned must finish",
    );
    assertEquals(progressOf(controlLabels), ["1/3", "2/3", "3/3"]);
    assertEquals(
      zeroWeights(control.neat.population[0]),
      0,
      "control: the seed's zeroed edges must be finalised",
    );
  },
);

Deno.test(
  "evolve: a run abandoned during deferred seed finalisation never starts fitness (Issue #4283)",
  async () => {
    await initWasmForTests();
    const seed = creatureForDataset(deadInputRecords(), {
      warmupGenerations: WARMUP_GENERATIONS,
    });
    const deferredZeros = zeroWeights(seed);
    assert(deferredZeros > 0, "fixture must defer a zeroed dead-input edge");
    const neat = new Neat(2, 1, {
      populationSize: 3,
      creatures: [
        new Creature(2, 1, { layers: [{ count: 2 }] }).exportJSON(),
        new Creature(2, 1, { layers: [{ count: 2 }] }).exportJSON(),
      ],
    }, []);
    await neat.populatePopulation(seed);
    const before = [...neat.population];

    // The next generation lifts the lock, so evolve() runs the deferred batch.
    neat.currentGeneration = WARMUP_GENERATIONS;
    const phases: string[] = [];
    neat.setPhaseObserver((phase, operation) => {
      phases.push(phase);
      if (operation?.startsWith("operation=seed-finalise")) {
        // Abandoning the run is what shedInFlightWork does.
        neat.abandonEpoch++;
      }
    });

    const result = await neat.evolve();

    assert(phases.includes("untracked"), "the batch must have been reached");
    assert(
      !phases.includes("fitness"),
      "an abandoned run must not start fitness",
    );
    assertEquals(
      result.constructionAbandoned,
      true,
      "the generation must settle as abandoned, not banked",
    );
    assert(
      neat.population.length === before.length &&
        neat.population.every((c, i) => c === before[i]),
      "the population must be left untouched",
    );
    assert(
      neat.population.every((c) => c.score === undefined),
      "no creature may have been evaluated",
    );
    assertEquals(
      zeroWeights(neat.population[0]),
      deferredZeros,
      "the abandoned batch must not finalise the seed",
    );
  },
);
