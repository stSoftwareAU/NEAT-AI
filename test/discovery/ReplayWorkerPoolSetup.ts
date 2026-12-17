import { assert, assertEquals, assertRejects } from "@std/assert";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import type { CostName } from "@costs";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { setupWorkerPool } from "../../src/discovery/ReplayHelpers.ts";

const TIMEOUT_MESSAGE = "[WasmWorkerInit] Worker init: no response after 60s";

interface FakeWorker {
  handler: WorkerHandler;
  terminated: boolean;
}

/** Build a factory whose n-th created worker fails init when `shouldFail(n)` is true. */
function makeFactory(shouldFail: (createdIndex: number) => boolean) {
  const directArgs: boolean[] = [];
  const created: FakeWorker[] = [];
  const createWorker = (direct: boolean): WorkerHandler => {
    const index = created.length;
    directArgs.push(direct);
    const fake: FakeWorker = {
      terminated: false,
      handler: undefined as unknown as WorkerHandler,
    };
    fake.handler = {
      waitUntilReady: () =>
        shouldFail(index)
          ? Promise.reject(new Error(TIMEOUT_MESSAGE))
          : Promise.resolve(),
      terminate: () => {
        fake.terminated = true;
      },
    } as unknown as WorkerHandler;
    created.push(fake);
    return fake.handler;
  };
  return { createWorker, directArgs, created };
}

const base = { dataDir: "/tmp/unused", costName: "MSE" as CostName };

Deno.test("setupWorkerPool: failed worker is retried on a fresh non-direct worker", async () => {
  const f = makeFactory((i) => i === 0);
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: f.createWorker,
  });
  assertEquals(pool.length, 2);
  assert(!f.directArgs.includes(true));
  assert(f.created[0].terminated);
});

Deno.test("setupWorkerPool: slot is dropped when the retry also fails", async () => {
  const f = makeFactory((i) => i === 0 || i === 1);
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: f.createWorker,
  });
  assertEquals(pool.length, 1);
  assertEquals(pool[0], f.created[2].handler);
  assert(!f.directArgs.includes(true));
  assert(f.created[0].terminated);
  assert(f.created[1].terminated);
});

Deno.test("setupWorkerPool: throws when no worker can be initialised", async () => {
  const f = makeFactory(() => true);
  const err = await assertRejects(
    () =>
      setupWorkerPool({
        ...base,
        workerCount: 2,
        createWorker: f.createWorker,
      }),
    WorkerInitFailedError,
    "no replay worker could be initialised",
  );
  assert(err.message.includes("no response after 60s"));
  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
  assert(!f.directArgs.includes(true));
});

Deno.test("setupWorkerPool: a single worker still runs direct", async () => {
  const f = makeFactory(() => false);
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 1,
    createWorker: f.createWorker,
  });
  assertEquals(pool.length, 1);
  assertEquals(f.directArgs, [true]);
});

Deno.test("setupWorkerPool: all workers healthy gives a full non-direct pool", async () => {
  const f = makeFactory(() => false);
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 3,
    createWorker: f.createWorker,
  });
  assertEquals(pool.length, 3);
  assertEquals(f.directArgs, [false, false, false]);
});
