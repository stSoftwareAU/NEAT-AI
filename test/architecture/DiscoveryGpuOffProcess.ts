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
 * The outcome checks bite only against a real Discovery library. Set
 * `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` (with `NEAT_AI_DISCOVERY_LIB_PATH`) to make
 * a missing or unloadable library fail the run.
 * `.github/workflows/discovery-gpu-off.yml` runs that lane against a built
 * NEAT-AI-Discovery on every pull request.
 *
 * The child script is an inline string, as in `test/config/RustScorerOption.ts`,
 * so the child needs no script file of its own. The shared `/proc/self/maps`
 * matcher lives in `test/architecture/_discoveryGpuLibs.ts`.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";
import { DISCOVERY_GPU_ENV } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import {
  currentGpuLibraries,
  mappedGpuLibraries,
} from "./_discoveryGpuLibs.ts";

/** Whether this run must exercise a real Discovery library (the CI lane). */
const REQUIRE_LIB = Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") === "1";

/** What one child process reports back. */
interface ChildReport {
  /** Whether the discovery library is available in the child. */
  libraryAvailable: boolean;
  /** `getGpuBackendInfo()` in the child. */
  info: { available: boolean; reason?: string };
  /**
   * `analyzeParallel({ requireGpu: false })` in the child, or null when the
   * child was started with `runAnalysis` false or no library loaded.
   */
  analysis: { success: boolean; error?: string } | null;
  /**
   * One full `recordDirectory` discovery pass in the child (Issue #4200
   * criterion 1), or null when the child was started with `runAnalysis` false.
   */
  discoveryPass: { completed: boolean; structuralProposals: number } | null;
  /** GPU driver libraries mapped into the child, after every call (Linux only). */
  gpuLibs: string[];
}

const LIBRARY_URL = new URL(
  "../../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts",
  import.meta.url,
).href;
const OPERATIONS_URL = new URL(
  "../../src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts",
  import.meta.url,
).href;
const GPU_LIBS_URL = new URL("./_discoveryGpuLibs.ts", import.meta.url).href;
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
  boundaryOnly = false,
): Promise<ChildReport> {
  // `boundaryOnly` sends one deliberately unreadable request to the native
  // analysis boundary: it is admitted (or refused for configuration) before the
  // missing dataset fails it, and no discovery pass is run.
  const analysisCode = boundaryOnly
    ? `await ops.analyzeParallel({
        requireGpu: false,
        parquetFile: "/nonexistent/gpu-on.parquet",
        creature: {
          neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
          synapses: [{ from_uuid: "input-0", to_uuid: "output-0", weight: 0.4 }],
          input: 1,
          output: 1,
        },
        focusNeurons: ["output-0"],
      })`
    : runAnalysis
    ? "await ops.analyzeParallel({ requireGpu: false })"
    : "null";
  const discoveryPassCode = runAnalysis && !boundaryOnly
    ? "await runDiscoveryPass()"
    : "null";
  const code = `
(async () => {
  const lib = await import(${JSON.stringify(LIBRARY_URL)});
  const ops = await import(${JSON.stringify(OPERATIONS_URL)});
  const gpu = await import(${JSON.stringify(GPU_LIBS_URL)});
  const { recordDirectory } = await import(
    "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts"
  );
  const { makeDataDir } = await import("@architecture/DataSet.ts");
  const { createNeatConfig } = await import("@config/NeatConfig.ts");
  const { Creature } = await import("@creature");

  // One full discovery pass (record, then analyse) over a small dataset, the
  // way a worker runs one for evolveDir.
  async function runDiscoveryPass() {
    const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
    const records = [];
    for (let i = 0; i < 50; i++) {
      const a = (i % 7) / 7;
      const b = (i % 5) / 5;
      records.push({ input: [a, b], output: [a * b] });
    }
    const dataDir = makeDataDir(records, 25);
    const baseDirectory = await Deno.makeTempDir({ prefix: "gpu-off-pass-" });
    try {
      const result = await recordDirectory(
        creature,
        dataDir,
        createNeatConfig({
          discoveryBaseDirectory: baseDirectory,
          discoverySampleRate: 1,
          discoveryBatchSize: 50,
          discoveryMaxNeurons: 3,
          discoveryRecordTimeOutMinutes: 0.05,
          discoveryAnalysisTimeoutMinutes: 0.05,
          log: 0,
        }),
      );
      // Count only what analyze_parallel produces. Squash candidates and
      // removeHarmfulNeurons are left out: the TypeScript harmful-neuron and
      // squash analyses over recorded activations never touch the GPU, so they
      // may still propose with it off (and from a randomly weighted creature).
      const structuralProposals = (result.addHelpfulSynapses?.length ?? 0) +
        (result.addHelpfulNeurons?.length ?? 0) +
        (result.coordinatedStructuralCandidates?.length ?? 0) +
        (result.removalCandidates?.length ?? 0) +
        (result.removeHarmfulSynapse ? 1 : 0);
      return { completed: true, structuralProposals };
    } finally {
      await Deno.remove(dataDir, { recursive: true });
      await Deno.remove(baseDirectory, { recursive: true });
    }
  }

  const libraryAvailable = lib.isRustDiscoveryEnabled();
  const info = await lib.getGpuBackendInfo();
  const analysis = ${analysisCode};
  const discoveryPass = ${discoveryPassCode};
  const gpuLibs = gpu.currentGpuLibraries();
  console.log(
    JSON.stringify({ libraryAvailable, info, analysis, discoveryPass, gpuLibs }),
  );
})();
`;

  const passThrough: Record<string, string> = { ...env };
  for (
    const key of [
      "PATH",
      "HOME",
      "DENO_DIR",
      "NEAT_AI_DISCOVERY_LIB_PATH",
      "NEAT_AI_LIB_PATH",
    ]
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
// The supported explicit on-values, through the real probe and the analysis
// boundary. A GPU need not exist: the point is that none is refused as invalid
// configuration, which is how Discovery treats any value it does not parse.
const GPU_ON_VALUES = ["on", "auto", " ON "] as const;
const gpuOn = new Map<string, ChildReport>(
  await Promise.all(
    GPU_ON_VALUES.map(async (value) =>
      [
        value,
        await runChild({ [DISCOVERY_GPU_ENV]: value }, true, true),
      ] as const
    ),
  ),
);

// Runs only in the lane that builds the real library (NEAT_AI_DISCOVERY_REQUIRE_LIB=1),
// where a missing library must fail the job rather than let the checks below
// pass against nothing.
Deno.test({
  name:
    "DiscoveryGpuOff: a real Discovery library is present when the lane requires one",
  ignore: !REQUIRE_LIB,
  fn: () => {
    assert(
      gpuOff.libraryAvailable,
      "NEAT_AI_DISCOVERY_REQUIRE_LIB=1 but the Discovery library did not load; " +
        "build NEAT-AI-Discovery and set NEAT_AI_DISCOVERY_LIB_PATH",
    );
  },
});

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

Deno.test("DiscoveryGpuOff: a full discovery pass completes with no structural proposal", () => {
  // With the GPU off every analyze_parallel call is refused, and only that
  // native pass proposes synapses or neurons to add and synapses to remove. The
  // TypeScript harmful-neuron and squash analyses are not counted here.
  assert(gpuOff.discoveryPass !== null, "the GPU-off child runs one pass");
  assertEquals(gpuOff.discoveryPass.completed, true);
  assertEquals(gpuOff.discoveryPass.structuralProposals, 0);
});

// /proc/self/maps exists only on Linux, so the test is skipped elsewhere. The
// maps are read after the probe, the analysis call and the full discovery pass.
Deno.test({
  name: "DiscoveryGpuOff: no GPU driver library is mapped on Linux",
  ignore: Deno.build.os !== "linux",
  fn: () => {
    assertEquals(gpuOff.gpuLibs, []);
  },
});

// Positive control for the check above: a driver-named library really mapped
// into a live process is seen in /proc/self/maps, so an empty list means
// nothing was mapped rather than that the check is blind. The real probe is not
// the control, because Discovery only reaches Vulkan on a host with a usable
// GPU, which the CI lane does not have.
Deno.test({
  name:
    "DiscoveryGpuOff: a driver-named library mapped into this process is detected",
  ignore: Deno.build.os !== "linux",
  fn: async () => {
    assertEquals(currentGpuLibraries(), []);
    const maps = await Deno.readTextFile("/proc/self/maps");
    const libm = maps.split("\n").map((line) => line.slice(line.indexOf("/")))
      .find((path) => /\/libm\.so[^/]*$/.test(path));
    assert(libm !== undefined, "libm is mapped into every Deno process");
    const dir = await Deno.makeTempDir({ prefix: "gpu-lib-control-" });
    try {
      const fake = `${dir}/libvulkan.so.1`;
      await Deno.copyFile(libm, fake);
      const library = Deno.dlopen(fake, {});
      try {
        assertEquals(currentGpuLibraries(), ["libvulkan.so.1"]);
      } finally {
        library.close();
      }
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("mappedGpuLibraries: finds Vulkan, Mesa, EGL and LLVM mappings and ignores others", () => {
  const maps = [
    "7f00-7f10 r-xp 00000000 08:01 1 /usr/lib/x86_64-linux-gnu/libvulkan.so.1.3.204",
    "7f10-7f20 r-xp 00000000 08:01 2 /usr/lib/x86_64-linux-gnu/libLLVM-15.so.1",
    "7f20-7f30 r-xp 00000000 08:01 3 /usr/lib/x86_64-linux-gnu/libEGL_mesa.so.0",
    "7f30-7f40 r-xp 00000000 08:01 4 /usr/lib/x86_64-linux-gnu/libGLX_mesa.so.0",
    "7f40-7f50 r-xp 00000000 08:01 5 /usr/lib/x86_64-linux-gnu/libvulkan.so.1.3.204",
    "7f50-7f60 r-xp 00000000 08:01 6 /usr/lib/x86_64-linux-gnu/libc.so.6",
    "7f60-7f70 r-xp 00000000 08:01 7 /opt/libvulkan/libfoo.so",
    "7f70-7f80 rw-p 00000000 00:00 0",
    "7f80-7f90 r-xp 00000000 08:01 8 /usr/lib/x86_64-linux-gnu/libglib-2.0.so.0",
  ].join("\n");
  assertEquals(mappedGpuLibraries(maps), [
    "libEGL_mesa.so.0",
    "libGLX_mesa.so.0",
    "libLLVM-15.so.1",
    "libvulkan.so.1.3.204",
  ]);
  assertEquals(mappedGpuLibraries(""), []);
});

Deno.test("DiscoveryGpuOff: an unset variable does not blame NEAT_AI_DISCOVERY_GPU", () => {
  assert(
    !(gpuUnset.info.reason ?? "").includes(DISCOVERY_GPU_ENV),
    `an unset variable must not appear in the reason: ${gpuUnset.info.reason}`,
  );
});

for (const value of GPU_ON_VALUES) {
  Deno.test(`DiscoveryGpuOn: ${JSON.stringify(value)} is not refused as a GPU-off or invalid configuration`, () => {
    const report = gpuOn.get(value)!;
    if (REQUIRE_LIB) {
      assert(
        report.libraryAvailable,
        `required Discovery library did not load for GPU mode ${value}`,
      );
    }
    // The probe is the real one when the library loads; otherwise it reports
    // the library as missing, which never names the variable.
    assert(
      !(report.info.reason ?? "").includes(DISCOVERY_GPU_ENV),
      `probe reason must not blame ${DISCOVERY_GPU_ENV}: ${report.info.reason}`,
    );
    if (!report.libraryAvailable) {
      assertEquals(report.analysis, null);
      return;
    }
    assert(
      report.analysis !== null,
      "the library is loaded, so a result is expected",
    );
    // The deliberately unreadable dataset makes the call fail, so the failure
    // text must be about that and never about configuration.
    const error = report.analysis.error ?? "";
    if (REQUIRE_LIB) {
      assert(
        !/GPU process unavailable|executable missing|version does not match/i
          .test(report.info.reason ?? ""),
        report.info.reason,
      );
      assert(
        !/GPU process unavailable|executable missing|version does not match/i
          .test(error),
        error,
      );
      assertEquals(
        report.gpuLibs,
        [],
        "GPU-enabled work must not map a driver into the evolution process",
      );
    }
    assert(
      !error.includes(DISCOVERY_GPU_ENV) &&
        !/invalid.{0,20}(gpu|config)|gpu.{0,20}invalid|configuration/i.test(
          error,
        ),
      `analysis must not be refused for configuration: ${error}`,
    );
  });
}
