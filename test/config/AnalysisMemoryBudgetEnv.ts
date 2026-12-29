/**
 * Tests for the Discovery analysis memory budget read from the environment
 * (Issue #3565), with an injected reader so that they never touch the real
 * process environment.
 */
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { MemoryConfig } from "@config/MemoryConfig.ts";
import { assert, assertEquals } from "@std/assert";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";

const ANALYSIS_MEMORY_BUDGET_ENV = "DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB";

/** Minimal recording logger capturing warnings. */
function makeRecordingLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  const logger = {
    debug: () => {},
    info: () => {},
    warn: (message: string) => warnings.push(message),
    error: () => {},
  } as unknown as Logger;
  return { logger, warnings };
}

/** The memory settings for `memory`, with `raw` exported by the runner. */
function resolved(raw?: string, memory?: MemoryConfig) {
  const { logger, warnings } = makeRecordingLogger();
  const prior = getLogger();
  setLogger(logger);
  try {
    const config = createNeatConfig({ memory, logger }, {
      get: (name) => name === ANALYSIS_MEMORY_BUDGET_ENV ? raw : undefined,
    });
    return { memory: config.memory, warnings };
  } finally {
    setLogger(prior);
  }
}

Deno.test("analysis memory budget: unset env yields no budget", () => {
  assertEquals(resolved().memory.maxAnalysisMemoryMb, 0);
  assertEquals(
    resolved(undefined, { maxAnalysisMemoryMb: 128 }).memory
      .maxAnalysisMemoryMb,
    128,
  );
});

Deno.test("analysis memory budget: positive integer is the budget", () => {
  assertEquals(resolved(" 2048 ").memory.maxAnalysisMemoryMb, 2048);
});

Deno.test("analysis memory budget: invalid values warn and fall back", () => {
  for (const raw of ["0", "-512", "abc", "1024.5", "Infinity"]) {
    const { memory, warnings } = resolved(raw);
    assertEquals(memory.maxAnalysisMemoryMb, 0, `${raw} must not set a budget`);
    assertEquals(warnings.length, 1, `${raw} must warn loudly`);
    assert(
      warnings[0].includes(ANALYSIS_MEMORY_BUDGET_ENV),
      "the warning names the offending variable",
    );
  }
});

Deno.test("analysis memory budget: empty value is unconfigured, not invalid", () => {
  const { memory, warnings } = resolved("   ");
  assertEquals(memory.maxAnalysisMemoryMb, 0);
  assertEquals(warnings, []);
});

Deno.test("analysis memory budget: env joins the other memory options", () => {
  const { memory } = resolved("4096", { enabled: false });
  assertEquals(memory.maxAnalysisMemoryMb, 4096);
  assertEquals(memory.enabled, false);
});

Deno.test("analysis memory budget: explicit option wins over env", () => {
  assertEquals(
    resolved("4096", { maxAnalysisMemoryMb: 512 }).memory.maxAnalysisMemoryMb,
    512,
  );
  // An explicit 0 is a deliberate "no budget" and must not be re-seeded.
  assertEquals(
    resolved("4096", { maxAnalysisMemoryMb: 0 }).memory.maxAnalysisMemoryMb,
    0,
  );
});

/**
 * Run `createNeatConfig` in a child process so the environment stays hermetic:
 * `deno test --parallel` shares one process environment across test files, so
 * setting the variable in-process would leak into unrelated default assertions.
 *
 * @returns the `memory.maxAnalysisMemoryMb` values the child resolved.
 */
async function budgetsFromChild(
  env: Record<string, string>,
  optionsLiteral: string[],
): Promise<number[]> {
  const code = `import { createNeatConfig } from "@config/NeatConfig.ts";
console.log(JSON.stringify([${
    optionsLiteral.map((o) =>
      `createNeatConfig(${o}).memory.maxAnalysisMemoryMb`
    ).join(",")
  }]));`;
  // A cleared environment (plus the few variables that find Deno's cache and the Rust library)
  // guarantees the "unset" case really is unset, whatever the parent carries.
  const passThrough: Record<string, string> = {};
  for (
    const key of ["PATH", "HOME", "DENO_DIR", "TMPDIR", "NEAT_AI_LIB_PATH"]
  ) {
    const value = Deno.env.get(key);
    if (value !== undefined) passThrough[key] = value;
  }
  const command = new Deno.Command(Deno.execPath(), {
    args: ["eval", "--config", "./deno.json", code],
    env: { ...passThrough, ...env },
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  });
  const { code: status, stdout, stderr } = await command.output();
  const out = new TextDecoder().decode(stdout).trim();
  assertEquals(
    status,
    0,
    `child failed: ${new TextDecoder().decode(stderr)}`,
  );
  return JSON.parse(out.split("\n").at(-1)!);
}

Deno.test("createNeatConfig: runner-exported budget seeds memory.maxAnalysisMemoryMb", async () => {
  const [seeded, explicitWins] = await budgetsFromChild(
    { [ANALYSIS_MEMORY_BUDGET_ENV]: "4096" },
    ["{}", "{ memory: { maxAnalysisMemoryMb: 512 } }"],
  );
  assertEquals(seeded, 4096, "env budget reaches the parsed config");
  assertEquals(explicitWins, 512, "an explicit option wins over the env value");
});

Deno.test("createNeatConfig: budget stays off when the runner exports nothing", async () => {
  const [unset] = await budgetsFromChild({}, ["{}"]);
  assertEquals(unset, 0, "behaviour is unchanged without the env variable");
});
