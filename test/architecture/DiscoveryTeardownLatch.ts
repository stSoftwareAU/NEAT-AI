/**
 * No GPU/driver initialisation may start on a worker thread once teardown has
 * begun (Issue #4200, the GRQ #4126 / #4489 path).
 *
 * On GRQ-7 a worker still busy at teardown loaded Mesa and libLLVM in the
 * grace period and the process aborted. The end-to-end case runs a real
 * worker thread that is blocked (as if in native code) when the bounded
 * teardown starts, releases it while the checkpoint is being persisted —
 * after teardown has begun, before `terminate()` — and records which
 * Discovery symbols it then reaches through a recording stand-in library.
 *
 * The worker module is written to a temporary file outside `test/`, so
 * `deno test` never collects it.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  DiscoveryTeardownLatch,
  discoveryTeardownReason,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { discoveryGpuDisabledReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import { runBoundedEvolveTeardown } from "@creature/BoundedEvolveTeardown.ts";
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

Deno.test("Teardown: a worker still running when teardown begins starts no GPU probe, analysis or library load", async () => {
  const latch = new DiscoveryTeardownLatch();
  let persistedAfterTeardownBegan = false;
  let terminated = false;
  let report: WorkerReport | undefined;

  const worker = await startLatchWorker(WORKER_BODY, latch);
  try {
    const running = await worker.next();
    assertEquals(running.teardownReason, null, "teardown has not begun yet");
    if (discoveryGpuDisabledReason() === undefined) {
      // Control: before teardown the recording library does see the probe, so
      // an empty record after teardown means the call was refused.
      assert(
        running.calls.includes("check_gpu_available"),
        `expected the probe before teardown: ${running.calls}`,
      );
    }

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
  assertEquals(report.libraryLoaded, false, "no Discovery library load");
  assertEquals(report.calls, [], "no Discovery symbol is called");
  assertEquals(report.gpuAvailable, false);
  assertStringIncludes(report.info.reason ?? "", "teardown has begun");
  assert(report.analysis !== null, "analyzeParallel returns a refusal");
  assertEquals(report.analysis.success, false);
  assertStringIncludes(report.analysis.error ?? "", "teardown has begun");
});

/** What the end-to-end worker reports. */
interface WorkerReport {
  phase: string;
  teardownReason: string | null;
  calls: string[];
  libraryLoaded?: boolean;
  gpuAvailable?: boolean;
  info: { available: boolean; reason?: string };
  analysis: { success: boolean; error?: string } | null;
  reasons: (string | null)[];
}

/**
 * Worker body: probe through a recording library before teardown, block (as
 * a thread inside native code would) until released, then try every
 * GPU-reaching entry point again and report what was called.
 */
const WORKER_BODY = `
const recordingLibrary = (calls) => ({
  symbols: new Proxy({}, {
    get: (_target, name) => () => {
      calls.push(String(name));
      return name === "analyze_parallel" ? Promise.resolve(null) : null;
    },
  }),
  close() {},
});

const before = [];
lib.__setRustDiscoveryLibraryForTests(recordingLibrary(before));
lib.isRustGpuAvailable();
lib.__setRustDiscoveryLibraryForTests(null);
self.postMessage({
  phase: "running",
  teardownReason: latchMod.discoveryTeardownReason() ?? null,
  calls: before,
});

Atomics.wait(gate, 0, 0);

const teardownReason = latchMod.discoveryTeardownReason() ?? null;
const libraryLoaded = lib.loadRustLibrary();
const after = [];
lib.__setRustDiscoveryLibraryForTests(recordingLibrary(after));
const gpuAvailable = lib.isRustGpuAvailable();
const info = lib.getGpuBackendInfo();
const analysis = await ops.analyzeParallel({ requireGpu: false });
lib.__setRustDiscoveryLibraryForTests(null);
self.postMessage({
  phase: "done",
  teardownReason,
  libraryLoaded,
  calls: after,
  gpuAvailable,
  info,
  analysis,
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
  latchMod.adoptDiscoveryTeardownLatch(event.data.latch);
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
  worker.postMessage({ latch: latch.buffer, gate: gate.buffer });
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
