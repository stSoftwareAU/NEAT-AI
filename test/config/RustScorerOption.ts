/**
 * Where the settings of the scorer program come from (Issues #3865, #3871): an
 * option beats the environment, which beats what is usual.
 *
 * All tests share one environment, so a child process looks these up. `quality.sh`
 * sets some of the variables, and the child starts without them.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";

type Settings = Record<string, string>;
type Outcome = Partial<RequiredRustScorerConfig> & { refused?: string };

const ENABLED = "NEAT_AI_RUST_SCORER_ENABLED";
const BINARY = "NEAT_AI_RUST_SCORER_BINARY_PATH";
const STRICT = "NEAT_AI_RUST_SCORER_STRICT";

/** What each pair of variables and options comes to. */
async function resolve(cases: [Settings, unknown][]): Promise<Outcome[]> {
  const code = `import { createNeatConfig } from "./mod.ts";
const found = ${JSON.stringify(cases)}.map(([variables, rustScorer]) => {
  for (const name of ${JSON.stringify([ENABLED, BINARY, STRICT])}) {
    Deno.env.delete(name);
  }
  for (const pair of Object.entries(variables)) Deno.env.set(...pair);
  try {
    return createNeatConfig({ rustScorer: rustScorer ?? undefined }).rustScorer;
  } catch (error) {
    return { refused: String(error) };
  }
});
console.log(JSON.stringify(found));`;
  const kept = ["PATH", "HOME", "DENO_DIR", "TMPDIR", "NEAT_AI_LIB_PATH"];
  const { code: status, stdout, stderr } = await new Deno.Command(
    Deno.execPath(),
    {
      args: ["eval", "--config", "./deno.json", code],
      env: Object.fromEntries(
        kept.flatMap((name) => {
          const value = Deno.env.get(name);
          return value === undefined ? [] : [[name, value]];
        }),
      ),
      clearEnv: true,
      stdout: "piped",
      stderr: "piped",
    },
  ).output();
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
  assertEquals(status, 0, text(stderr));
  return JSON.parse(text(stdout).split("\n").at(-1)!);
}

Deno.test("an option beats the environment, which beats what is usual", async () => {
  const both = { [ENABLED]: "1", [BINARY]: "/opt/scorer" };
  const found = await resolve([
    [{}, null],
    [{}, { enabled: true, timeoutMs: "1500" }],
    [both, null],
    [both, { enabled: false }],
    // The options of one run say nothing about the next.
    [both, null],
  ]);
  assertEquals(
    found.map(({ enabled, binaryPath }) => [enabled, binaryPath]),
    [
      [false, "rust_scorer"],
      [true, "rust_scorer"],
      [true, "/opt/scorer"],
      [false, "/opt/scorer"],
      [true, "/opt/scorer"],
    ],
  );
  assertEquals(found[1].timeoutMs, 1500, "a number may come as text");
});

Deno.test("NEAT_AI_RUST_SCORER_STRICT can no longer be off", async () => {
  const off = ["0", "false", "FALSE", "no", " No "];
  const other = ["1", "true", "yes", "", "   ", "maybe"];
  const found = await resolve(
    [...off, ...other].map((value) => [{ [STRICT]: value }, null]),
  );
  for (const { refused } of found.slice(0, off.length)) {
    assertStringIncludes(refused ?? "", "ConfigurationError");
    assertStringIncludes(refused ?? "", "#3871");
  }
  assertEquals(
    found.slice(off.length).map(({ refused }) => refused),
    other.map(() => undefined),
  );
});
