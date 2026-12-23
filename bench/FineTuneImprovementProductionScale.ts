/**
 * Issue #4096 — Benchmark: one fine-tune population at production scale.
 *
 * `FindTunePopulation.make` calls `fineTuneImprovementCooperatively`
 * (`src/blackbox/FineTune.ts`) several times per generation on the main thread.
 * Its cost sits inside the `evolve()` window that the `[Timing]` line and the
 * watchdog phases do not otherwise itemise. This bench drives
 * `fineTuneImprovementCooperatively` directly on a seeded GRQ-shaped creature
 * at two sizes, with popSize 1 and 4:
 *
 * - 5,300 neurons (the GRQ lineage's working size, `HIDDEN_LAYERS`)
 * - 10,588 neurons (`HIDDEN_LAYERS` with every layer doubled)
 *
 * The previous fittest is a clone of the base creature. The fittest is a second
 * clone with 40 synapse weights nudged by +0.01, so the score gap is real but
 * the step is small. Each creature is built once per size, outside the bench
 * function, so the reported time is the `fineTuneImprovementCooperatively` call
 * alone.
 *
 * Run with:
 *   deno bench -A bench/FineTuneImprovementProductionScale.ts
 */

import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { fineTuneImprovementCooperatively } from "@blackbox/FineTune.ts";
import {
  buildNetwork,
  HIDDEN_LAYERS,
  INPUT_COUNT,
  MAX_FAN_OUT,
  OUTPUT_COUNT,
  seededRandom,
} from "./_productionScaleCreature.ts";

const NUDGED_SYNAPSES = 40;
const NUDGE = 0.01;
const POP_SIZES: readonly number[] = [1, 4];

function build(layers: readonly number[]): Creature {
  const base = Creature.fromJSON(
    buildNetwork(
      seededRandom(4096),
      INPUT_COUNT,
      OUTPUT_COUNT,
      layers,
      MAX_FAN_OUT,
    ),
  );
  base.fix({ forwardOnly: true });
  delete base.uuid;
  CreatureUtil.makeUUID(base);
  return base;
}

function register(name: string, layers: readonly number[]): void {
  const base = build(layers);

  const previous = Creature.fromJSON(base.exportJSON());

  const fittest = Creature.fromJSON(base.exportJSON());
  const rng = seededRandom(1);
  const synapses = fittest.synapses;
  for (let i = 0; i < NUDGED_SYNAPSES; i++) {
    const index = Math.floor(((rng() + 1) / 2) * (synapses.length - 1));
    synapses[index].weight += NUDGE;
  }
  delete fittest.uuid;
  CreatureUtil.makeUUID(previous);
  CreatureUtil.makeUUID(fittest);
  previous.score = 0.4;
  fittest.score = 0.41;

  for (const popSize of POP_SIZES) {
    Deno.bench({
      name: `${name}, popSize ${popSize}`,
      group: "fineTuneImprovement",
      n: 1,
      warmup: 0,
      fn: async () => {
        await fineTuneImprovementCooperatively(
          undefined,
          fittest,
          previous,
          false,
          popSize,
          false,
        );
      },
    });
  }
}

register("5,300 neurons", HIDDEN_LAYERS);
register(
  "10,588 neurons",
  HIDDEN_LAYERS.map((n) => n * 2),
);
