import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertRejects,
} from "@std/assert";
import { fromFileUrl } from "@std/path";
import type { RustScorerConfig } from "@config/RustScorerConfig.ts";
import { Creature } from "@creature";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { ScorerStrictError } from "@errors/ScorerStrictError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  combineImprovements,
  scanForSquashImprovements,
} from "@intelligentDesign/ImproveSquash.ts";
import { twoHidden, withGeluData } from "./fixtures/GeluData.ts";

// The rules of the scan are tested in neat-ai/tests/design.rs.

/** What a scan says when the library did the scoring and every neuron had its turn. */
const noProgram = {
  hadEnough: false,
  unscored: 0,
  scorerCalls: { made: 0, ms: 0, hosted: 0, fallbacks: [] },
};

const program = fromFileUrl(
  new URL("../fixtures/scorer/rust_scorer.sh", import.meta.url),
);

Deno.test("scanForSquashImprovements finds, writes and scores a better squash", () =>
  withGeluData(async (dataDir, outputDir) => {
    const creature = twoHidden("TANH");
    const before = await Creature.fromJSON(creature).scoreDir(dataDir, {});
    const progress: [number, number][] = [];
    const result = await scanForSquashImprovements({
      creature,
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: before.score,
      alternativeSquashes: ["Swish", "COMPLEMENT"],
      cpuCount: 2,
      maxImprovements: Infinity,
      onProgress: (done, all) => progress.push([done, all]),
    });

    const { duration, improvements, ...counts } = result;
    assert(duration >= 0);
    assertEquals(counts, {
      tested: 3,
      attempted: 3,
      failed: 0,
      improved: 1,
      errors: [],
      timedOut: false,
      ...noProgram,
    });
    assertEquals(progress.at(-1), [1, 1]);

    const [[uuid, best]] = improvements;
    assertEquals([uuid, best.squash], ["hidden-0", "GELU"]);
    assertEquals(best.path, `${outputDir}/GELU_hidden-0.json`);
    assert(best.message.includes("TANH -> GELU"), best.message);
    const better = Creature.fromJSON(
      JSON.parse(await Deno.readTextFile(best.path)),
    );
    const { score } = await better.scoreDir(dataDir, {});
    assertAlmostEquals(best.score, score, 1e-6);
    assert(score > before.score);
  }));

Deno.test("scanForSquashImprovements has nothing to do when every neuron has the squash", () =>
  withGeluData(async (dataDir, outputDir) => {
    const { duration: _, ...result } = await scanForSquashImprovements({
      creature: twoHidden("GELU"),
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: 0,
    });
    assertEquals(result, {
      improvements: new Map(),
      tested: 0,
      attempted: 0,
      failed: 0,
      improved: 0,
      errors: [],
      timedOut: false,
      ...noProgram,
    });
  }));

Deno.test("scanForSquashImprovements says what is wrong with its options", () =>
  withGeluData(async (dataDir, outputDir) => {
    const options = {
      creature: twoHidden("TANH"),
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: 0,
    };
    await assertRejects(
      () => scanForSquashImprovements({ ...options, targetSquash: "NONE" }),
      TopologyError,
      "NONE",
    );
    await assertRejects(
      () => scanForSquashImprovements({ ...options, dataDir: outputDir }),
      DiscoveryError,
      outputDir,
    );
  }));

Deno.test("scanForSquashImprovements has the program score many at a time", () =>
  withGeluData(async (dataDir, outputDir) => {
    const log = `${outputDir}/log`;
    const options = {
      creature: twoHidden("TANH"),
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: -0.9,
      alternativeSquashes: [],
      includeOutputs: true,
      scorer: "program" as const,
      options: {
        costOfGrowth: 0,
        rustScorer: {
          binaryPath: program,
          env: {
            FAKE_HELP: "--cost <NAME> --output-weights <W> --cohort",
            FAKE_COHORT: "fallback to directory mode: too few",
            // The third is the creature as it is.
            FAKE_ERRORS: "0=0.25 1=0.5 2=0.75",
            FAKE_LOG: log,
          },
        },
      },
    };
    const result = await scanForSquashImprovements(options);
    const { duration: _, improvements, scorerCalls, ...counts } = result;
    assertEquals(counts, {
      tested: 2,
      attempted: 2,
      failed: 0,
      unscored: 0,
      improved: 2,
      errors: [],
      timedOut: false,
      hadEnough: false,
    });
    const { ms, ...calls } = scorerCalls;
    assert(ms > 0);
    assertEquals(calls, {
      made: 1,
      hosted: 0,
      fallbacks: [{ reason: "too few", calls: 1 }],
    });
    const neurons = [...improvements.keys()].sort();
    assertEquals(neurons, ["hidden-0", "output-0"]);

    const two = await scanForSquashImprovements({
      ...options,
      batchSize: 1,
      enoughAfterMs: 0,
    });
    assertEquals([two.tested, two.hadEnough], [1, true]);

    const { message } = await combineImprovements(
      options.creature,
      improvements,
      dataDir,
      options.bestScore,
      options.options,
      "program",
    );
    assert(message.length > 0);
    const lines = (await Deno.readTextFile(log)).trim().split("\n");
    assertEquals(lines.length, 3);
  }));

Deno.test("scanForSquashImprovements ends when the program fails or is not there", () =>
  withGeluData(async (dataDir, outputDir) => {
    const scan = (rustScorer: RustScorerConfig) =>
      scanForSquashImprovements({
        creature: twoHidden("TANH"),
        targetSquash: "GELU",
        outputDir,
        dataDir,
        bestScore: 0,
        scorer: "program",
        options: { rustScorer },
      });
    await assertRejects(
      () => scan({ binaryPath: program, env: { FAKE_CRASH: "no memory" } }),
      ScorerStrictError,
      "no memory",
    );
    const missing = `${outputDir}/none`;
    await assertRejects(() => scan({ binaryPath: missing }), Error, missing);
  }));
