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
import { findNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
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
      const key of ["PATH", "HOME", "DENO_DIR", "NEAT_AI_LIB_PATH"]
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
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering::SeqCst};
use std::time::{Duration, Instant};

static NEXT: AtomicU64 = AtomicU64::new(1);
static OPEN: AtomicU8 = AtomicU8::new(0);
static CLOSED: AtomicU8 = AtomicU8::new(0);
static DRAINING: AtomicU8 = AtomicU8::new(0);
static RELEASE: AtomicBool = AtomicBool::new(false);
static AVAILABLE: &[u8] = b"{\"success\":true,\"gpuAvailable\":true}\0";
static REFUSED: &[u8] = b"{\"success\":false,\"gpuAvailable\":false,\"errorKind\":\"gpu_lifecycle_closed\"}\0";
static DRAINED: &[u8] = b"{\"success\":true,\"drained\":true}\0";
static PENDING: &[u8] = b"{\"success\":true,\"drained\":false}\0";

fn bit(id: u64) -> u8 {
    if (1..=2).contains(&id) { 1 << (id - 1) } else { 0 }
}

#[no_mangle]
pub extern "C" fn discovery_gpu_child_memory_usage_bytes() -> u64 { 0 }

#[no_mangle]
pub extern "C" fn open_gpu_process_lifecycle(_path: *const c_char) -> u64 {
    let id = NEXT.fetch_add(1, SeqCst);
    if bit(id) == 0 { return 0; }
    OPEN.fetch_or(bit(id), SeqCst);
    id
}

#[no_mangle]
pub extern "C" fn close_gpu_lifecycle(id: u64) -> u8 {
    let mask = bit(id);
    if OPEN.load(SeqCst) & mask == 0 { return 0; }
    CLOSED.fetch_or(mask, SeqCst);
    // Admission is revoked, but the controlled work is still pending.
    2
}

#[no_mangle]
pub extern "C" fn teardown_gpu_lifecycle(id: u64, _timeout_ms: u32) -> *const c_char {
    DRAINING.fetch_or(bit(id), SeqCst);
    // Both leases must reach the rendezvous and the external gate must be
    // released for a successful drain. The watchdog lets the stalled case
    // finish naturally if broken teardown waits for native work indefinitely.
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if RELEASE.load(SeqCst) && DRAINING.load(SeqCst) == 3 {
            return DRAINED.as_ptr().cast();
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    if RELEASE.load(SeqCst) { PENDING.as_ptr().cast() } else { DRAINED.as_ptr().cast() }
}

#[no_mangle]
pub extern "C" fn check_gpu_available_in_lifecycle(id: u64) -> *const c_char {
    let mask = bit(id);
    if OPEN.load(SeqCst) & mask != 0 && CLOSED.load(SeqCst) & mask == 0 {
        AVAILABLE.as_ptr().cast()
    } else {
        REFUSED.as_ptr().cast()
    }
}

#[no_mangle]
pub extern "C" fn free_discovery_result(_result: *const c_char) {}

#[no_mangle]
pub extern "C" fn fixture_release() { RELEASE.store(true, SeqCst); }
`;

Deno.test({
  name:
    "Teardown: lifecycle-backed handlers preserve checkpoints and report native drain outcomes",
  // The required-library Linux lane has rustc. Keep the optional-library
  // coverage shards independent of the native toolchain.
  ignore: Deno.build.os !== "linux" ||
    Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") !== "1",
  async fn() {
    const workDir = await Deno.makeTempDir({ prefix: "teardown-lifecycle-" });
    try {
      const source = `${workDir}/fixture.rs`;
      const library = `${workDir}/libneat_ai.so`;
      await Deno.writeTextFile(source, stalledLifecycleFixture);
      // The controlled FFI fixture does not spawn a real executable.
      await Deno.writeTextFile(`${workDir}/neat_ai`, "");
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
      await Promise.all([false, true].map(async (releaseDuringPersist) => {
        const code = `
const { assert, assertEquals } = await import("@std/assert");
const { WorkerHandler } = await import("@multithreading/workers/WorkerHandler.ts");
const { runBoundedEvolveTeardown } = await import("@creature/BoundedEvolveTeardown.ts");
const inspector = Deno.dlopen(${JSON.stringify(library)}, {
  check_gpu_available_in_lifecycle: { parameters: ["u64"], result: "pointer" },
  free_discovery_result: { parameters: ["pointer"], result: "void" },
  fixture_release: { parameters: [], result: "void" },
});
function probe(id) {
  const ptr = inspector.symbols.check_gpu_available_in_lifecycle(id);
  assert(ptr, "the fixture returned a native probe result");
  try {
    return JSON.parse(new Deno.UnsafePointerView(ptr).getCString());
  } finally {
    inspector.symbols.free_discovery_result(ptr);
  }
}
const workers = [
  new WorkerHandler(${JSON.stringify(workDir)}, "MSE", false),
  new WorkerHandler(${JSON.stringify(workDir)}, "MSE", false),
];
let teardownCompleted = false;
try {
  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  // The controlled library assigns the two handlers IDs 1 and 2. Both
  // must admit a native operation before teardown and refuse it afterwards.
  for (const id of [1n, 2n]) {
    assertEquals(probe(id), { success: true, gpuAvailable: true });
  }
  const releaseDuringPersist = ${JSON.stringify(releaseDuringPersist)};
  const checkpointPath = ${
          JSON.stringify(`${workDir}/checkpoint-${releaseDuringPersist}.json`)
        };
  const checkpoint = { generation: 42, score: 0.75 };
  const report = await runBoundedEvolveTeardown({
    label: "test",
    budgetMS: releaseDuringPersist ? 5000 : 500,
    persist: async () => {
      for (const id of [1n, 2n]) {
        assertEquals(probe(id), {
          success: false, gpuAvailable: false, errorKind: "gpu_lifecycle_closed",
        }, "native GPU work is refused while the checkpoint is being written");
      }
      await Deno.writeTextFile(checkpointPath, JSON.stringify(checkpoint));
      if (releaseDuringPersist) inspector.symbols.fixture_release();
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
  assertEquals(JSON.parse(await Deno.readTextFile(checkpointPath)), checkpoint,
    "checkpoint is durable when bounded teardown returns");
  assertEquals(report.workersTerminated, 2);
  assertEquals(report.workersUnreclaimable, releaseDuringPersist ? 0 : 2,
    "only confirmed drains make both workers reclaimable");
  // The successful case requires both drains to reach the native rendezvous.
  // The stalled case must return without releasing the external gate.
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
          NEAT_AI_LIB_PATH: library,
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
      }));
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
    const library = findNeatAiLibrary();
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
    const samples = Array.from({ length: 20 }, (_, i) => ({
      input: new Float32Array([i / 20]),
      output: new Float32Array([i / 10]),
    }));
    const dataDir = makeDataDir(samples, samples.length);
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
const { callNeatAi, callNeatAiAsync } = await import(${
          JSON.stringify(moduleUrl("utils/NeatAiLibrary.ts"))
        });
const { DEFAULT_MEMORY_CONFIG } = await import(${
          JSON.stringify(moduleUrl("config/MemoryConfig.ts"))
        });
self.onmessage = async ({ data }) => {
  adoptDiscoveryTeardownLatch(data.buffer, data.id);
  const mb = 1024 * 1024;
  const run = crypto.randomUUID();
  const found = await callNeatAiAsync("discovery.discover", {
    run,
    id: "child-memory",
    creature: {
      neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
      synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.4 }],
      input: 1,
      output: 1,
    },
    data: data.dataDir,
    folder: data.folder,
    keepFiles: false,
    reuseRecording: false,
    sampleRate: 1,
    batchSize: 10,
    recordsPerChunk: 100,
    bytesPerChunk: 100_000,
    minimumCoverage: 0,
    recordingTime: 60_000,
    analysisTime: 60_000,
    neurons: 1,
    neuronsAtATime: 1,
    timePerAnalysis: 60_000,
    neuronsFirst: [],
    costOfGrowth: 1e-7,
    costName: "MSE",
    memory: { ...DEFAULT_MEMORY_CONFIG, nativeBudgetBytes: 1000 * mb },
    usage: {
      rss: 400 * mb,
      heapUsed: 10 * mb,
      heapTotal: 100 * mb,
      external: 0,
      heapLimit: 1000 * mb,
      machine: 0,
    },
    gpuLifecycle: data.id,
    verbose: true,
    seed: 1,
  });
  const { lines } = callNeatAi("discovery.look", { run, end: true });
  self.postMessage({ found, lines: lines.map(({ text }) => text) });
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
        found: {
          analysisOutcome: string;
          addHelpfulSynapses?: unknown[];
          addHelpfulNeurons?: unknown[];
        };
        lines: string[];
      }>((resolve, reject) => {
        activeWorker.onmessage = ({ data }) => {
          if (data?.ready === true) {
            activeWorker.postMessage({
              buffer: latch.buffer,
              id: Number(id),
              dataDir,
              folder: `${workDir}/runs`,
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
      const log = result.lines.join("\n");
      assertStringIncludes(
        log,
        "cancelled in-flight discovery analysis",
        "combined RSS must cancel the live pass",
      );
      assertStringIncludes(log, "analysis cancelled by memory pressure");
      assertEquals(result.found.analysisOutcome, "native-analysis-unavailable");
      assertEquals(result.found.addHelpfulSynapses, undefined);
      assertEquals(result.found.addHelpfulNeurons, undefined);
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
        await Deno.remove(dataDir, { recursive: true });
      }
    }
  },
});
