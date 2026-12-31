/** Gives a population its scores (Issue #4506). The arithmetic is tested in `neat-ai/src/evolve/`. */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { Fitness } from "@architecture/Fitness.ts";
import { calculate } from "@architecture/Score.ts";
import {
  assertExactScore,
  markScoreFidelity,
  scoreFidelity,
} from "@architecture/ScoreFidelity.ts";
import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Costs } from "@costs";
import { Creature } from "@creature";
import { DatasetError } from "@errors/DatasetError.ts";
import { ScoreFidelityError } from "@errors/ScoreFidelityError.ts";
import { ScorerStrictError } from "@errors/ScorerStrictError.ts";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { Mutator } from "@neat/Mutator.ts";
import { getTag } from "@stsoftware/tags/mod";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { hold } from "../multithreading/_hold.ts";
import { initWasmForTests } from "../_initWasm.ts";

const SCORER = fromFileUrl(
  new URL("../fixtures/scorer/rust_scorer.sh", import.meta.url),
);
const NO_SCORER = { enabled: false };

interface Stage {
  dir: string;
  threads: EvolutionThreads;
  lanes: WorkerHandler[];
  warnings: string[];
}

/** Four records and two lanes, which have ended by the time this has. */
async function onStage(body: (stage: Stage) => Promise<void>) {
  await initWasmForTests();
  const dir = makeDataDir(
    [1, 2, 3, 4].map((value) => ({
      input: new Float32Array([value]),
      output: new Float32Array([value / 2]),
    })),
    2,
  );
  const threads = new EvolutionThreads({ threads: 2, long: 1 });
  const lanes = [1, 2].map(() => new WorkerHandler(dir, "MSE", threads));
  const warnings: string[] = [];
  const logger = getLogger();
  setLogger({
    ...logger,
    warn: (...args: unknown[]) => warnings.push(args.join(" ")),
  });
  try {
    await body({ dir, threads, lanes, warnings });
  } finally {
    for (const lane of lanes) lane.terminate();
    threads.stop();
    setLogger(logger);
    await Deno.remove(dir, { recursive: true });
  }
}

/** The logger is named, for the configuration would set its own otherwise. */
function configOf(options: NeatOptions): NeatConfig {
  return createNeatConfig({
    logger: getLogger(),
    rustScorer: NO_SCORER,
    ...options,
  });
}

function creatureOf(weight: number): Creature {
  const creature = Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight }],
  });
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** The scorer program that gives each of `creatures` its error. */
function scorerOf(
  creatures: Creature[],
  errors: number[],
  env: Record<string, string> = {},
) {
  const pairs = creatures.map(({ uuid }, at) => `${uuid}=${errors[at]}`);
  return {
    enabled: true,
    binaryPath: SCORER,
    env: { FAKE_ERRORS: pairs.join(" "), ...env },
  };
}

Deno.test("each creature gets the score it has by itself", () =>
  onStage(async ({ dir, lanes }) => {
    const config = configOf({ costOfGrowth: 0.01 });
    const heard: [Creature, boolean][] = [];
    const mutator = Object.assign(new Mutator(config), {
      recordEvaluated: (creature: Creature, ms: number) =>
        heard.push([creature, ms > 0]),
    });
    const fitness = new Fitness(lanes, config, mutator);
    const creatures = [creatureOf(0.5), creatureOf(1), creatureOf(2)];
    markScoreFidelity(creatures[1], 0.5);
    await fitness.calculate(creatures);

    for (const creature of creatures) {
      // deno-lint-ignore no-await-in-loop
      const { error } = await creature.evaluateDir(
        dir,
        Costs.find("MSE"),
        false,
      );
      assertEquals(getTag(creature, "error"), `${error}`);
      assertEquals(getTag(creature, "score"), `${creature.score}`);
      assertEquals(creature.score, calculate(creature, error, 0.01));
    }
    assertEquals(heard, creatures.map((creature) => [creature, true]));
    // It was scored on everything now, and never was anything else.
    assertEquals(creatures.map(scoreFidelity), [null, 1, null]);
    assertEquals(
      [
        fitness.lastQueueMaxDepth,
        fitness.lastScoredCreatureCount,
        fitness.lastCreaturesPerCreatureScored,
        fitness.lastCreaturesBatchScored,
        fitness.lastBatchScorerInvocations,
        fitness.lastRacingSummary,
      ],
      [3, 3, 3, 0, 0, null],
    );
  }));

Deno.test("copies are scored once, and a creature with a score never", () =>
  onStage(async ({ lanes }) => {
    const [copied, other, scored] = [0.5, 1, 2].map(creatureOf);
    scored.score = 0.123_456_789_012_345;
    const copies = [copied, copied.shallowClone(), creatureOf(0.5)];
    const fitness = new Fitness(lanes, configOf({}));
    await fitness.calculate([copies[0], scored, other, ...copies.slice(1)]);

    assertEquals(fitness.lastScoredCreatureCount, 2);
    assertEquals(scored.score, 0.123_456_789_012_345);
    assertEquals(getTag(scored, "error"), null);
    assertEquals(new Set(copies.map(({ score }) => score)).size, 1);
    assertEquals(copies.map((copy) => getTag(copy, "error")), ["0", "0", "0"]);
    assert(other.score! < copied.score!);

    // Now everybody has a score.
    await fitness.calculate([...copies, other, scored]);
    assertEquals(
      [fitness.lastQueueMaxDepth, fitness.lastScoredCreatureCount],
      [0, 0],
    );
  }));

Deno.test("a creature whose error is no number has the worst score", () =>
  onStage(async ({ dir, lanes }) => {
    // The answer to look for in the only record is missing.
    await Deno.remove(`${dir}/1.bin`);
    const record = new Uint8Array(new Float32Array([1, NaN]).buffer);
    await Deno.writeFile(`${dir}/0.bin`, record);
    const creature = creatureOf(1);
    await new Fitness(lanes, configOf({})).calculate([creature]);
    assertEquals(getTag(creature, "error"), "Infinity");
    assertEquals(creature.score, -Infinity);
    assertEquals(getTag(creature, "score"), "-Infinity");
  }));

Deno.test("the scorer program scores all of them in one go", () =>
  onStage(async ({ dir, threads, lanes }) => {
    const log = `${dir}/log.txt`;
    const creatures = [creatureOf(1), creatureOf(2)];
    const rustScorer = scorerOf(creatures, [0.25, 0.75], { FAKE_LOG: log });
    const fitness = new Fitness(lanes, configOf({ rustScorer }));
    await fitness.calculate(creatures);
    assertEquals(
      creatures.map((creature) => getTag(creature, "error")),
      ["0.25", "0.75"],
    );
    assertEquals(
      [
        fitness.lastBatchScorerInvocations,
        fitness.lastCreaturesBatchScored,
        fitness.lastCreaturesPerCreatureScored,
      ],
      [1, 2, 0],
    );

    const weighted = new WorkerHandler(dir, "MSE", threads, [3]);
    const other = creatureOf(4);
    await new Fitness([weighted], configOf({ rustScorer })).calculate([other]);
    const calls = (await Deno.readTextFile(log)).trim().split("\n");
    assertEquals(
      calls.map((call) => /--output-weights \S+/.exec(call)?.[0]),
      [undefined, "--output-weights 3"],
    );
  }));

Deno.test("a creature that is given up ranks last and says how far it came", () =>
  onStage(async ({ lanes }) => {
    const creatures = [1, 2, 3, 4].map(creatureOf);
    const rustScorer = scorerOf(creatures, [0.1, 0.9, 0.2, 0.95]);
    const config = configOf({
      rustScorer,
      elitism: 1,
      racing: { enabled: true, confidence: 0.99, errorRange: 0.1 },
    });
    const fitness = new Fitness(lanes, config);
    await fitness.calculate(creatures);

    assertEquals(
      creatures.map((creature) => getTag(creature, "racing")),
      [null, "abandoned 2/4", null, "abandoned 2/4"],
    );
    assertEquals(creatures.map(scoreFidelity), [null, 0.5, null, 0.5]);
    assertEquals(
      creatures.toSorted((a, b) => b.score! - a.score!),
      [0, 2, 1, 3].map((at) => creatures[at]),
    );
    assertEquals(fitness.lastRacingSummary?.abandoned, 2);
    // Its score is good enough to rank it and for nothing else.
    assertThrows(
      () => assertExactScore(creatures[1], "elitism"),
      ScoreFidelityError,
      "elitism",
    );
  }));

Deno.test("a scorer program that fails ends the generation (Issue #3815)", () =>
  onStage(async ({ lanes }) => {
    const creatures = [creatureOf(1)];
    const complaint = `creature '/tmp/x/${creatures[0].uuid}.json' is broken`;
    const rustScorer = scorerOf(creatures, [1], { FAKE_CRASH: complaint });
    const error = await assertRejects(
      () => new Fitness(lanes, configOf({ rustScorer })).calculate(creatures),
      ScorerStrictError,
      complaint,
    );
    assertEquals(
      [error.name, error.reason, error.exitCode, error.stderr?.trim()],
      ["ScorerStrictError", "EXEC_FAILURE", 3, complaint],
    );
    assertEquals(creatures[0].score, undefined);
    assertEquals(lanes[0].isBusy(), false);
  }));

Deno.test("training data that is gone ends the generation", () =>
  onStage(async ({ dir, threads }) => {
    const lane = new WorkerHandler(`${dir}/gone`, "MSE", threads);
    await assertRejects(
      () => new Fitness([lane], configOf({})).calculate([creatureOf(1)]),
      DatasetError,
      `${dir}/gone`,
    );
  }));

Deno.test("a generation that is ended early scores nobody any more", () =>
  onStage(async ({ lanes, threads }) => {
    await using held = await hold(threads);
    const fitness = new Fitness(lanes, configOf({}));
    const creatures = [creatureOf(1), creatureOf(2)];
    creatures[1].score = 0.5;
    const ending = new AbortController();
    const scoring = fitness.calculate(creatures, [], ending.signal);
    ending.abort();
    await scoring;
    assertEquals(creatures.map(({ score }) => score), [-Infinity, 0.5]);
    assertEquals(getTag(creatures[0], "error"), "Infinity");
    assertEquals(fitness.lastScoredCreatureCount, 0);

    // It does not start when it is over already.
    const late = creatureOf(3);
    await fitness.calculate([late], [], ending.signal);
    assertEquals(late.score, -Infinity);
    await held.letGo();
  }));

Deno.test("a lane that is out scores nobody (GRQ #4489)", () =>
  onStage(async ({ lanes, warnings }) => {
    const [out, lane] = lanes;
    out.quarantine("it hangs");
    const creature = creatureOf(1);
    await new Fitness([out], configOf({})).calculate([creature], [lane]);
    assert(Number.isFinite(creature.score));
    assertStringIncludes(warnings.at(-1)!, "1 of 2 worker(s) are quarantined");

    await assertRejects(
      () => new Fitness([out], configOf({})).calculate([creatureOf(2)]),
      Error,
      "none of the 1 lanes can score this generation",
    );
  }));
