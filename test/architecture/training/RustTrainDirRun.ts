/**
 * What `trainDir` and `trainDirAsync` do around a real run of the Rust trainer
 * (Issues #4146, #4241, #4394, #4620). `neat-ai/tests/training_run.rs` holds
 * the run itself to what it gave before.
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import {
  prepareTrainDir,
  trainDir,
  trainDirAsync,
} from "@architecture/Training.ts";
import { __setFinalisationNowForTests } from "@architecture/training/RustTrainDirBridge.ts";
import {
  formatTrainDirPhaseLine,
  setTrainDirReporter,
} from "@architecture/training/TrainDirBackendReport.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { TRAINING_TASK_WATCHDOG_GRACE_MS } from "@neat/PerTaskTrainingTimeout.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../../_rngTestLock.ts";

/** 2100-01-01T00:00:00Z: a deadline that no run here reaches. */
const FAR = 4_102_444_800_000;
/** 2001-09-09T01:46:40Z: a deadline that has passed. */
const PAST = 1_000_000_000_000;

/** The ordinary trainer, since the usual one tries few weights at a time and may keep none. */
const OPTIONS: TrainOptions = {
  trainer: "ordinary",
  iterations: 3,
  targetError: 0.0001,
  disableRandomSamples: true,
};

/** Learns `y = 2x` from `y = 0.5x`, with a neuron `idle` that adds nothing. */
function pupil(): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "idle", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h", weight: 0.5 },
      { fromUUID: "input-0", toUUID: "idle", weight: 0 },
      { fromUUID: "h", toUUID: "output-0", weight: 1 },
      { fromUUID: "idle", toUUID: "output-0", weight: 0 },
    ],
  });
}

interface Told {
  result: TrainingResult;
  creature: Creature;
  /** The `[training-…]` lines, without the task's ID. */
  lines: string[];
  warnings: string[];
}

type Entry = typeof trainDir | typeof trainDirAsync;

/** Four records of `y = 2x` in a folder of their own. */
function withData<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = makeDataDir(
    [0.25, 0.5, 0.75, 1].map((x) => ({
      input: new Float32Array([x]),
      output: new Float32Array([2 * x]),
    })),
    4,
  );
  return body(dir).finally(() => Deno.remove(dir, { recursive: true }));
}

/** Trains with `finalisedAt` as the time that finalisation reads. */
function run(
  entry: Entry,
  options: Partial<TrainOptions> = {},
  { creature = pupil(), cost = "MSE", finalisedAt = FAR - 5000 } = {},
): Promise<Told> {
  return withData((dir) =>
    runOn(dir, entry, options, { creature, cost, finalisedAt })
  );
}

async function runOn(
  dir: string,
  entry: Entry,
  options: Partial<TrainOptions>,
  { creature, cost, finalisedAt }: {
    creature: Creature;
    cost: string;
    finalisedAt: number;
  },
): Promise<Told> {
  const lines: string[] = [];
  const warnings: string[] = [];
  const logger = getLogger();
  try {
    setLogger({
      ...logger,
      warn: (...args) => warnings.push(args.join(" ")),
    });
    setTrainDirReporter((level, line) =>
      lines.push(`${level} ${line.replace(/ task=\S+/, "")}`)
    );
    __setFinalisationNowForTests(() => finalisedAt);
    const result = await entry(
      creature,
      dir,
      { ...OPTIONS, ...options },
      Costs.find(cost),
    );
    return { result, creature, lines, warnings };
  } finally {
    __setFinalisationNowForTests();
    setTrainDirReporter(undefined);
    setLogger(logger);
  }
}

for (const entry of [trainDir, trainDirAsync]) {
  Deno.test(`${entry.name} trains the creature and says so`, async () => {
    const { result, creature, lines, warnings } = await run(entry, {
      hardDeadlineTS: FAR,
    });

    assertEquals(result.timedOut, false);
    assertEquals(result.bestMeasure, "full");
    // `y = 0.5x` is off by 1.5x, whose mean square is 1.0546875.
    assert(result.error < 1.0546875, `the error is ${result.error}`);
    assertNotEquals(
      creature.exportJSON().synapses,
      pupil().exportJSON().synapses,
    );
    // An edge at zero is in the trace, and leaves the creature.
    const weights = creature.exportJSON().synapses.map((s) => s.weight);
    assertEquals(weights.length, 2);
    assertEquals(
      result.trace.synapses.map((s) => s.weight).filter((w) => w !== 0),
      weights,
    );
    assert(result.compact, "there is a smaller copy");
    assertEquals(result.compact.neurons.some((n) => n.uuid === "idle"), false);
    assertEquals(lines, [
      "info [training-backend] backend=ffi deadlineSent=yes",
      "info [training-phase] phase=native-returned timedOut=no msFromDeadline=-5000",
      "info [training-phase] phase=finalised timedOut=no msFromDeadline=-5000",
    ]);
    assertEquals(warnings, []);
  });

  Deno.test(`${entry.name} trains nothing after its deadline (Issue #4241)`, async () => {
    const creature = pupil();
    creature.tags = [{ name: "error", value: "0.4321" }];
    const before = creature.exportJSON();
    const { result, lines, warnings } = await run(
      entry,
      { hardDeadlineTS: PAST },
      { creature, finalisedAt: PAST + 7000 },
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.error, 0.4321);
    assertEquals(result.compact, undefined);
    assertEquals(creature.exportJSON(), before);
    assertEquals(lines, [
      "info [training-backend] backend=ffi deadlineSent=yes",
      "info [training-phase] phase=native-returned timedOut=yes msFromDeadline=7000",
      "info [training-phase] phase=finalised timedOut=yes msFromDeadline=7000",
    ]);
    assertEquals(warnings, []);
  });

  Deno.test(`${entry.name} fails with the trainer's reason, and trains nothing`, async () => {
    const lines: string[] = [];
    const creature = pupil();
    const before = creature.exportJSON();
    await withData(async (dir) => {
      // Half a record.
      await Deno.writeFile(join(dir, "cut.bin"), new Uint8Array(4));
      setTrainDirReporter((_level, line) => lines.push(line));
      try {
        const error = await assertRejects(
          async () => await entry(creature, dir, OPTIONS, Costs.find("MSE")),
          DiscoveryError,
        );
        assertStringIncludes(error.message, "cut.bin");
      } finally {
        setTrainDirReporter(undefined);
      }
    });
    assertEquals(lines.length, 1, "no phase is reported");
    assertMatch(
      lines[0],
      /^\[training-backend\] task=\S+ backend=ffi deadlineSent=no$/,
    );
    assertEquals(creature.exportJSON(), before);
  });
}

Deno.test("trainDir and trainDirAsync train alike", async () => {
  // The variational trainer's draws hang on the seed and on the folder's name.
  await withData(async (dir) => {
    const learnt: unknown[] = [];
    Deno.env.set("NEAT_AI_BACKPROP_SEED", "7");
    try {
      for (const entry of [trainDir, trainDirAsync]) {
        const told = { creature: pupil(), cost: "MSE", finalisedAt: FAR };
        // deno-lint-ignore no-await-in-loop
        const { result, creature } = await runOn(dir, entry, {
          trainer: undefined,
        }, told);
        learnt.push(
          JSON.parse(JSON.stringify({
            ...result,
            creature: creature.exportJSON(),
            ID: "",
          })),
        );
      }
    } finally {
      Deno.env.delete("NEAT_AI_BACKPROP_SEED");
    }
    assertEquals(learnt[0], learnt[1]);
  });
});

Deno.test("trainDir without a deadline reports none", async () => {
  const { lines } = await run(trainDir);
  assertEquals(lines, [
    "info [training-backend] backend=ffi deadlineSent=no",
    "info [training-phase] phase=native-returned timedOut=no msFromDeadline=none",
    "info [training-phase] phase=finalised timedOut=no msFromDeadline=none",
  ]);
});

Deno.test("trainDir warns when finalising ends after the watchdog's window", async () => {
  const { warnings } = await run(trainDir, { hardDeadlineTS: PAST }, {
    finalisedAt: PAST + TRAINING_TASK_WATCHDOG_GRACE_MS + 1,
  });
  assertEquals(warnings.length, 1);
  assertStringIncludes(warnings[0], "settled after the watchdog window");
});

Deno.test("trainDir trains with every cost and with weighted outputs", async () => {
  const plain = await run(trainDir);
  const mae = await run(trainDir, {}, { cost: "MAE" });
  const rmse = await run(trainDir, {}, { cost: "RMSE" });
  const weighted = await run(trainDir, { outputWeights: [4] });
  // The least weight that Float32 holds.
  const least = await run(trainDir, { outputWeights: [2 ** -149] });
  for (const { result } of [plain, mae, rmse, weighted, least]) {
    assert(Number.isFinite(result.error), `the error is ${result.error}`);
  }
  assertNotEquals(mae.result.error, plain.result.error);
  assertNotEquals(rmse.result.error, plain.result.error);
});

Deno.test("trainDir returns the best trace", async () => {
  const traceStore = await Deno.makeTempDir();
  try {
    const { result } = await run(trainDir, { traceStore });
    assert(result.trace.synapses.some((s) => s.trace !== undefined));
  } finally {
    await Deno.remove(traceStore, { recursive: true });
  }
});

for (const disableRandomSamples of [false, true]) {
  Deno.test(`Issue #4489: a seeded run draws once per data file before the config (disableRandomSamples ${disableRandomSamples})`, () =>
    withRngTestLock(() => {
      const previous = getRandomNumberGenerator();
      const dir = makeDataDir(
        [0.25, 0.5, 1].map((x) => ({
          input: new Float32Array([x]),
          output: new Float32Array([2 * x]),
        })),
        1,
      );
      try {
        // Several seeds, as one strategy in four matches by chance.
        for (let seed = 1; seed <= 8; seed++) {
          setRandomNumberGenerator(createSeededRng(seed));
          const { setup } = prepareTrainDir(
            pupil(),
            dir,
            { disableRandomSamples },
            Costs.find("MSE"),
          );
          const rng = createSeededRng(seed);
          setRandomNumberGenerator(rng);
          const draws = disableRandomSamples ? 0 : 3;
          for (let i = 0; i < draws; i++) rng.random();
          const { learningRate, learningRateStrategy } =
            createBackPropagationConfig();
          assertEquals(
            [
              setup.backPropConfig.learningRate,
              setup.backPropConfig.learningRateStrategy,
            ],
            [learningRate, learningRateStrategy],
            `seed ${seed}`,
          );
        }
      } finally {
        setRandomNumberGenerator(previous);
        Deno.removeSync(dir, { recursive: true });
      }
    }));
}

Deno.test("a refused request writes no line (Issue #4241)", async () => {
  const lines: string[] = [];
  await withData((dir) => {
    setTrainDirReporter((_level, line) => lines.push(line));
    try {
      assertThrows(
        () =>
          trainDir(
            pupil(),
            dir,
            { ...OPTIONS, dropoutRate: 0.2 },
            Costs.find("MSE"),
          ),
        RustTrainDirError,
      );
    } finally {
      setTrainDirReporter(undefined);
    }
    return Promise.resolve();
  });
  assertEquals(lines, []);
});

Deno.test("Issue #4146: formatTrainDirPhaseLine writes the literal phase line shape", () => {
  assertEquals(
    formatTrainDirPhaseLine("abcd1234", {
      phase: "native-returned",
      timedOut: false,
      msFromDeadline: -5000,
    }),
    "[training-phase] task=abcd1234 phase=native-returned timedOut=no msFromDeadline=-5000",
  );
});
