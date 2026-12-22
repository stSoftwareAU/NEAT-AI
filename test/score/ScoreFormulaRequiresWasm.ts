/**
 * The score formula wrappers must throw when WASM is unavailable (Issue #4303).
 *
 * `wasmValuePenalty`, `wasmMagnitudePenalty`, `wasmMeanMagnitudePenalty`,
 * `wasmSumMagnitudePenalties`, `wasmCalculateScore` and `wasmMagnitudeCost`
 * call NEAT-AI-core's score formula. None of them keeps a TypeScript copy of
 * that formula, so when the bundle was never initialised each must throw a
 * named error rather than return `undefined` or compute the answer elsewhere.
 *
 * WASM auto-initialises in the test process, so the "never initialised" state
 * cannot be reached there. As in `test/score/ScoreScanRequiresWasm.ts`, each
 * case runs in a child process that imports only the WASM wrapper modules
 * (not the auto-init module).
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";

/** What one wrapper call did in the child process. */
interface Outcome {
  threw: boolean;
  message: string;
}

/** Everything the child process reports, in a single round trip. */
interface ChildReport {
  /** Positive control: WASM must report unavailable in this child. */
  available: boolean;
  valuePenalty: Outcome;
  magnitudePenalty: Outcome;
  meanMagnitudePenalty: Outcome;
  sumMagnitudePenalties: Outcome;
  calculateScore: Outcome;
  magnitudeCost: Outcome;
}

/**
 * Call each score formula wrapper once in a child process that never
 * initialises WASM.
 */
async function probeChild(): Promise<ChildReport> {
  const code =
    `import { isWasmActivationAvailable } from "@wasm/WasmModuleLoader.ts";
import {
  wasmCalculateScore,
  wasmMagnitudeCost,
  wasmMagnitudePenalty,
  wasmMeanMagnitudePenalty,
  wasmSumMagnitudePenalties,
  wasmValuePenalty,
} from "@wasm/WasmStandaloneFunctions.ts";

const attempt = (call) => {
  try {
    const value = call();
    return { threw: false, message: String(value) };
  } catch (error) {
    return { threw: true, message: String(error?.message ?? error) };
  }
};

const out = {
  available: isWasmActivationAvailable(),
  valuePenalty: attempt(() => wasmValuePenalty(10)),
  magnitudePenalty: attempt(() => wasmMagnitudePenalty(10)),
  meanMagnitudePenalty: attempt(() =>
    wasmMeanMagnitudePenalty(new Float64Array([10]))
  ),
  sumMagnitudePenalties: attempt(() =>
    wasmSumMagnitudePenalties(new Float64Array([10]), new Float64Array([100]))
  ),
  calculateScore: attempt(() =>
    wasmCalculateScore({
      error: 0.1,
      hiddenNeuronCount: 1,
      synapseCount: 1,
      squashComplexityPenalty: 0,
      meanValuePenalty: 0,
      growthCost: 1e-4,
      semanticVersion: "4.0.0",
    })
  ),
  magnitudeCost: attempt(() => wasmMagnitudeCost()),
};

console.log(JSON.stringify(out));`;

  const passThrough: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "DENO_DIR", "TMPDIR"]) {
    const value = Deno.env.get(key);
    if (value !== undefined) passThrough[key] = value;
  }
  const command = new Deno.Command(Deno.execPath(), {
    args: ["eval", "--config", "./deno.json", code],
    env: passThrough,
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  });
  const { code: status, stdout, stderr } = await command.output();
  const out = new TextDecoder().decode(stdout).trim();
  assertEquals(status, 0, `child failed: ${new TextDecoder().decode(stderr)}`);
  return JSON.parse(out.split("\n").at(-1)!);
}

const report = await probeChild();

Deno.test("score formula: positive control, WASM is not initialised in the child", () => {
  assertEquals(
    report.available,
    false,
    "the child must never initialise WASM, or the throw cases prove nothing",
  );
});

function assertThrowsNotInitialised(
  outcome: Outcome,
  functionName: string,
): void {
  assert(
    outcome.threw,
    `${functionName} must throw when WASM was never initialised, ` +
      `but returned ${outcome.message}`,
  );
  assertStringIncludes(
    outcome.message,
    `WasmStandaloneFunctions.${functionName} requires the NEAT-AI-core WASM bundle`,
  );
  assertStringIncludes(outcome.message, "never initialised");
}

Deno.test("score formula: wasmValuePenalty throws without WASM", () => {
  assertThrowsNotInitialised(report.valuePenalty, "wasmValuePenalty");
});

Deno.test("score formula: wasmMagnitudePenalty throws without WASM", () => {
  assertThrowsNotInitialised(report.magnitudePenalty, "wasmMagnitudePenalty");
});

Deno.test("score formula: wasmMeanMagnitudePenalty throws without WASM", () => {
  assertThrowsNotInitialised(
    report.meanMagnitudePenalty,
    "wasmMeanMagnitudePenalty",
  );
});

Deno.test("score formula: wasmSumMagnitudePenalties throws without WASM", () => {
  assertThrowsNotInitialised(
    report.sumMagnitudePenalties,
    "wasmSumMagnitudePenalties",
  );
});

Deno.test("score formula: wasmCalculateScore throws without WASM", () => {
  assertThrowsNotInitialised(report.calculateScore, "wasmCalculateScore");
});

Deno.test("score formula: wasmMagnitudeCost throws without WASM", () => {
  assertThrowsNotInitialised(report.magnitudeCost, "wasmMagnitudeCost");
});
