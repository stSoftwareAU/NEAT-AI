/**
 * Score scans and calculation must throw when WASM is unavailable.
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
 * first imports only the wrapper modules, then imports Score.ts with the
 * workers' skip flag set, which must leave the bundle unloaded. It then loads
 * the real bundle through the worker's synchronous initialiser with score
 * exports and the network constructor omitted. The real magnitude_cost export
 * remains usable; score calculation must still refuse, even with a populated
 * cache.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { calculate } from "@architecture/Score.ts";
import { Creature } from "@creature";

/** What one wrapper call did in the child process. */
interface Outcome {
  threw: boolean;
  message: string;
}

/** Everything the child process reports, in a single round trip. */
interface ChildReport {
  /** Positive control: WASM is unavailable before the wrapper probes. */
  available: boolean;
  computeScoreComponents: Outcome;
  scanMaxWeight: Outcome;
  scanMaxBias: Outcome;
  /** Whether importing Score.ts under the workers' skip flag loaded WASM. */
  loadedByScoreImport: boolean;
  magnitudeCost: number;
  controlScore: number;
  availableForCalculate: boolean;
  calculateCold: Outcome;
  calculateCached: Outcome;
}

/**
 * Probe wrapper and public scoring refusals in an isolated child process.
 *
 * The initial wrapper probes run before any bundle loading. The calculate
 * probes omit the score capabilities but retain real bindings for import.
 */
async function probeChild(): Promise<ChildReport> {
  const control = Creature.fromJSON({
    input: 1,
    output: 1,
    semanticVersion: "4.0.0",
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
  });
  const controlScore = calculate(control, 0.1, 0.001);
  const code =
    `import { isWasmActivationAvailable } from "@wasm/WasmModuleLoader.ts";
import {
  wasmComputeScoreComponents,
  wasmMagnitudeCost,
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
  controlScore: ${controlScore},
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

const { setSkipWasmAutoInit } = await import("@globalAccessors");
setSkipWasmAutoInit(true);
// Import errors fail the child; they must never satisfy a calculate refusal.
const { calculate } = await import("@architecture/Score.ts");
out.loadedByScoreImport = isWasmActivationAvailable();
const { initWasmActivationSync } = await import("@wasm/WasmModuleLoader.ts");
const bindings = await import("./wasm_activation/pkg/wasm_activation.js");
const bytes = await Deno.readFile("./wasm_activation/pkg/wasm_activation_bg.wasm");
if (!initWasmActivationSync({
  ...bindings,
  CompiledNetwork: null,
  compute_score_components: undefined,
  calculate_score: undefined,
}, bytes)) throw new Error("child could not initialise the real bundle");

const { Creature } = await import("@creature");
const creature = Creature.fromJSON(${JSON.stringify(control.exportJSON())});
out.magnitudeCost = wasmMagnitudeCost();
out.availableForCalculate = isWasmActivationAvailable();
out.calculateCold = attempt(() => calculate(creature, 0.1, 0.001));
creature.cachedScoreComponents = ${
      JSON.stringify(control.cachedScoreComponents)
    };
out.calculateCached = attempt(() => calculate(creature, 0.1, 0.001));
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

function assertThrowsRequiresWasm(
  outcome: Outcome,
  functionName: string,
): void {
  assert(
    outcome.threw,
    `${functionName} must throw when its WASM capability is unavailable`,
  );
  assertStringIncludes(
    outcome.message,
    `WasmStandaloneFunctions.${functionName} requires the NEAT-AI-core WASM bundle`,
  );
  assertStringIncludes(outcome.message, "never initialised");
}

Deno.test("score scans: wasmScanMaxWeight throws without WASM", () => {
  assertThrowsRequiresWasm(report.scanMaxWeight, "wasmScanMaxWeight");
});

Deno.test("score scans: wasmScanMaxBias throws without WASM", () => {
  assertThrowsRequiresWasm(report.scanMaxBias, "wasmScanMaxBias");
});

Deno.test("score scans: wasmComputeScoreComponents throws without WASM", () => {
  assertThrowsRequiresWasm(
    report.computeScoreComponents,
    "wasmComputeScoreComponents",
  );
});

Deno.test("calculate: importing Score.ts in a worker that defers auto-init does not load WASM", () => {
  assertEquals(report.loadedByScoreImport, false);
});

Deno.test("calculate: core's magnitude cost is usable but activation is unavailable", () => {
  assertEquals(report.magnitudeCost, 100);
  assertEquals(report.controlScore, 0.8999);
  assertEquals(report.availableForCalculate, false);
});

Deno.test("calculate: cold cache throws without WASM", () => {
  assertThrowsRequiresWasm(
    report.calculateCold,
    "wasmComputeScoreComponents",
  );
});

Deno.test("calculate: populated cache still requires the WASM score formula", () => {
  assertThrowsRequiresWasm(report.calculateCached, "wasmCalculateScore");
});
