/**
 * No GPU/driver initialisation may start on a worker thread once teardown has
 * begun (Issue #4200, the GRQ #4126 / #4489 path).
 *
 * On GRQ-7 a worker still busy at teardown loaded Mesa and libLLVM in the
 * grace period and the process aborted. The end-to-end case runs a real
 * worker thread that is blocked (as if in native code) when the bounded
 * teardown starts, releases it while the checkpoint is being persisted —
 * after teardown has begun, before `terminate()` — and checks what it gets back
 * from every GPU-reaching entry point and which GPU driver libraries the
 * process has mapped before and after.
 *
 * The worker module is written to a temporary file outside `test/`, so
 * `deno test` never collects it.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  DiscoveryTeardownLatch,
  discoveryTeardownReason,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { runBoundedEvolveTeardown } from "@creature/BoundedEvolveTeardown.ts";
import { openWorkerDiscoveryGpuLifecycle } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  BaseRequestData,
  BaseResponseData,
  WorkerInterface,
} from "@workers/WorkerInterface.ts";

Deno.test("DiscoveryTeardownLatch: begin is seen through every view of the buffer", () => {
  const parent = new DiscoveryTeardownLatch();
  const child = new DiscoveryTeardownLatch(parent.buffer);
  assertEquals(child.hasBegun(), false);
  parent.begin();
  assertEquals(child.hasBegun(), true);
  parent.begin();
  assertEquals(child.hasBegun(), true, "begin is idempotent and never resets");
});

Deno.test("DiscoveryTeardownLatch: an isolate that adopted no latch is never refused", () => {
  // The test isolate never adopts a latch, as the main thread does not.
  assertEquals(discoveryTeardownReason(), undefined);
});

/** Whether this run must exercise a real Discovery library (the CI lane). */
const REQUIRE_LIB = Deno.env.get("NEAT_AI_DISCOVERY_REQUIRE_LIB") === "1";

/** A worker handler around an inert worker, to reach the base class. */
class LatchHandler
  extends WorkerHandlerBase<BaseRequestData, BaseResponseData> {
  constructor() {
    const inert: WorkerInterface<BaseRequestData> = {
      addEventListener: () => {},
      postMessage: () => {},
      terminate: () => {},
    };
    super(inert, Promise.resolve({ taskID: 0, duration: 0 }));
  }

  /** The buffer the handler would post to a real worker at init. */
  latchBuffer(): SharedArrayBuffer {
    return this.discoveryTeardownLatch.buffer;
  }
}

Deno.test("WorkerHandlerBase: terminate() flips the latch its worker obeys", () => {
  const handler = new LatchHandler();
  const workerView = new DiscoveryTeardownLatch(handler.latchBuffer());
  assertEquals(workerView.hasBegun(), false);
  handler.terminate();
  assertEquals(workerView.hasBegun(), true);
});

Deno.test("WorkerHandlerBase: beginTeardown() flips the latch before terminate()", () => {
  const handler = new LatchHandler();
  const workerView = new DiscoveryTeardownLatch(handler.latchBuffer());
  handler.beginTeardown();
  assertEquals(workerView.hasBegun(), true);
  handler.terminate();
});

Deno.test("adoptDiscoveryTeardownLatch: the reason names teardown once the parent begins it", async () => {
  // Run in a worker so adopting a latch never binds this test isolate.
  const latch = new DiscoveryTeardownLatch();
  const { reasons } = await runLatchWorker(
    `
    const before = latchMod.discoveryTeardownReason() ?? null;
    self.postMessage({ phase: "running" });
    Atomics.wait(gate, 0, 0);
    self.postMessage({
      phase: "done",
      reasons: [before, latchMod.discoveryTeardownReason() ?? null],
    });
    `,
    latch,
    (release) => {
      latch.begin();
      release();
    },
  );
  assertEquals(reasons[0], null);
  assertStringIncludes(reasons[1] ?? "", "teardown has begun");
});

/**
 * Starts `body` in a latch worker, runs the bounded teardown, and releases the
 * worker while the checkpoint persists: after teardown has begun, before
 * `terminate()`. Returns what the worker reported.
 */
async function reportAfterTeardownBegan(body: string): Promise<WorkerReport> {
  const latch = new DiscoveryTeardownLatch();
  let persistedAfterTeardownBegan = false;
  let terminated = false;
  let report: WorkerReport | undefined;

  const worker = await startLatchWorker(body, latch);
  try {
    const running = await worker.next();
    assertEquals(running.teardownReason, null, "teardown has not begun yet");

    await runBoundedEvolveTeardown({
      label: "test",
      persist: async () => {
        persistedAfterTeardownBegan = latch.hasBegun();
        // The worker wakes after teardown began, before terminate().
        worker.release();
        report = await worker.next();
      },
      neat: {
        abandonInFlightAtTeardown: () => 0,
        discardUnprocessedResults: () => 0,
      },
      workers: [{
        beginTeardown: () => latch.begin(),
        terminate: () => {
          terminated = true;
          worker.terminate();
        },
      }],
      replayQueue: {
        waitForCompletion: () => Promise.resolve(),
        isReplayInProgress: () => false,
      },
      hardDeadlineMS: 0,
    });
  } finally {
    // Idempotent: also stops the worker when an assertion fails first.
    worker.terminate();
  }

  assert(persistedAfterTeardownBegan, "teardown begins before the persist");
  assert(terminated, "the worker is still terminated");
  assert(report !== undefined, "the worker reported back");
  assertStringIncludes(report.teardownReason ?? "", "teardown has begun");
  assertEquals(
    report.gpuLibsAfter,
    report.gpuLibsBefore,
    "no GPU driver library is mapped once teardown has begun",
  );
  return report;
}

/**
 * With a Discovery library loaded before teardown, the analysis pass must be
 * refused naming teardown. The lane that builds the library requires it to have
 * loaded, so this cannot pass against no library at all; elsewhere
 * `analyzeParallel` returns null without one and nothing is checked.
 */
function assertAnalysisRefusedForTeardown(report: WorkerReport): void {
  if (REQUIRE_LIB) {
    assert(
      report.libraryLoaded,
      "NEAT_AI_DISCOVERY_REQUIRE_LIB=1 but the worker could not load the Discovery library",
    );
  }
  if (!report.libraryLoaded) {
    assertEquals(report.analysis, null, "no library, so no analysis");
    return;
  }
  assert(report.analysis !== null, "a loaded library answers the pass");
  assertEquals(report.analysis.success, false);
  assertStringIncludes(report.analysis.error ?? "", "teardown has begun");
}

Deno.test("Teardown: a worker with the library loaded starts no GPU probe or analysis once teardown has begun", async () => {
  const report = await reportAfterTeardownBegan(WORKER_BODY(LOAD_ONLY));
  assertEquals(report.gpuAvailable, false);
  assertStringIncludes(report.info?.reason ?? "", "teardown has begun");
  assertAnalysisRefusedForTeardown(report);
});

Deno.test("Teardown: a probe cached before teardown does not let the worker probe or analyse again", async () => {
  const report = await reportAfterTeardownBegan(WORKER_BODY(PROBE_FIRST));
  assertEquals(report.gpuAvailable, false);
  assertAnalysisRefusedForTeardown(report);
});

Deno.test("Teardown: a pass that was already past its first check is refused when teardown begins while its input is serialised", async () => {
  const report = await reportAfterTeardownBegan(WORKER_BODY(PARK_IN_INPUT));
  assertAnalysisRefusedForTeardown(report);
});

/** What the end-to-end worker reports. */
interface WorkerReport {
  phase: string;
  teardownReason: string | null;
  libraryLoaded: boolean;
  gpuAvailable?: boolean;
  info?: { available: boolean; reason?: string };
  analysis: { success: boolean; error?: string; errorKind?: string } | null;
  gpuLibsBefore: string[];
  gpuLibsAfter: string[];
  reasons: (string | null)[];
}

/** What a worker does before it parks: load the Discovery library only. */
const LOAD_ONLY = "load";
/** Load the library and run the GPU probe, so its result is cached. */
const PROBE_FIRST = "probe";
/** Load the library, then park while `analyzeParallel` serialises its input. */
const PARK_IN_INPUT = "park-in-input";

/**
 * Worker body: block (as a thread inside native code would) until released,
 * then try every GPU-reaching entry point and report what each returned and
 * which GPU driver libraries the process had mapped before and after. The
 * worker loads the Discovery library before it parks, when one is installed, so
 * the refusals under test are the ones a loaded library meets after teardown.
 * `PARK_IN_INPUT` parks inside `JSON.stringify` of the analysis input, which is
 * after `analyzeParallel`'s first check and before its native call.
 */
const WORKER_BODY = (mode: string) => `
const gpu = await import(${
  JSON.stringify(
    new URL("./_discoveryGpuLibs.ts", import.meta.url).href,
  )
});
const mode = ${JSON.stringify(mode)};
const libraryLoaded = lib.isRustLibraryAvailable();
if (mode === ${JSON.stringify(PROBE_FIRST)}) lib.isRustGpuAvailable();
const gpuLibsBefore = gpu.currentGpuLibraries();
const park = () => {
  self.postMessage({
    phase: "running",
    teardownReason: latchMod.discoveryTeardownReason() ?? null,
  });
  Atomics.wait(gate, 0, 0);
};

let input = { requireGpu: false };
const parkInInput = mode === ${JSON.stringify(PARK_IN_INPUT)};
if (parkInInput && libraryLoaded) {
  input = { requireGpu: false, parked: { toJSON: () => (park(), null) } };
} else {
  park();
}

let gpuAvailable;
let info;
if (!parkInInput) {
  gpuAvailable = lib.isRustGpuAvailable();
  info = lib.getGpuBackendInfo();
}
const analysis = await ops.analyzeParallel(input);
const teardownReason = latchMod.discoveryTeardownReason() ?? null;
self.postMessage({
  phase: "done",
  teardownReason,
  libraryLoaded,
  gpuAvailable,
  info,
  analysis,
  gpuLibsBefore,
  gpuLibsAfter: gpu.currentGpuLibraries(),
});
`;

const moduleUrl = (path: string) =>
  new URL(
    `../../src/architecture/ErrorGuidedStructuralEvolution/${path}`,
    import.meta.url,
  ).href;

/** A started worker with a message queue and a release gate. */
interface LatchWorker {
  next(): Promise<WorkerReport>;
  release(): void;
  terminate(): void;
}

/**
 * Starts a worker that adopts `latch`, then runs `body` with `lib`, `ops`,
 * `latchMod` and the `gate` cells in scope.
 */
async function startLatchWorker(
  body: string,
  latch: DiscoveryTeardownLatch,
  gpuLifecycleId?: number,
): Promise<LatchWorker> {
  const dir = await Deno.makeTempDir({ prefix: "teardown-latch-" });
  const file = `${dir}/worker.js`;
  await Deno.writeTextFile(
    file,
    `
const latchMod = await import(${
      JSON.stringify(moduleUrl("DiscoveryTeardownLatch.ts"))
    });
const lib = await import(${
      JSON.stringify(moduleUrl("RustDiscoveryLibrary.ts"))
    });
const ops = await import(${
      JSON.stringify(moduleUrl("RustDiscoveryOperations.ts"))
    });
self.onmessage = async (event) => {
  latchMod.adoptDiscoveryTeardownLatch(event.data.latch, event.data.gpuLifecycleId);
  const gate = new Int32Array(event.data.gate);
  ${body}
};
`,
  );
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL(`file://${file}`).href, {
    type: "module",
  });
  const queue: WorkerReport[] = [];
  const waiters: ((report: WorkerReport) => void)[] = [];
  worker.onmessage = (event: MessageEvent<WorkerReport>) => {
    const waiter = waiters.shift();
    if (waiter) waiter(event.data);
    else queue.push(event.data);
  };
  worker.postMessage({
    latch: latch.buffer,
    gate: gate.buffer,
    gpuLifecycleId,
  });
  let stopped = false;
  return {
    next: () => {
      const queued = queue.shift();
      return queued !== undefined
        ? Promise.resolve(queued)
        : new Promise((resolve) => waiters.push(resolve));
    },
    release: () => {
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
    },
    terminate: () => {
      if (stopped) return;
      stopped = true;
      worker.terminate();
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

/** Runs `body` in a latch worker to its "done" message, then terminates it. */
async function runLatchWorker(
  body: string,
  latch: DiscoveryTeardownLatch,
  act: (release: () => void) => void,
): Promise<WorkerReport> {
  const worker = await startLatchWorker(body, latch);
  try {
    await worker.next();
    act(worker.release);
    return await worker.next();
  } finally {
    worker.terminate();
  }
}

// The upstream Rust regression parks inside analyze_parallel before admission.
// Here the parent closes the actual native lease without flipping the JS latch,
// so this real Deno FFI call cannot pass by exercising the JS refusal instead.
Deno.test({
  name: "Discovery native lifecycle: parent closure reaches worker analysis",
  ignore: !REQUIRE_LIB,
  fn: async () => {
    const lease = openWorkerDiscoveryGpuLifecycle();
    assert(lease, "real Discovery must provide the lifecycle ABI");
    const latch = new DiscoveryTeardownLatch();
    const worker = await startLatchWorker(
      `
self.postMessage({ phase: "running" });
Atomics.wait(gate, 0, 0);
const analysis = await ops.analyzeParallel({
  requireGpu: false,
  parquetFile: "/nonexistent/issue_2588.parquet",
  creature: {
    neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
    synapses: [{ from_uuid: "input-0", to_uuid: "output-0", weight: 0.4 }],
    input: 1,
    output: 1,
  },
  focusNeurons: ["output-0"],
});
self.postMessage({
  phase: "done",
  teardownReason: latchMod.discoveryTeardownReason() ?? null,
  analysis,
});
`,
      latch,
      lease.id,
    );
    let safeToUnload = false;
    try {
      assertEquals((await worker.next()).phase, "running");
      assertEquals(await lease.closeAdmission(), true);
      worker.release();
      const report = await worker.next();
      assertEquals(report.teardownReason, null);
      assertEquals(report.analysis?.success, false);
      assertEquals(report.analysis?.errorKind, "gpu_lifecycle_closed");
      safeToUnload = true;
    } finally {
      await lease.closeAdmission();
      worker.terminate();
      lease.release(safeToUnload);
    }
  },
});

// The real native supervisor receives an analysis from the Deno worker and
// authorises a child. The child parks before its simulated driver boundary.
// Close only the native lifecycle: the JavaScript latch remains open.
Deno.test({
  name:
    "Discovery native lifecycle: closure kills an already dispatched GPU child",
  ignore: !REQUIRE_LIB || Deno.build.os !== "linux",
  fn: async () => {
    const library = Deno.env.get("NEAT_AI_DISCOVERY_LIB_PATH");
    assert(library, "the required-library lane supplies the real cdylib");
    const dir = await Deno.makeTempDir({ prefix: "discovery-owned-child-" });
    const executable = `${dir}/worker`;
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
    let worker: LatchWorker | undefined;
    let drained = false;
    let drainDispatched = false;
    async function drain(): Promise<boolean> {
      drainDispatched = true;
      const ptr = await handle.symbols.teardown_gpu_lifecycle(id, 5000);
      assert(ptr, "native drain returns a report");
      try {
        const report = JSON.parse(new Deno.UnsafePointerView(ptr).getCString());
        return report.success === true && report.drained === true;
      } finally {
        handle.symbols.free_discovery_result(ptr);
      }
    }
    try {
      // The shell consumes the request header then parks on the control pipe.
      // If the supervisor merely drops the pipe rather than killing the child,
      // EOF lets the simulated driver boundary write its marker.
      await Deno.writeTextFile(
        executable,
        '#!/bin/sh\ndd bs=8 count=1 of=/dev/null 2>/dev/null || exit 1\nprintf parked > "$0.parked"\nIFS= read -r unused\nprintf late > "$0.late"\n',
        { mode: 0o700 },
      );
      const bytes = new TextEncoder().encode(executable + "\0");
      id = handle.symbols.open_gpu_process_lifecycle(
        Deno.UnsafePointer.of(bytes),
      );
      assert(id > 0n);
      worker = await startLatchWorker(
        `
const analysis = await ops.analyzeParallel({
  requireGpu: false,
  parquetFile: "/nonexistent/issue_2588.parquet",
  creature: {
    neurons: [{ uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 }],
    synapses: [{ from_uuid: "input-0", to_uuid: "output-0", weight: 0.4 }],
    input: 1,
    output: 1,
  },
  focusNeurons: ["output-0"],
});
self.postMessage({
  phase: "done",
  teardownReason: latchMod.discoveryTeardownReason() ?? null,
  analysis,
});
`,
        new DiscoveryTeardownLatch(),
        Number(id),
      );
      const deadline = performance.now() + 10_000;
      let parked = false;
      while (performance.now() < deadline) {
        try {
          // deno-lint-ignore no-await-in-loop -- poll: each check depends on the last
          parked = await Deno.readTextFile(executable + ".parked") === "parked";
        } catch (error) {
          if (!(error instanceof Deno.errors.NotFound)) throw error;
        }
        if (parked) break;
        // deno-lint-ignore no-await-in-loop -- poll interval between checks
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert(parked, "already dispatched native child reached the park");
      assertEquals(handle.symbols.close_gpu_lifecycle(id), 2);
      drained = await drain();
      assert(drained, "the killed child is reaped");
      const report = await worker.next();
      assertEquals(report.teardownReason, null);
      assertEquals(report.analysis?.success, false);
      assertEquals(report.analysis?.errorKind, "gpu_lifecycle_closed");
      let late = false;
      try {
        await Deno.stat(executable + ".late");
        late = true;
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      }
      assertEquals(late, false, "the parked child never reached the driver");
    } finally {
      if (id !== 0n && !drainDispatched) {
        handle.symbols.close_gpu_lifecycle(id);
        drained = await drain();
      }
      worker?.terminate();
      if (id === 0n || drained) handle.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
