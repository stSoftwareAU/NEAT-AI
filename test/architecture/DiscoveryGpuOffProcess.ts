/**
 * `NEAT_AI_DISCOVERY_GPU=off` must keep NEAT-AI away from the GPU (Issue #4200).
 *
 * Both `check_gpu_available` and `analyze_parallel` create a Vulkan wgpu
 * instance, which loads Mesa and libLLVM into the process and can abort it
 * (SIGABRT). The variable is read in-process, so each case runs the real
 * library path in a child process whose environment starts cleared. The
 * parent then checks what the child reports and which GPU driver libraries
 * it has mapped.
 *
 * The child script is an inline string, as in `test/config/RustScorerOption.ts`,
 * so no helper file sits under `test/` for `deno test` to collect.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";
import { DISCOVERY_GPU_ENV } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";

/** What one child process reports back. */
interface ChildReport {
  /** Whether the discovery library is available in the child. */
  libraryAvailable: boolean;
  /** `getGpuBackendInfo()` in the child. */
  info: { available: boolean; reason?: string };
  /**
   * `analyzeParallel({ requireGpu: false })` in the child, or null when the
   * child was started with `runAnalysis` false.
   */
  analysis: { success: boolean; error?: string } | null;
  /** GPU driver libraries mapped into the child (Linux only). */
  gpuLibs: string[];
  /**
   * Discovery symbols NEAT-AI called on a recording stand-in library, through
   * the same probe and analysis entry points. This proves which FFI calls are
   * made even on a host with no Discovery build, where the real library does
   * not load and the `/proc/self/maps` check cannot bite.
   */
  recordedCalls: string[];
}

const LIBRARY_URL = new URL(
  "../../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts",
  import.meta.url,
).href;
const OPERATIONS_URL = new URL(
  "../../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts",
  import.meta.url,
).href;
const CONFIG_PATH = fromFileUrl(new URL("../../deno.json", import.meta.url));

/**
 * Run the probe in a child process with only the given environment, plus
 * PATH, HOME and the module cache and library override when they are set in
 * the parent. The native analysis runs in the child only when `runAnalysis`
 * is true; otherwise the child reports `analysis: null` and never calls
 * `analyze_parallel`, so an input that is not meant to reach the native pass
 * cannot abort the child.
 */
async function runChild(
  env: Record<string, string>,
  runAnalysis: boolean,
): Promise<ChildReport> {
  const analysisCode = runAnalysis
    ? "await ops.analyzeParallel({ requireGpu: false })"
    : "null";
  const code = `
(async () => {
  const lib = await import(${JSON.stringify(LIBRARY_URL)});
  const ops = await import(${JSON.stringify(OPERATIONS_URL)});
  const libraryAvailable = lib.isRustDiscoveryEnabled();
  const info = lib.getGpuBackendInfo();
  const analysis = ${analysisCode};
  const recordedCalls = [];
  const symbols = new Proxy({}, {
    get: (_target, name) => () => {
      recordedCalls.push(String(name));
      return name === "analyze_parallel" ? Promise.resolve(null) : null;
    },
  });
  lib.__setRustDiscoveryLibraryForTests({ symbols, close() {} });
  lib.isRustDiscoveryEnabled();
  lib.getGpuBackendInfo();
  ${runAnalysis ? "await ops.analyzeParallel({ requireGpu: false });" : ""}
  lib.__setRustDiscoveryLibraryForTests(null);
  let gpuLibs = [];
  if (Deno.build.os === "linux") {
    const maps = await Deno.readTextFile("/proc/self/maps");
    const found = new Set();
    for (const line of maps.split("\\n")) {
      const slash = line.indexOf("/");
      if (slash < 0) continue;
      const mapped = line.slice(slash);
      if (!/lib(vulkan|EGL|GL|GLX|LLVM)[^/]*$/.test(mapped)) continue;
      found.add(mapped.slice(mapped.lastIndexOf("/") + 1));
    }
    gpuLibs = [...found].sort();
  }
  console.log(JSON.stringify({ libraryAvailable, info, analysis, gpuLibs, recordedCalls }));
})();
`;

  const passThrough: Record<string, string> = { ...env };
  for (
    const key of ["PATH", "HOME", "DENO_DIR", "NEAT_AI_DISCOVERY_LIB_PATH"]
  ) {
    const value = Deno.env.get(key);
    if (value !== undefined && passThrough[key] === undefined) {
      passThrough[key] = value;
    }
  }

  const command = new Deno.Command(Deno.execPath(), {
    args: ["eval", "--config", CONFIG_PATH, "-A", code],
    env: passThrough,
    clearEnv: true,
    stdout: "piped",
    stderr: "piped",
  });
  const { code: status, stdout, stderr } = await command.output();
  const decoder = new TextDecoder();
  assertEquals(
    status,
    0,
    `child failed (status ${status}): ${decoder.decode(stderr)}`,
  );
  const lines = decoder.decode(stdout).split("\n").filter((l) =>
    l.trim() !== ""
  );
  return JSON.parse(lines.at(-1)!) as ChildReport;
}

const gpuOff = await runChild(
  { [DISCOVERY_GPU_ENV]: "off", NEAT_SCORER_GPU: "off" },
  true,
);
const gpuUnset = await runChild({}, false);

Deno.test("DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable", () => {
  assertEquals(gpuOff.info.available, false);
  assertStringIncludes(gpuOff.info.reason ?? "", DISCOVERY_GPU_ENV);
});

Deno.test("DiscoveryGpuOff: analyzeParallel refuses the native pass even with requireGpu false", () => {
  if (gpuOff.libraryAvailable) {
    assert(
      gpuOff.analysis !== null,
      "the library is loaded, so a result is expected",
    );
    assertEquals(gpuOff.analysis.success, false);
    assertStringIncludes(gpuOff.analysis.error ?? "", DISCOVERY_GPU_ENV);
  } else {
    assertEquals(gpuOff.analysis, null);
  }
});

// /proc/self/maps exists only on Linux, so the test is skipped elsewhere.
Deno.test({
  name: "DiscoveryGpuOff: no GPU driver library is mapped on Linux",
  ignore: Deno.build.os !== "linux",
  fn: () => {
    assertEquals(gpuOff.gpuLibs, []);
  },
});

/** The Discovery symbols that create a wgpu instance. */
const GPU_SYMBOLS = ["check_gpu_available", "analyze_parallel"];

Deno.test("DiscoveryGpuOff: a discovery probe and analysis pass never call a GPU-creating symbol", () => {
  for (const symbol of GPU_SYMBOLS) {
    assert(
      !gpuOff.recordedCalls.includes(symbol),
      `${symbol} must not be called with the GPU off: ${gpuOff.recordedCalls}`,
    );
  }
});

Deno.test("DiscoveryGpuOff: with the variable unset the probe does reach check_gpu_available", () => {
  // The control: the recording library sees the probe when nothing disables
  // it, so an empty record above means the call was refused, not unrecorded.
  assert(
    gpuUnset.recordedCalls.includes("check_gpu_available"),
    `expected the GPU probe to be called: ${gpuUnset.recordedCalls}`,
  );
});

Deno.test("DiscoveryGpuOff: an unset variable does not blame NEAT_AI_DISCOVERY_GPU", () => {
  assert(
    !(gpuUnset.info.reason ?? "").includes(DISCOVERY_GPU_ENV),
    `an unset variable must not appear in the reason: ${gpuUnset.info.reason}`,
  );
});
