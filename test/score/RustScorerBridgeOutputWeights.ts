/**
 * Output weights reach `rust_scorer` as `--output-weights` on every scoring
 * path, and a weighted request that cannot reach a scorer that applies them
 * fails loud: there is no TypeScript or WASM weighted cost to fall back to.
 *
 * The scorer is a double that answers `--help` like the real binary's clap
 * output, so the bridges' real probe parsing runs unchanged.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Fitness } from "@architecture/Fitness.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { ScorerStrictError } from "@errors/ScorerStrictError.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { WorkerProcessor } from "@multithreading/workers/WorkerProcessor.ts";
import {
  __resetRustScorerBridgeForTests,
  __setRustScorerConfigForTests,
  __setRustScorerRunnerForTests,
} from "../../src/score/RustScorerBridge.ts";
import { tryBatchScoreWithRustScorer } from "../../src/score/BatchRustScorerBridge.ts";
import { initWasmForTests } from "../_initWasm.ts";

const WEIGHTS = [3, 1, 0.5];

/** Help text of a binary that weights outputs (clap-style). */
const HELP_WITH_OUTPUT_WEIGHTS =
  "USAGE:\n  rust_scorer [OPTIONS] <CREATURE> <DATA_DIR>\n\nOPTIONS:\n" +
  "  --cost <NAME>    Cost function (MSE, MAE, ...)\n" +
  "  --output-weights <W1,W2,...>    Per-output weights (MSE / RMSE only)\n" +
  "  -h, --help\n";

/** Help text of a released binary that knows `--cost` but not the weights. */
const HELP_WITHOUT_OUTPUT_WEIGHTS =
  "USAGE:\n  rust_scorer [OPTIONS] <CREATURE> <DATA_DIR>\n\nOPTIONS:\n" +
  "  --cost <NAME>    Cost function (MSE, MAE, ...)\n  -h, --help\n";

function scorerConfig(
  overrides: Partial<RequiredRustScorerConfig> = {},
): RequiredRustScorerConfig {
  return {
    enabled: true,
    binaryPath: "rust_scorer",
    timeoutMs: 0,
    env: {},
    batch: false,
    ...overrides,
  };
}

/** Eight records for a creature with `outputs` outputs and two inputs. */
function dataSet(outputs: number): DataRecordInterface[] {
  const rows: DataRecordInterface[] = [];
  for (let i = 0; i < 8; i++) {
    rows.push({
      input: new Float32Array([i / 8, (8 - i) / 8]),
      output: new Float32Array(outputs).fill(i / 8),
    });
  }
  return rows;
}

/**
 * A scorer double: answers `--help` with `help`, records every scoring call's
 * arguments, and replies to a scoring call with `reply(args)`.
 */
function scorerDouble(
  help: string,
  reply: (args: string[]) => string = () => '{"error":0.25}',
) {
  const scoringCalls: string[][] = [];
  __setRustScorerRunnerForTests((_command, args) => {
    if (args.length === 1 && args[0] === "--help") {
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: help,
        stderr: "",
      });
    }
    scoringCalls.push(args);
    return Promise.resolve({
      success: true,
      code: 0,
      stdout: reply(args),
      stderr: "",
    });
  });
  return { scoringCalls };
}

/** The value following `flag` in `args`, or `undefined` when absent. */
function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

async function withDataDir(
  outputs: number,
  run: (dataDir: string) => Promise<void>,
): Promise<void> {
  await initWasmForTests();
  __resetRustScorerBridgeForTests();
  const dataDir = makeDataDir(dataSet(outputs), 8);
  try {
    await run(dataDir);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
    __resetRustScorerBridgeForTests();
  }
}

// --- per-creature scoring ---------------------------------------------------

Deno.test("evaluateDir hands rust_scorer --output-weights 3,1,0.5 when weights are set", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const result = await creature.evaluateDir(
      dataDir,
      Costs.find("MSE"),
      false,
      undefined,
      undefined,
      scorerConfig(),
      WEIGHTS,
    );
    assertEquals(result.error, 0.25);
    assertEquals(scoringCalls.length, 1);
    assertEquals(flagValue(scoringCalls[0], "--output-weights"), "3,1,0.5");
    assertEquals(flagValue(scoringCalls[0], "--cost"), "MSE");
  });
});

Deno.test("evaluateDir hands rust_scorer no --output-weights when weights are unset", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    await creature.evaluateDir(
      dataDir,
      Costs.find("RMSE"),
      false,
      undefined,
      undefined,
      scorerConfig(),
    );
    assertEquals(scoringCalls.length, 1);
    assertEquals(scoringCalls[0].includes("--output-weights"), false);
  });
});

Deno.test("evaluateDir refuses weights on a scorer without --output-weights instead of scoring unweighted", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITHOUT_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const error = await assertRejects(
      () =>
        creature.evaluateDir(
          dataDir,
          Costs.find("MSE"),
          false,
          undefined,
          undefined,
          scorerConfig(),
          WEIGHTS,
        ),
      ScorerStrictError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertStringIncludes(error.message, "--output-weights");
    assertEquals(scoringCalls.length, 0);
  });
});

Deno.test("evaluateDir refuses weights when rust_scorer is disabled rather than scoring in WASM", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const error = await assertRejects(
      () =>
        creature.evaluateDir(
          dataDir,
          Costs.find("MSE"),
          false,
          undefined,
          undefined,
          scorerConfig({ enabled: false }),
          WEIGHTS,
        ),
      ScorerStrictError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertStringIncludes(error.message, "disabled");
    assertEquals(scoringCalls.length, 0);
  });
});

Deno.test("evaluateDir refuses weights on a request the native scorer cannot take", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const error = await assertRejects(
      () =>
        creature.evaluateDir(
          dataDir,
          Costs.find("MSE"),
          false,
          [{ min: 0, max: 1, penaltyWeight: 1 }],
          undefined,
          scorerConfig(),
          WEIGHTS,
        ),
      ScorerStrictError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertStringIncludes(error.message, "OUTPUT_RANGES");
    assertEquals(scoringCalls.length, 0);
  });
});

Deno.test("evaluateDir refuses a weight count that differs from the creature's outputs", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const error = await assertRejects(
      () =>
        creature.evaluateDir(
          dataDir,
          Costs.find("MSE"),
          false,
          undefined,
          undefined,
          scorerConfig(),
          [3, 1],
        ),
      ConfigurationError,
    );
    assertStringIncludes(error.message, "2 weight(s)");
    assertStringIncludes(error.message, "3 output(s)");
    assertEquals(scoringCalls.length, 0);
  });
});

Deno.test("evaluateDir refuses empty output weights with the non-empty configuration diagnostic", async () => {
  await withDataDir(1, async (dataDir) => {
    const creature = new Creature(2, 1);
    const error = await assertRejects(
      () =>
        creature.evaluateDir(
          dataDir,
          Costs.find("MSE"),
          false,
          undefined,
          undefined,
          scorerConfig(),
          [],
        ),
      ConfigurationError,
    );
    assertEquals(error.reason, "OUT_OF_RANGE");
    assertEquals(
      error.message,
      "outputWeights must not be empty: give one weight per output, or leave it unset",
    );
  });
});

// --- batch scoring ----------------------------------------------------------

Deno.test("scoring validates the native Float32 weight boundary before invoking the scorer", async () => {
  await withDataDir(3, async (dataDir) => {
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const checks: Promise<void>[] = [];
    for (const weight of [2 ** -150, 2 ** 128]) {
      const weights = [1, weight, 1];
      for (
        const score of [
          () =>
            creature.evaluateDir(
              dataDir,
              Costs.find("MSE"),
              false,
              undefined,
              undefined,
              scorerConfig(),
              weights,
            ),
          () =>
            tryBatchScoreWithRustScorer(
              [creature],
              dataDir,
              scorerConfig({ batch: true }),
              "MSE",
              undefined,
              weights,
            ),
        ]
      ) {
        checks.push(
          assertRejects(score, ConfigurationError).then((error) => {
            assertEquals(error.reason, "OUT_OF_RANGE");
            assertStringIncludes(error.message, "outputWeights[1]");
          }),
        );
      }
    }
    await Promise.all(checks);
    const result = await creature.evaluateDir(
      dataDir,
      Costs.find("MSE"),
      false,
      undefined,
      undefined,
      scorerConfig(),
      [1, 2 ** -149, 1],
    );
    assertEquals(result.error, 0.25);
  });
});

/** A batch reply scoring every creature file in the directory argument. */
function batchReply(stems: string[]): () => string {
  const record = { score: 0.5, error: 0.5, recordCount: 8 };
  return () =>
    JSON.stringify(Object.fromEntries(stems.map((stem) => [stem, record])));
}

Deno.test("batch scorer hands rust_scorer --output-weights 3,1,0.5 when weights are set", async () => {
  await withDataDir(3, async (dataDir) => {
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const stem = CreatureUtil.makeUUID(creature);
    const { scoringCalls } = scorerDouble(
      HELP_WITH_OUTPUT_WEIGHTS,
      batchReply([stem]),
    );
    const run = await tryBatchScoreWithRustScorer(
      [creature],
      dataDir,
      scorerConfig({ batch: true }),
      "MSE",
      undefined,
      WEIGHTS,
    );
    assertEquals(run.invocations, 1);
    assert(run.results !== undefined);
    assertEquals(flagValue(scoringCalls[0], "--output-weights"), "3,1,0.5");
    assertEquals(flagValue(scoringCalls[0], "--cost"), "MSE");
  });
});

Deno.test("batch scorer hands rust_scorer no --output-weights when weights are unset", async () => {
  await withDataDir(3, async (dataDir) => {
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const stem = CreatureUtil.makeUUID(creature);
    const { scoringCalls } = scorerDouble(
      HELP_WITH_OUTPUT_WEIGHTS,
      batchReply([stem]),
    );
    await tryBatchScoreWithRustScorer(
      [creature],
      dataDir,
      scorerConfig({ batch: true }),
      "MSE",
    );
    assertEquals(scoringCalls.length, 1);
    assertEquals(scoringCalls[0].includes("--output-weights"), false);
  });
});

Deno.test("batch scorer refuses weights on a scorer without --output-weights instead of skipping", async () => {
  await withDataDir(3, async (dataDir) => {
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const { scoringCalls } = scorerDouble(HELP_WITHOUT_OUTPUT_WEIGHTS);
    const error = await assertRejects(
      () =>
        tryBatchScoreWithRustScorer(
          [creature],
          dataDir,
          scorerConfig({ batch: true }),
          "MSE",
          undefined,
          WEIGHTS,
        ),
      ScorerStrictError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertEquals(scoringCalls.length, 0);
  });
});

Deno.test("batch scorer refuses a population whose output count differs from the weights", async () => {
  await withDataDir(3, async (dataDir) => {
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    await assertRejects(
      () =>
        tryBatchScoreWithRustScorer(
          [creature],
          dataDir,
          scorerConfig({ batch: true }),
          "MSE",
          undefined,
          [1, 2, 3, 4],
        ),
      ConfigurationError,
    );
    assertEquals(scoringCalls.length, 0);
  });
});

/** A worker that must never be asked to score: the batch path takes all. */
class UnusedWorker {
  addIdleListener(_callback: () => void): void {}
  isBusy(): boolean {
    return false;
  }
  evaluate(): Promise<never> {
    return Promise.reject(new Error("the batch scorer should score everyone"));
  }
}

Deno.test("Fitness forwards its output weights to the batch scorer", async () => {
  await withDataDir(3, async (dataDir) => {
    __setRustScorerConfigForTests({ enabled: true, batch: true });
    const creature = new Creature(2, 3, { layers: [{ count: 2 }] });
    const stem = CreatureUtil.makeUUID(creature);
    const { scoringCalls } = scorerDouble(
      HELP_WITH_OUTPUT_WEIGHTS,
      batchReply([stem]),
    );
    const fitness = new Fitness(
      [new UnusedWorker() as unknown as WorkerHandler],
      0.0001,
      false,
      undefined,
      dataDir,
      "MSE",
      undefined,
      undefined,
      undefined,
      undefined,
      WEIGHTS,
    );
    await fitness.calculate([creature]);
    assertEquals(scoringCalls.length, 1);
    assertEquals(flagValue(scoringCalls[0], "--output-weights"), "3,1,0.5");
    assert(creature.score !== undefined);
  });
});

// --- worker scoring ---------------------------------------------------------

Deno.test("WorkerProcessor scores with the output weights it was initialised with", async () => {
  await withDataDir(3, async (dataDir) => {
    const { scoringCalls } = scorerDouble(HELP_WITH_OUTPUT_WEIGHTS);
    const processor = new WorkerProcessor();
    await processor.process({
      taskID: 1,
      initialize: {
        dataSetDir: dataDir,
        costName: "MSE",
        rustScorer: scorerConfig(),
        outputWeights: WEIGHTS,
      },
    });
    const response = await processor.process({
      taskID: 2,
      evaluate: {
        creature: new Creature(2, 3, { layers: [{ count: 2 }] }).exportJSON(),
        feedbackLoop: false,
      },
    });
    assertEquals(response.evaluate?.error, 0.25);
    assertEquals(scoringCalls.length, 1);
    assertEquals(flagValue(scoringCalls[0], "--output-weights"), "3,1,0.5");
  });
});
