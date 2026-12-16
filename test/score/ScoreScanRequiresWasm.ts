/**
 * Score scans must throw when WASM is unavailable (Issue #4294).
 *
 * `scanMaxForWeightChange` and `scanMaxForBiasChange` used to keep a
 * TypeScript copy of core's max/second-max scan for the case where the old
 * value was not found. Every scan now goes through `wasmScanMaxWeight` /
 * `wasmScanMaxBias`, and those wrappers must throw, rather than return
 * `undefined` or quietly compute the answer elsewhere, when the bundle was
 * never initialised.
 *
 * WASM auto-initialises in the test process, so the "never initialised" state
 * cannot be reached there. Each case therefore runs in a child process that
 * imports only the WASM wrapper modules (not the auto-init module), the same
 * way `test/config/RustScorerOption.ts` spawns its child.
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
  computeScoreComponents: Outcome;
  scanMaxWeight: Outcome;
  scanMaxBias: Outcome;
}

/**
 * Call each WASM wrapper once in a child process that never initialises WASM.
 *
 * Only the two wrapper modules are imported. Importing the auto-init module
 * would start WASM loading, which is exactly what this check must avoid.
 */
async function probeChild(): Promise<ChildReport> {
  const code =
    `import { isWasmActivationAvailable } from "@wasm/WasmModuleLoader.ts";
import {
  wasmComputeScoreComponents,
  wasmScanMaxBias,
  wasmScanMaxWeight,
} from "@wasm/WasmStandaloneFunctions.ts";

const attempt = (call) => {
  try {
    call();
    return { threw: false, message: "" };
  } catch (error) {
    return { threw: true, message: String(error?.message ?? error) };
  }
};

const out = {
  available: isWasmActivationAvailable(),
  computeScoreComponents: attempt(() =>
    wasmComputeScoreComponents(new Float64Array([1]), new Float64Array([2]))
  ),
  scanMaxWeight: attempt(() =>
    wasmScanMaxWeight(new Float64Array([1]), new Float64Array([2]), 0, 3)
  ),
  scanMaxBias: attempt(() =>
    wasmScanMaxBias(new Float64Array([1]), new Float64Array([2]), 0, 3)
  ),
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

Deno.test("score scans: positive control, WASM is not initialised in the child", () => {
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
    `${functionName} must throw when WASM was never initialised`,
  );
  assertStringIncludes(
    outcome.message,
    `WasmStandaloneFunctions.${functionName} requires the NEAT-AI-core WASM bundle`,
  );
  assertStringIncludes(outcome.message, "never initialised");
}

Deno.test("score scans: wasmScanMaxWeight throws without WASM", () => {
  assertThrowsNotInitialised(report.scanMaxWeight, "wasmScanMaxWeight");
});

Deno.test("score scans: wasmScanMaxBias throws without WASM", () => {
  assertThrowsNotInitialised(report.scanMaxBias, "wasmScanMaxBias");
});

Deno.test("score scans: wasmComputeScoreComponents throws without WASM", () => {
  assertThrowsNotInitialised(
    report.computeScoreComponents,
    "wasmComputeScoreComponents",
  );
});
