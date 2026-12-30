/**
 * How long a generation's scores take (Issue #4506): in the library on one lane and
 * on four, and in one call of the scorer program where there is one.
 *
 * Run with:
 *   deno bench -A bench/PopulationScoring.ts
 */
import { makeDataDir } from "@architecture/DataSet.ts";
import { Fitness } from "@architecture/Fitness.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { resolveRustScorerBinary } from "../test/score/NativeScorerFixtures.ts";

const INPUTS = 20;
const OUTPUTS = 4;
const RECORDS = 1_000;

setRandomNumberGenerator(createSeededRng(4506));
const row = (length: number, at: number) =>
  new Float32Array(length).map((_, i) => Math.sin(at * (i + 1)));
const data = makeDataDir(
  Array.from({ length: RECORDS }, (_, at) => ({
    input: row(INPUTS, at),
    output: row(OUTPUTS, at + 1),
  })),
  RECORDS / 5,
);
const population = Array.from({ length: 40 }, (_, at) => {
  const layers = [{ count: 10 + at }, { count: 10 }];
  const creature = new Creature(INPUTS, OUTPUTS, { layers });
  CreatureUtil.makeUUID(creature);
  return creature;
});
addEventListener("unload", () => Deno.removeSync(data, { recursive: true }));

function bench(name: string, lanes: number, binaryPath?: string) {
  const rustScorer = { enabled: binaryPath !== undefined, binaryPath };
  const config = createNeatConfig({ rustScorer });
  const threads = new EvolutionThreads({ threads: lanes, long: 1 });
  const workers = Array.from(
    { length: lanes },
    () => new WorkerHandler(data, "MSE", threads),
  );
  const fitness = new Fitness(workers, config);
  Deno.bench({
    name,
    group: "population",
    baseline: lanes === 1,
    async fn() {
      for (const creature of population) creature.score = undefined;
      await fitness.calculate(population);
    },
  });
}

bench("the library, 1 lane", 1);
bench("the library, 4 lanes", 4);
const binaryPath = resolveRustScorerBinary();
if (binaryPath) bench("the scorer program", 4, binaryPath);
