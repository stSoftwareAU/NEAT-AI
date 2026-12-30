/**
 * What passes between `createNeatConfig` and the Rust that answers for the
 * options (Issue #4495). What each option means, and which values are refused,
 * is tested in Rust: `neat-ai/tests/evolve_options.rs`.
 */
import {
  assertEquals,
  assertExists,
  assertStrictEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { createNeatConfig, usualConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { Selection } from "@methods/Selection.ts";
import { DEFAULT_PLATEAU_DETECTION } from "@neat/PlateauDetector.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import {
  DEFAULT_RUST_FLUSH_BYTES,
  DEFAULT_RUST_FLUSH_RECORDS,
} from "@architecture/ErrorGuidedStructuralEvolution/constants.ts";

const targetError = (given: unknown) =>
  createNeatConfig({ targetError: given } as NeatOptions).targetError;

Deno.test("createNeatConfig - a value JSON has no word for reaches Rust", () => {
  assertStrictEquals(targetError(-0), 0);
  assertEquals(targetError(undefined), usualConfig().targetError);
  for (const given of [NaN, Infinity, -Infinity]) {
    const error = assertThrows(() => targetError(given), ConfigurationError);
    assertStringIncludes(error.message, String(given));
  }
  const { memory } = createNeatConfig({ memory: undefined });
  assertEquals(memory, usualConfig().memory);
});

Deno.test("createNeatConfig - an option that is gone is refused whatever its value", () => {
  for (const given of [{ filePath: "./MyCost.ts" }, {}, null, undefined]) {
    const error = assertThrows(
      () => createNeatConfig({ customCost: given } as NeatOptions),
      ConfigurationError,
      "customCost: ",
    );
    assertEquals(error.reason, "REMOVED_OPTION");
  }
});

Deno.test("createNeatConfig - a refusal without a reason is a ValidationError", () => {
  for (
    const squashBudget of [
      { allowedSquashes: "TANH" },
      { allowedSquashes: ["TANH", 3] },
      { squashWeights: ["TANH"] },
      { fixedOutputSquash: 7 },
    ]
  ) {
    assertThrows(
      () => createNeatConfig({ squashBudget } as unknown as NeatOptions),
      ValidationError,
    );
  }
});

Deno.test("createNeatConfig - the reader's memory reaches Rust, and its warnings the logger", () => {
  const variables: Record<string, string> = {
    DISCOVERY_WORKER_ENVELOPE_MB: "2669",
    DISCOVERY_HEAP_SIZE_MB: "4096",
    DISCOVERY_PER_WORKER_HEAP_CAP_MB: "266",
    DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB: "512",
  };
  const warnings: unknown[] = [];
  const quiet = () => {};
  const logger = {
    debug: quiet,
    info: quiet,
    warn: (message: unknown) => warnings.push(message),
    error: quiet,
  } as Logger;
  const before = getLogger();
  setLogger(logger);
  try {
    const { memory, threads, workerThreadCap } = createNeatConfig(
      { logger, threads: 12 },
      { get: (name) => variables[name] },
    );
    assertEquals(memory.maxAnalysisMemoryMb, 512);
    assertEquals(workerThreadCap, {
      maxMemoryMB: 2669,
      estimatedMemoryPerWorkerMB: 266,
    });
    assertEquals(threads, 10);
    assertEquals(warnings.length, 1);
    assertStringIncludes(String(warnings[0]), "capped from 12 to 10");
  } finally {
    setLogger(before);
  }
});

Deno.test("createNeatConfig - a reader without permission says nothing", () => {
  const { memory, workerThreadCap } = createNeatConfig({}, {
    get() {
      throw new Error("NotCapable: env access denied");
    },
  });
  assertEquals(memory, usualConfig().memory);
  assertEquals(workerThreadCap, usualConfig().workerThreadCap);
});

Deno.test("createNeatConfig - reads the environment of the program", async () => {
  // A program of its own, because the tests share their environment.
  const passed = ["PATH", "HOME", "DENO_DIR", "TMPDIR", "NEAT_AI_LIB_PATH"]
    .map((name) => [name, Deno.env.get(name)])
    .filter(([, value]) => value !== undefined);
  const code = `import { createNeatConfig } from "@config/NeatConfig.ts";
    console.log(createNeatConfig({}).memory.maxAnalysisMemoryMb);`;
  const { success, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: ["eval", "--config", "./deno.json", code],
    env: {
      ...Object.fromEntries(passed),
      DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB: "4096",
    },
    clearEnv: true,
  }).output();
  assertEquals(success, true, new TextDecoder().decode(stderr));
  // The line before it says where the library was loaded from.
  const said = new TextDecoder().decode(stdout).trim().split("\n");
  assertEquals(said.at(-1), "4096");
});

Deno.test("createNeatConfig - the cores of the machine set the usual threads", () => {
  const cores = Math.max(1, navigator.hardwareConcurrency ?? 1);
  const { heavyTaskWorkerCount, threads } = createNeatConfig({});
  assertEquals(threads, cores + heavyTaskWorkerCount);
});

Deno.test("createNeatConfig - the way parents are chosen is the caller's own", () => {
  for (const selection of Object.values(Selection)) {
    assertStrictEquals(createNeatConfig({ selection }).selection, selection);
  }
});

Deno.test("createNeatConfig - the settings cannot be replaced afterwards", () => {
  const config = createNeatConfig({}) as unknown as Record<string, unknown>;
  for (const name of ["threads", "outputRanges", "parallelEvaluation"]) {
    assertExists(config[name]);
    assertThrows(() => config[name] = [], TypeError, "Cannot assign");
  }
});

Deno.test("the defaults that TypeScript still keeps are the ones in Rust", () => {
  const usual = usualConfig();
  assertEquals(DEFAULT_PLATEAU_DETECTION, usual.plateauDetection);
  assertEquals(DEFAULT_RUST_FLUSH_BYTES, usual.discoveryRustFlushBytes);
  assertEquals(DEFAULT_RUST_FLUSH_RECORDS, usual.discoveryRustFlushRecords);
  const { power, tournamentProbability, tournamentSize } =
    usual.selectionPressure;
  assertEquals(Selection.POWER.power, power);
  assertEquals(Selection.TOURNAMENT.size, tournamentSize);
  assertEquals(Selection.TOURNAMENT.probability, tournamentProbability);
});
