/**
 * A native Discovery call already dispatched when teardown begins is waited for,
 * not terminated under (Issue #4200, the native in-flight review finding).
 *
 * The teardown latch refuses new native calls and tracks those already
 * dispatched. The process-owned native GPU boundary and production-handler
 * checkpoint and drain outcomes are covered in DiscoveryTeardownLatch.ts
 * and DiscoveryTeardownWorkerInit.ts.
 *
 * A real worker thread stands in for the thread inside native code: it
 * registers a call exactly as `analyzeParallel` and the GPU probe do, then
 * blocks on a shared gate (as a thread inside native code is blocked) until the
 * test releases it. The worker module is written to a temporary file outside
 * `test/`, so `deno test` never collects it.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { DiscoveryTeardownLatch } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";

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
  phase: "ready" | "inflight" | "done";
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
self.postMessage({ phase: "ready" });
`,
  );
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL(`file://${file}`).href, { type: "module" });
  const inFlight = Promise.withResolvers<void>();
  const done = Promise.withResolvers<NativeWorkerReport>();
  // The caller awaits inFlight first. Mark done's rejection handled meanwhile,
  // retaining the original rejecting promise for its later assertion.
  void done.promise.catch(() => {});
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const fail = (error: Error) => {
    clearTimeout(watchdog);
    inFlight.reject(error);
    done.reject(error);
  };
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(
      () =>
        fail(
          new Error("native stand-in worker did not report within 30 seconds"),
        ),
      30_000,
    );
  };
  worker.onmessage = (event: MessageEvent<NativeWorkerReport>) => {
    if (event.data.phase === "ready") {
      // Dynamic imports yield before onmessage is installed. Send only after
      // the worker announces it can receive the initialization message.
      worker.postMessage({ latch: latch.buffer, gate: gate.buffer });
    } else if (event.data.phase === "inflight") {
      armWatchdog();
      inFlight.resolve();
    } else {
      clearTimeout(watchdog);
      done.resolve(event.data);
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(new Error(`native stand-in worker failed: ${event.message}`));
  };
  armWatchdog();
  let stopped = false;
  return {
    inFlight: inFlight.promise,
    done: done.promise,
    release: () => {
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
    },
    terminate: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(watchdog);
      worker.terminate();
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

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
