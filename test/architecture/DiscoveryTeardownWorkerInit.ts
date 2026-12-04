/**
 * The teardown latch reaches a real worker through the production init path
 * (Issue #4200, the GRQ #4126 / #4489 path).
 *
 * `test/architecture/DiscoveryTeardownLatch.ts` drives a hand-written worker
 * that adopts the latch itself. This file drives the real one instead: a
 * non-direct `WorkerHandler` spawns the production worker, whose init request
 * carries the parent's latch and whose `WorkerProcessor` adopts it. Once the
 * parent calls `beginTeardown()`, a discovery request sent to that worker must
 * be refused for teardown — the worker may not even load the Discovery library
 * — and the worker must say so.
 *
 * A worker's console is not the parent's, so each case runs in a child process
 * and the parent reads the child's combined output. The child script is an
 * inline string, as in `test/architecture/DiscoveryGpuOffProcess.ts`.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";

const CONFIG_PATH = fromFileUrl(new URL("../../deno.json", import.meta.url));

/** Prefix of the child's final report line. */
const REPORT_MARK = "DISCOVERY_TEARDOWN_REPORT ";

/** What the child reports about its discovery request. */
interface ChildReport {
  /** Whether the discover request resolved (rather than rejected). */
  resolved: boolean;
  /** Whether the response carried no structural proposals. */
  noProposals: boolean;
  /** The rejection message when the request rejected. */
  error?: string;
}

/** The child's report and everything it, and its worker, wrote. */
interface ChildRun {
  report: ChildReport;
  output: string;
}

/**
 * Runs one discovery request through a real (non-direct) `WorkerHandler` in a
 * child process, after `beginTeardown()` when `teardown` is true.
 */
async function runDiscoverThroughRealWorker(
  teardown: boolean,
): Promise<ChildRun> {
  const workDir = await Deno.makeTempDir({ prefix: "teardown-worker-init-" });
  try {
    const code = `
const { WorkerHandler } = await import("@multithreading/workers/WorkerHandler.ts");
const { createNeatConfig } = await import("@config/NeatConfig.ts");
const { Creature } = await import("@creature");
const dataDir = await Deno.makeTempDir({ dir: ${JSON.stringify(workDir)} });
const handler = new WorkerHandler(dataDir, "MSE", false);
let report;
try {
  await handler.waitUntilReady();
  if (${JSON.stringify(teardown)}) handler.beginTeardown();
  const config = createNeatConfig({
    log: 1,
    discoveryBaseDirectory: ${JSON.stringify(`${workDir}/.discovery`)},
  });
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  try {
    const response = await handler.discover(creature, config);
    const d = response.discover ?? {};
    report = {
      resolved: true,
      noProposals: d.addHelpfulSynapses === undefined &&
        d.addHelpfulNeurons === undefined &&
        d.coordinatedStructuralCandidates === undefined &&
        d.removeHarmfulNeurons === undefined &&
        d.removalCandidates === undefined &&
        d.candidateSquashes === undefined,
    };
  } catch (error) {
    report = { resolved: false, noProposals: true, error: String(error) };
  }
} finally {
  handler.terminate();
}
console.log(${JSON.stringify(REPORT_MARK)} + JSON.stringify(report));
Deno.exit(0);
`;
    const env: Record<string, string> = {
      // Keep the control case off the GPU too: neither case may probe a driver.
      NEAT_AI_DISCOVERY_GPU: "off",
      NEAT_SCORER_GPU: "off",
    };
    for (
      const key of ["PATH", "HOME", "DENO_DIR", "NEAT_AI_DISCOVERY_LIB_PATH"]
    ) {
      const value = Deno.env.get(key);
      if (value !== undefined) env[key] = value;
    }
    const { code: status, stdout, stderr } = await new Deno.Command(
      Deno.execPath(),
      {
        args: ["eval", "--config", CONFIG_PATH, "-A", code],
        cwd: workDir,
        env,
        clearEnv: true,
        stdout: "piped",
        stderr: "piped",
      },
    ).output();
    const decoder = new TextDecoder();
    const output = decoder.decode(stdout) + decoder.decode(stderr);
    assertEquals(status, 0, `child failed (status ${status}): ${output}`);
    const line = output.split("\n").find((l) => l.startsWith(REPORT_MARK));
    assert(line !== undefined, `the child reported back: ${output}`);
    return {
      report: JSON.parse(line.slice(REPORT_MARK.length)) as ChildReport,
      output,
    };
  } finally {
    await Deno.remove(workDir, { recursive: true });
  }
}

const afterTeardown = await runDiscoverThroughRealWorker(true);
const beforeTeardown = await runDiscoverThroughRealWorker(false);

Deno.test("Teardown: a real worker refuses discovery naming teardown once its handler begins teardown", () => {
  const { report, output } = afterTeardown;
  assert(report.resolved, `the request still resolves: ${report.error}`);
  assert(report.noProposals, "a refused discovery proposes nothing");
  assertStringIncludes(
    output,
    "Discovery skipped: worker teardown has begun",
    "the worker adopted the latch its handler sent at init",
  );
});

Deno.test("Teardown: a real worker whose handler has not begun teardown is not refused for teardown", () => {
  const { report, output } = beforeTeardown;
  // The worker reached discovery: with no library it skips naming the missing
  // library; with one it runs and rejects the empty dataset.
  assert(
    output.includes(
      "Discovery skipped: Rust discovery library not available",
    ) ||
      output.includes("No binary files found"),
    `the worker reached discovery: ${JSON.stringify(report)} ${output}`,
  );
  assert(
    !output.includes("teardown has begun"),
    `no teardown refusal before teardown: ${output}`,
  );
});

// Use the production lifecycle loader and WorkerHandler with a controlled
// external FFI boundary. A stalled native drain must not delay persistence,
// even when two workers tear down at once (Issue #4200). The upstream
// lifecycle tests independently exercise the real Discovery admission gate.
const stalledLifecycleFixture = String.raw`
use std::ffi::c_char;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::SeqCst};
use std::time::{Duration, Instant};

static NEXT: AtomicU64 = AtomicU64::new(1);
static CLOSED: AtomicU32 = AtomicU32::new(0);
static ACTIVE: AtomicU32 = AtomicU32::new(0);
static PEAK: AtomicU32 = AtomicU32::new(0);
static FINISHED: AtomicU32 = AtomicU32::new(0);
static RELEASE: AtomicBool = AtomicBool::new(false);
static REPORT: &[u8] = b"{\"success\":true,\"drained\":false}\0";

#[no_mangle]
pub extern "C" fn discovery_gpu_child_memory_usage_bytes() -> u64 { 0 }

#[no_mangle]
pub extern "C" fn open_gpu_process_lifecycle(_path: *const c_char) -> u64 {
    NEXT.fetch_add(1, SeqCst)
}

#[no_mangle]
pub extern "C" fn close_gpu_lifecycle(_id: u64) -> u8 {
    CLOSED.fetch_add(1, SeqCst);
    // Closure requested, but a driver stage remains outstanding.
    2
}

#[no_mangle]
pub extern "C" fn fixture_closed() -> u32 { CLOSED.load(SeqCst) }

#[no_mangle]
pub extern "C" fn teardown_gpu_lifecycle(_id: u64, _timeout_ms: u32) -> *const c_char {
    let active = ACTIVE.fetch_add(1, SeqCst) + 1;
    PEAK.fetch_max(active, SeqCst);
    // Park until released, with a watchdog so a synchronous regression
    // cannot hang the test forever.
    let deadline = Instant::now() + Duration::from_secs(10);
    while !RELEASE.load(SeqCst) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    ACTIVE.fetch_sub(1, SeqCst);
    FINISHED.fetch_add(1, SeqCst);
    REPORT.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn check_gpu_available_in_lifecycle(_id: u64) -> *const c_char {
    REPORT.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn free_discovery_result(_result: *const c_char) {}

#[no_mangle]
pub extern "C" fn fixture_opened() -> u64 { NEXT.load(SeqCst) - 1 }

#[no_mangle]
pub extern "C" fn fixture_peak() -> u32 { PEAK.load(SeqCst) }

#[no_mangle]
pub extern "C" fn fixture_finished() -> u32 { FINISHED.load(SeqCst) }

#[no_mangle]
pub extern "C" fn fixture_release() { RELEASE.store(true, SeqCst); }
`;

Deno.test({
  name:
    "Teardown: lifecycle-backed handlers persist before stalled native drains and share one budget",
  // The required-library Linux lane has rustc. Keep the optional-library
  // coverage shards independent of the native toolchain.
  ignore: Deno.build.os !== "linux" ||
    Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") !== "1",
  async fn() {
    const workDir = await Deno.makeTempDir({ prefix: "teardown-lifecycle-" });
    try {
      const source = `${workDir}/fixture.rs`;
      const library = `${workDir}/libneat_ai_discovery.so`;
      await Deno.writeTextFile(source, stalledLifecycleFixture);
      // The controlled FFI fixture does not spawn a real executable.
      await Deno.writeTextFile(`${workDir}/neat_ai_discovery`, "");
      const compile = await new Deno.Command("rustc", {
        args: [
          "--crate-type",
          "cdylib",
          "--edition",
          "2021",
          source,
          "-o",
          library,
        ],
        stdout: "piped",
        stderr: "piped",
      }).output();
      assertEquals(compile.code, 0, new TextDecoder().decode(compile.stderr));
      const code = `
const { assertEquals } = await import("@std/assert");
const { WorkerHandler } = await import("@multithreading/workers/WorkerHandler.ts");
const { runBoundedEvolveTeardown } = await import("@creature/BoundedEvolveTeardown.ts");
const inspector = Deno.dlopen(${JSON.stringify(library)}, {
  fixture_opened: { parameters: [], result: "u64" },
  fixture_closed: { parameters: [], result: "u32" },
  fixture_peak: { parameters: [], result: "u32" },
  fixture_finished: { parameters: [], result: "u32" },
  fixture_release: { parameters: [], result: "void" },
});
const workers = [
  new WorkerHandler(${JSON.stringify(workDir)}, "MSE", false),
  new WorkerHandler(${JSON.stringify(workDir)}, "MSE", false),
];
let teardownCompleted = false;
try {
  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  assertEquals(inspector.symbols.fixture_opened(), 2n, "both production handlers opened native lifecycles");
  let finishedAtPersist = -1;
  const checkpointPath = ${JSON.stringify(`${workDir}/checkpoint.json`)};
  const checkpoint = { generation: 42, score: 0.75 };
  const report = await runBoundedEvolveTeardown({
    label: "test",
    budgetMS: 500,
    persist: () => {
      assertEquals(inspector.symbols.fixture_closed(), 2, "both native lifecycles closed synchronously before persist");
      finishedAtPersist = inspector.symbols.fixture_finished();
      return Deno.writeTextFile(checkpointPath, JSON.stringify(checkpoint));
    },
    neat: {
      abandonInFlightAtTeardown: () => 0,
      discardUnprocessedResults: () => 0,
    },
    workers,
    replayQueue: {
      waitForCompletion: () => Promise.resolve(),
      isReplayInProgress: () => false,
    },
    hardDeadlineMS: 0,
  });
  teardownCompleted = true;
  const finishedAtReturn = inspector.symbols.fixture_finished();
  assertEquals(JSON.parse(await Deno.readTextFile(checkpointPath)), checkpoint,
    "checkpoint is durable when bounded teardown returns");
  // Collect the deliberately outstanding FFI calls before leaving the child.
  const deadline = performance.now() + 5000;
  while (inspector.symbols.fixture_peak() < 2 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  inspector.symbols.fixture_release();
  const finishDeadline = performance.now() + 5000;
  while (inspector.symbols.fixture_finished() < 2 && performance.now() < finishDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assertEquals(inspector.symbols.fixture_finished(), 2, "both native drains returned");
  assertEquals(finishedAtPersist, 0, "persist did not wait for native drains");
  assertEquals(finishedAtReturn, 0, "bounded teardown returned while drains were stalled");
  assertEquals(inspector.symbols.fixture_peak(), 2, "native drains overlapped");
  assertEquals(report.workersTerminated, 2);
  assertEquals(report.workersUnreclaimable, 2, "undrained native stages must not be reported reclaimable even without unanswered JS tasks");
} finally {
  inspector.symbols.fixture_release();
  if (!teardownCompleted) {
    for (const worker of workers) worker.terminate();
  }
  inspector.close();
}
`;
      const env: Record<string, string> = {
        NEAT_AI_DISCOVERY_GPU: "on",
        NEAT_SCORER_GPU: "off",
        NEAT_AI_DISCOVERY_LIB_PATH: library,
      };
      for (const key of ["PATH", "HOME", "DENO_DIR"]) {
        const value = Deno.env.get(key);
        if (value !== undefined) env[key] = value;
      }
      const child = await new Deno.Command(Deno.execPath(), {
        args: ["eval", "--config", CONFIG_PATH, "-A", code],
        cwd: workDir,
        env,
        clearEnv: true,
        stdout: "piped",
        stderr: "piped",
      }).output();
      const decoder = new TextDecoder();
      assertEquals(
        child.code,
        0,
        decoder.decode(child.stdout) + decoder.decode(child.stderr),
      );
    } finally {
      await Deno.remove(workDir, { recursive: true });
    }
  },
});

// Real native registry, but a controlled external GPU helper: no actual GPU
// is needed to reproduce the worker-isolate telemetry gap. Use the same
// in-process FFI/worker boundary as DiscoveryTeardownLatch.ts rather than
// nesting a Deno worker inside a second Deno process.
Deno.test({
  name:
    "Discovery memory guard cancels an isolated native analysis in an adopted worker lifecycle",
  ignore: Deno.build.os !== "linux" ||
    Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") !== "1",
  async fn() {
    const library = Deno.env.get("NEAT_AI_DISCOVERY_LIB_PATH");
    assert(library, "the required-library lane supplies the real cdylib");
    const workDir = await Deno.makeTempDir({ prefix: "discovery-child-rss-" });
    const executable = `${workDir}/worker`;
    const handle = Deno.dlopen(
      library,
      {
        open_gpu_process_lifecycle: { parameters: ["pointer"], result: "u64" },
        close_gpu_lifecycle: { parameters: ["u64"], result: "u8" },
        teardown_gpu_lifecycle: {
          parameters: ["u64", "u32"],
          result: "pointer",
          nonblocking: true,
        },
        free_discovery_result: { parameters: ["pointer"], result: "void" },
      } as const,
    );
    let id = 0n;
    let worker: Worker | undefined;
    let drained = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      // Consume the frame header before reporting RSS, then park on the
      // control pipe. No descendant process can keep the pipes open.
      await Deno.writeTextFile(
        executable,
        "#!/bin/sh\ndd bs=8 count=1 of=/dev/null 2>/dev/null || exit 1\nprintf 'DISCOVERY_GPU_MEMORY 0 734003200\\n' >&2\nIFS= read -r unused\n",
        { mode: 0o700 },
      );
      const bytes = new TextEncoder().encode(executable + "\0");
      id = handle.symbols.open_gpu_process_lifecycle(
        Deno.UnsafePointer.of(bytes),
      );
      assert(id > 0n, "the actual library must open a process lifecycle");
      const moduleUrl = (path: string) =>
        new URL("../../src/" + path, import.meta.url).href;
      const { DiscoveryTeardownLatch } = await import(
        "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts"
      );
      const latch = new DiscoveryTeardownLatch();
      const workerPath = `${workDir}/worker.js`;
      await Deno.writeTextFile(
        workerPath,
        `
const { adoptDiscoveryTeardownLatch } = await import(${
          JSON.stringify(moduleUrl(
            "architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts",
          ))
        });
const { runAnalysisUnderMemoryGuard } = await import(${
          JSON.stringify(moduleUrl(
            "architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts",
          ))
        });
const { analyzeParallel } = await import(${
          JSON.stringify(moduleUrl(
            "architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts",
          ))
        });
const { DEFAULT_MEMORY_CONFIG } = await import(${
          JSON.stringify(moduleUrl("config/MemoryConfig.ts"))
        });
self.onmessage = async ({ data }) => {
  adoptDiscoveryTeardownLatch(data.buffer, data.id);
  const mb = 1024 * 1024;
  const result = await runAnalysisUnderMemoryGuard(
    { ...DEFAULT_MEMORY_CONFIG, nativeBudgetBytes: 1000 * mb },
    () => analyzeParallel({
      requireGpu: false,
      parquetFile: "/nonexistent/child-memory.parquet",
      creature: {
        neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
        synapses: [{ from_uuid: "input-0", to_uuid: "output-0", weight: 0.4 }],
        input: 1,
        output: 1,
      },
      focusNeurons: ["output-0"],
    }),
    {
      intervalMs: 20,
      provider: () => ({
        rss: 400 * mb,
        heapUsed: 10 * mb,
        heapTotal: 100 * mb,
        external: 0,
        heapLimit: 1000 * mb,
      }),
    },
  );
  self.postMessage(result);
};
// A module worker with top-level await may not see a message posted before
// its imports settle, so announce readiness and let the parent reply.
self.postMessage({ ready: true });
`,
      );
      worker = new Worker(new URL(`file://${workerPath}`).href, {
        type: "module",
      });
      const activeWorker = worker;
      const result = await new Promise<{
        cancelled: boolean;
        value: {
          memoryPressureCancelled?: boolean;
          cancelled?: boolean;
          helpfulSynapses?: unknown[];
          helpfulNeurons?: unknown[];
        } | null;
      }>((resolve, reject) => {
        activeWorker.onmessage = ({ data }) => {
          if (data?.ready === true) {
            activeWorker.postMessage({
              buffer: latch.buffer,
              id: Number(id),
            });
          } else {
            resolve(data);
          }
        };
        activeWorker.onerror = (event) => {
          event.preventDefault();
          reject(new Error(event.message));
        };
        // A broken cancellation must fail this regression, not hang the lane.
        watchdog = setTimeout(
          () =>
            reject(
              new Error("Native memory-pressure cancellation did not return"),
            ),
          15_000,
        );
      });
      assertEquals(
        result.cancelled,
        true,
        "combined RSS must cancel the live pass",
      );
      assertEquals(result.value?.memoryPressureCancelled, true);
      assertEquals(result.value?.cancelled, true);
      assertEquals(result.value?.helpfulSynapses?.length ?? 0, 0);
      assertEquals(result.value?.helpfulNeurons?.length ?? 0, 0);
    } finally {
      clearTimeout(watchdog);
      try {
        if (id !== 0n) {
          handle.symbols.close_gpu_lifecycle(id);
          const ptr = await handle.symbols.teardown_gpu_lifecycle(id, 5000);
          assert(ptr, "native drain returns a report");
          try {
            const report = JSON.parse(
              new Deno.UnsafePointerView(ptr).getCString(),
            );
            drained = report.success === true && report.drained === true;
          } finally {
            handle.symbols.free_discovery_result(ptr);
          }
          assert(drained, "the cancelled child must be reaped");
        }
      } finally {
        worker?.terminate();
        if (id === 0n || drained) handle.close();
        await Deno.remove(workDir, { recursive: true });
      }
    }
  },
});
