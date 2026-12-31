/** The error of one creature over the training data in a folder (Issue #4506). */
import {
  assertAlmostEquals,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";
import { makeDataDir } from "@architecture/DataSet.ts";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";
import { BUILT_IN_COST_NAMES, Costs } from "@costs";
import type { CostInterface } from "@costs/CostInterface.ts";
import type { Creature } from "@creature";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DatasetError } from "@errors/DatasetError.ts";
import { ScorerStrictError } from "@errors/ScorerStrictError.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  buildFixtureCreature,
  buildFixtureDataSet,
  FIXTURE_RECORDS,
} from "../_costFixtures.ts";
import { initWasmForTests } from "../_initWasm.ts";

const SCORER = fromFileUrl(
  new URL("../fixtures/scorer/rust_scorer.sh", import.meta.url),
);
/** Bytes of a record: three inputs and two outputs. */
const RECORD = 20;

function scorer(env: Record<string, string> = {}): RequiredRustScorerConfig {
  return {
    enabled: true,
    binaryPath: SCORER,
    timeoutMs: 60_000,
    env,
    batch: false,
  };
}

const NO_SCORER = { ...scorer(), enabled: false };

/** A cost function of a caller's own that says what the one of ours does. */
function custom(name: string): CostInterface {
  const cost = Costs.find(name);
  return {
    getName: () => "MINE",
    calculate: (target, output) => cost.calculate(target, output),
  };
}

async function withData(body: (dir: string) => Promise<void>) {
  await initWasmForTests();
  const dir = makeDataDir(buildFixtureDataSet(), FIXTURE_RECORDS / 2);
  try {
    await body(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function errorOf(
  creature: Creature,
  dir: string,
  cost: CostInterface,
  { feedbackLoop = false, ranges, config = NO_SCORER, weights }: {
    feedbackLoop?: boolean;
    ranges?: Parameters<Creature["evaluateDir"]>[3];
    config?: RequiredRustScorerConfig;
    weights?: number[];
  } = {},
): Promise<number> {
  const { error } = await creature.evaluateDir(
    dir,
    cost,
    feedbackLoop,
    ranges,
    undefined,
    config,
    weights,
  );
  return error;
}

Deno.test("a cost function of the caller's own gets the same answers", () =>
  withData(async (dir) => {
    for (const forwardOnly of [true, false]) {
      const creature = buildFixtureCreature(forwardOnly);
      for (const feedbackLoop of [true, false]) {
        // The root of an RMSE is taken at the end, which a caller's own can't ask for.
        for (const name of BUILT_IN_COST_NAMES) {
          if (name === "RMSE") continue;
          // deno-lint-ignore no-await-in-loop
          const [ours, theirs] = await Promise.all(
            [Costs.find(name), custom(name)].map((cost) =>
              errorOf(creature, dir, cost, { feedbackLoop })
            ),
          );
          assertAlmostEquals(
            ours,
            theirs,
            1e-6,
            `${name}, forward only: ${forwardOnly}, loop: ${feedbackLoop}`,
          );
        }
      }
    }
  }));

Deno.test("the scorer program scores when it is asked for", () =>
  withData(async (dir) => {
    const creature = buildFixtureCreature(true);
    const log = `${dir}/log.txt`;
    const env = { FAKE_ERRORS: "creature=0.125", FAKE_LOG: log };
    const mse = Costs.find("MSE");
    assertEquals(
      await errorOf(creature, dir, mse, { config: scorer(env) }),
      0.125,
    );

    // Only this side knows these, so they are nothing for the program.
    const config = scorer({ FAKE_CRASH: "not me" });
    const ranges = [{ min: 5, max: 6, penaltyWeight: 1 }];
    const plain = await errorOf(creature, dir, mse);
    const mine = await errorOf(creature, dir, custom("MSE"), { config });
    assertAlmostEquals(mine, plain, 1e-6);
    const ranged = await errorOf(creature, dir, mse, { config, ranges });
    assertEquals(ranged > plain + 1, true);

    // It is the program and not the library that weights are for.
    await errorOf(creature, dir, mse, { config: scorer(env), weights: [3, 1] });
    const calls = await Deno.readTextFile(log);
    assertStringIncludes(calls, "--output-weights 3,1");
  }));

Deno.test("a scorer program that fails is not passed over (Issue #3815)", () =>
  withData(async (dir) => {
    const creature = buildFixtureCreature(true);
    const config = scorer({ FAKE_CRASH: "out of memory" });
    const error = await assertRejects(
      () => errorOf(creature, dir, Costs.find("MSE"), { config }),
      ScorerStrictError,
      "out of memory",
    );
    assertEquals([error.reason, error.exitCode], ["EXEC_FAILURE", 3]);
  }));

Deno.test("the library scores without the program, and says so", () =>
  withData(async (dir) => {
    const creature = buildFixtureCreature(true);
    const logger = getLogger();
    const warnings: string[] = [];
    setLogger({
      ...logger,
      warn: (...args: unknown[]) => warnings.push(args.join(" ")),
    });
    try {
      const mse = Costs.find("MSE");
      const config = { ...scorer(), binaryPath: `${dir}/none` };
      assertEquals(
        await errorOf(creature, dir, mse, { config }),
        await errorOf(creature, dir, mse),
      );
    } finally {
      setLogger(logger);
    }
    assertEquals(warnings.length, 1);
    assertStringIncludes(warnings[0], `${dir}/none`);
  }));

Deno.test("damaged training data is named, whoever scores (Issue #3831)", () =>
  withData(async (dir) => {
    const creature = buildFixtureCreature(true);
    const path = `${dir}/damaged.bin`;
    await Deno.writeFile(path, new Uint8Array(RECORD + 3));
    // What GRQ asked for once.
    const strict = { ...scorer(), strict: false };
    const mse = Costs.find("MSE");
    for (
      const scoring of [
        () => errorOf(creature, dir, mse),
        () => errorOf(creature, dir, mse, { config: strict }),
        () => errorOf(creature, dir, custom("MSE")),
      ]
    ) {
      // deno-lint-ignore no-await-in-loop
      const error = await assertRejects(scoring, DatasetError);
      assertEquals([error.reason, error.path], ["CORRUPT_DATA", path]);
      assertStringIncludes(error.message, "incomplete record");
      assertStringIncludes(error.message, `${RECORD} bytes/record`);
    }
  }));

Deno.test("a folder without training data is named", async () => {
  await initWasmForTests();
  const dir = await Deno.makeTempDir();
  try {
    for (const cost of [Costs.find("MSE"), custom("MSE")]) {
      // deno-lint-ignore no-await-in-loop
      const error = await assertRejects(
        () => errorOf(buildFixtureCreature(true), dir, cost),
        DatasetError,
      );
      assertEquals([error.reason, error.path], ["NO_DATA_FILES", dir]);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("weights that would count for nothing are refused", () =>
  withData(async (dir) => {
    const creature = buildFixtureCreature(true);
    const mse = Costs.find("MSE");
    await assertRejects(
      () => errorOf(creature, dir, mse, { weights: [1] }),
      ConfigurationError,
    );
    for (
      const [cost, ranges] of [
        [custom("MSE"), undefined],
        [mse, [{ min: 0, max: 1, penaltyWeight: 1 }]],
      ] as const
    ) {
      // deno-lint-ignore no-await-in-loop
      const error = await assertRejects(
        () => errorOf(creature, dir, cost, { ranges, weights: [1, 2] }),
        ScorerStrictError,
      );
      assertEquals(error.reason, "OUTPUT_WEIGHTS");
    }
  }));
