/**
 * A native Discovery call already dispatched when teardown begins is waited for,
 * not terminated under (Issue #4200, the native in-flight review finding).
 *
 * The teardown latch refuses _new_ GPU work, but NEAT-AI-Discovery creates its
 * own wgpu instance on a thread of its own once `analyze_parallel` is
 * dispatched, and only a guard inside that library can refuse it. What this
 * repository can guarantee is the ordering around that call: the worker
 * registers it in the shared latch before dispatch, and the bounded teardown
 * waits, inside its budget, for it to return before it terminates the worker.
 *
 * A real worker thread stands in for the thread inside native code: it
 * registers a call exactly as `analyzeParallel` and the GPU probe do, then
 * blocks on a shared gate (as a thread inside native code is blocked) until the
 * test releases it. The worker module is written to a temporary file outside
 * `test/`, so `deno test` never collects it.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { DiscoveryTeardownLatch } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { runBoundedEvolveTeardown } from "@creature/BoundedEvolveTeardown.ts";

const LATCH_MODULE = new URL(
  "../../src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts",
  import.meta.url,
).href;

Deno.test("DiscoveryTeardownLatch: a call registered before teardown is in flight until it leaves", async () => {
  const latch = new DiscoveryTeardownLatch();
  assertEquals(
    latch.tryEnterNativeCall(),
    true,
    "a call may enter before teardown",
  );
  assertEquals(latch.nativeCallsInFlight(), 1);

  latch.begin();
  assertEquals(
    await latch.waitForNativeIdle(20),
    false,
    "a call dispatched before teardown is still in flight",
  );

  latch.leaveNativeCall();
  assertEquals(latch.nativeCallsInFlight(), 0);
  assertEquals(await latch.waitForNativeIdle(20), true);
});

Deno.test("DiscoveryTeardownLatch: a call refused for teardown registers nothing", async () => {
  const latch = new DiscoveryTeardownLatch();
  latch.begin();
  assertEquals(latch.tryEnterNativeCall(), false);
  assertEquals(
    latch.nativeCallsInFlight(),
    0,
    "a refused call leaves no trace",
  );
  assertEquals(await latch.waitForNativeIdle(0), true);
});

Deno.test("DiscoveryTeardownLatch: waiting wakes as soon as the last call leaves", async () => {
  const latch = new DiscoveryTeardownLatch();
  assertEquals(latch.tryEnterNativeCall(), true);
  assertEquals(latch.tryEnterNativeCall(), true);
  assertEquals(latch.nativeCallsInFlight(), 2);
  const waiting = latch.waitForNativeIdle(60_000);
  latch.leaveNativeCall();
  assertEquals(latch.nativeCallsInFlight(), 1);
  assertEquals(await latch.waitForNativeIdle(0), false);
  latch.leaveNativeCall();
  assertEquals(await waiting, true, "idle once both calls have left");
  assertEquals(latch.nativeCallsInFlight(), 0);
});

Deno.test("DiscoveryTeardownLatch: a buffer too small for the latch is rejected", () => {
  assertThrows(
    () => new DiscoveryTeardownLatch(new SharedArrayBuffer(4)),
    RangeError,
    "A Discovery teardown latch needs 8 bytes, got 4",
  );
});

/** What the stand-in native worker reports. */
interface NativeWorkerReport {
  phase: "inflight" | "done";
  /** After teardown began and the call returned: was a new call refused? */
  refusedAfterTeardown?: boolean;
}

/** A started worker that holds one registered native call until released. */
interface NativeWorker {
  /** Resolves once the worker has registered its call. */
  inFlight: Promise<void>;
  /** Resolves with the worker's final report once it has left and retried. */
  done: Promise<NativeWorkerReport>;
  release(): void;
  terminate(): void;
}

async function startNativeWorker(
  latch: DiscoveryTeardownLatch,
): Promise<NativeWorker> {
  const dir = await Deno.makeTempDir({ prefix: "teardown-native-" });
  const file = `${dir}/worker.js`;
  await Deno.writeTextFile(
    file,
    `
const latchMod = await import(${JSON.stringify(LATCH_MODULE)});
self.onmessage = (event) => {
  latchMod.adoptDiscoveryTeardownLatch(event.data.latch);
  const gate = new Int32Array(event.data.gate);
  // The same registration analyzeParallel and the GPU probe make.
  const leave = latchMod.enterDiscoveryNativeCall();
  if (leave === undefined) throw new Error("the call was refused before teardown");
  self.postMessage({ phase: "inflight" });
  // Blocked as a thread inside native code is, until released.
  Atomics.wait(gate, 0, 0);
  leave();
  const retry = latchMod.enterDiscoveryNativeCall();
  self.postMessage({ phase: "done", refusedAfterTeardown: retry === undefined });
};
`,
  );
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL(`file://${file}`).href, { type: "module" });
  let markInFlight: () => void = () => {};
  const inFlight = new Promise<void>((resolve) => markInFlight = resolve);
  let finish: (report: NativeWorkerReport) => void = () => {};
  const done = new Promise<NativeWorkerReport>((resolve) => finish = resolve);
  worker.onmessage = (event: MessageEvent<NativeWorkerReport>) => {
    if (event.data.phase === "inflight") markInFlight();
    else finish(event.data);
  };
  worker.postMessage({ latch: latch.buffer, gate: gate.buffer });
  let stopped = false;
  return {
    inFlight,
    done,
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

/** Teardown options around one latch-backed worker. */
function teardownOptions(
  latch: DiscoveryTeardownLatch,
  worker: NativeWorker,
  events: string[],
  inFlightAtTerminate: number[],
  budgetMS: number,
  persist: () => Promise<void>,
) {
  return {
    label: "test",
    budgetMS,
    persist,
    neat: {
      abandonInFlightAtTeardown: () => 0,
      discardUnprocessedResults: () => 0,
    },
    workers: [{
      beginTeardown: () => {
        events.push("begin");
        latch.begin();
      },
      awaitNativeIdle: (timeoutMS: number) =>
        latch.waitForNativeIdle(timeoutMS),
      terminate: () => {
        events.push("terminate");
        inFlightAtTerminate.push(latch.nativeCallsInFlight());
        worker.terminate();
      },
    }],
    replayQueue: {
      waitForCompletion: () => Promise.resolve(),
      isReplayInProgress: () => false,
    },
    hardDeadlineMS: 0,
  };
}

Deno.test("Teardown: a native call dispatched before teardown returns before the worker is terminated", async () => {
  const latch = new DiscoveryTeardownLatch();
  const worker = await startNativeWorker(latch);
  const events: string[] = [];
  const inFlightAtTerminate: number[] = [];
  try {
    await worker.inFlight;
    await runBoundedEvolveTeardown(teardownOptions(
      latch,
      worker,
      events,
      inFlightAtTerminate,
      30_000,
      () => {
        events.push("persist");
        // The call is still running when the persist returns; it returns only
        // later, so the teardown must wait for it rather than terminate at once.
        setTimeout(() => {
          events.push("native-returned");
          worker.release();
        }, 100);
        return Promise.resolve();
      },
    ));
    assertEquals(
      events,
      ["begin", "persist", "native-returned", "terminate"],
      "teardown begins, persists, waits for the native call, then terminates",
    );
    assertEquals(
      inFlightAtTerminate,
      [0],
      "no native call is in flight when the worker is terminated",
    );
  } finally {
    worker.release();
    worker.terminate();
  }
});

Deno.test("Teardown: a released worker cannot register another native call", async () => {
  const latch = new DiscoveryTeardownLatch();
  const worker = await startNativeWorker(latch);
  try {
    await worker.inFlight;
    assertEquals(latch.nativeCallsInFlight(), 1);
    latch.begin();
    worker.release();
    assertEquals(await worker.done, {
      phase: "done",
      refusedAfterTeardown: true,
    });
    assertEquals(latch.nativeCallsInFlight(), 0);
  } finally {
    worker.release();
    worker.terminate();
  }
});

Deno.test("Teardown: a native call that never returns is waited for only within the budget", async () => {
  const latch = new DiscoveryTeardownLatch();
  const worker = await startNativeWorker(latch);
  const events: string[] = [];
  const inFlightAtTerminate: number[] = [];
  try {
    await worker.inFlight;
    const report = await runBoundedEvolveTeardown(teardownOptions(
      latch,
      worker,
      events,
      inFlightAtTerminate,
      100,
      () => Promise.resolve(),
    ));
    assertEquals(events, ["begin", "terminate"]);
    assertEquals(
      inFlightAtTerminate,
      [1],
      "the call that outlived the budget is still in flight at terminate()",
    );
    assertEquals(report.workersTerminated, 1, "the worker is still terminated");
  } finally {
    worker.release();
    worker.terminate();
  }
});

Deno.test("Teardown: a worker that cannot report native work is simply terminated", async () => {
  const events: string[] = [];
  const report = await runBoundedEvolveTeardown({
    label: "test",
    persist: () => Promise.resolve(),
    neat: {
      abandonInFlightAtTeardown: () => 0,
      discardUnprocessedResults: () => 0,
    },
    workers: [{
      terminate: () => {
        events.push("terminate");
      },
    }],
    replayQueue: {
      waitForCompletion: () => Promise.resolve(),
      isReplayInProgress: () => false,
    },
    hardDeadlineMS: 0,
  });
  assertEquals(events, ["terminate"]);
  assertEquals(report.workersTerminated, 1);
});
