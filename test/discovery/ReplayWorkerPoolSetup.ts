import { assert, assertEquals, assertRejects } from "@std/assert";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import type { CostName } from "@costs";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import {
  evaluateAll,
  type EvaluationTask,
  setupWorkerPool,
} from "../../src/discovery/ReplayHelpers.ts";

const TIMEOUT_MESSAGE = "[WasmWorkerInit] Worker init: no response after 60s";
const CONSTRUCT_MESSAGE = "cannot allocate another worker";
const FIXED_ERROR = 0.25;

/** How the n-th worker the pool asks for behaves. */
type Behaviour = "healthy" | "handshake-timeout" | "construct-throws";

/**
 * A scripted worker source. A healthy worker answers an evaluation with a
 * fixed error, so the tests can observe what the returned pool does with
 * replay work rather than how it was assembled.
 */
function scriptedFactory(behaviourOf: (requestIndex: number) => Behaviour) {
  let requested = 0;
  return (_direct: boolean): WorkerHandler => {
    const behaviour = behaviourOf(requested++);
    if (behaviour === "construct-throws") {
      throw new Error(CONSTRUCT_MESSAGE);
    }
    return {
      waitUntilReady: () =>
        behaviour === "handshake-timeout"
          ? Promise.reject(new Error(TIMEOUT_MESSAGE))
          : Promise.resolve(),
      evaluate: () => Promise.resolve({ evaluate: { error: FIXED_ERROR } }),
      terminate: () => {},
    } as unknown as WorkerHandler;
  };
}

const base = { dataDir: "/tmp/unused", costName: "MSE" as CostName };

function makeTasks(count: number): EvaluationTask[] {
  const tasks: EvaluationTask[] = [];
  for (let i = 0; i < count; i++) {
    const creature = new Creature(2, 1);
    CreatureUtil.makeUUID(creature);
    tasks.push({ kind: "single", creature });
  }
  return tasks;
}

/** Replay work submitted to the pool must all come back scored. */
async function assertPoolEvaluates(pool: WorkerHandler[]) {
  const results = await evaluateAll(pool, makeTasks(4), false, 0);
  assertEquals(results.length, 4);
  for (const r of results) {
    assertEquals(r.error, FIXED_ERROR);
    assert(Number.isFinite(r.score));
  }
}

Deno.test("setupWorkerPool: a worker that fails its handshake is replaced and the full pool evaluates", async () => {
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: scriptedFactory((n) =>
      n === 0 ? "handshake-timeout" : "healthy"
    ),
  });
  assertEquals(pool.length, 2);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: a slot whose retry also fails is dropped and the reduced pool evaluates", async () => {
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: scriptedFactory((n) =>
      n === 0 || n === 1 ? "handshake-timeout" : "healthy"
    ),
  });
  assertEquals(pool.length, 1);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: a retry that cannot be constructed drops the slot and keeps the healthy pool", async () => {
  // Request 0 is slot 0 (healthy); request 1 is slot 1, which times out;
  // request 2 is slot 1's retry, which throws while being constructed.
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: scriptedFactory((n) =>
      n === 0 ? "healthy" : n === 1 ? "handshake-timeout" : "construct-throws"
    ),
  });
  assertEquals(pool.length, 1);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: a slot that cannot be constructed is retried and the full pool evaluates", async () => {
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 2,
    createWorker: scriptedFactory((n) =>
      n === 0 ? "construct-throws" : "healthy"
    ),
  });
  assertEquals(pool.length, 2);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: throws WorkerInitFailedError when every handshake fails", async () => {
  const err = await assertRejects(
    () =>
      setupWorkerPool({
        ...base,
        workerCount: 2,
        createWorker: scriptedFactory(() => "handshake-timeout"),
      }),
    WorkerInitFailedError,
    "no replay worker could be initialised",
  );
  assert(err.message.includes("no response after 60s"));
  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
});

Deno.test("setupWorkerPool: throws WorkerInitFailedError when no worker can be constructed", async () => {
  const err = await assertRejects(
    () =>
      setupWorkerPool({
        ...base,
        workerCount: 2,
        createWorker: scriptedFactory(() => "construct-throws"),
      }),
    WorkerInitFailedError,
    "no replay worker could be initialised",
  );
  assert(err.message.includes(CONSTRUCT_MESSAGE));
  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
});

Deno.test("setupWorkerPool: a single worker pool evaluates", async () => {
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 1,
    createWorker: scriptedFactory(() => "healthy"),
  });
  assertEquals(pool.length, 1);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: a single worker that fails rethrows its own error", async () => {
  await assertRejects(
    () =>
      setupWorkerPool({
        ...base,
        workerCount: 1,
        createWorker: scriptedFactory(() => "handshake-timeout"),
      }),
    Error,
    "no response after 60s",
  );
});

Deno.test("setupWorkerPool: a healthy pool evaluates", async () => {
  const pool = await setupWorkerPool({
    ...base,
    workerCount: 3,
    createWorker: scriptedFactory(() => "healthy"),
  });
  assertEquals(pool.length, 3);
  await assertPoolEvaluates(pool);
});

Deno.test("setupWorkerPool: real worker threads recover from a failed slot and score a replay", async () => {
  const records = Array.from({ length: 20 }, (_, i) => ({
    input: new Float32Array([i / 20, 1 - i / 20]),
    output: new Float32Array([i / 20]),
  }));
  const dataDir = makeDataDir(records, 10);
  let pool: WorkerHandler[] = [];
  try {
    let requested = 0;
    pool = await setupWorkerPool({
      workerCount: 2,
      dataDir,
      costName: "MSE",
      createWorker: (direct) => {
        if (requested++ === 0) {
          return {
            waitUntilReady: () => Promise.reject(new Error(TIMEOUT_MESSAGE)),
            terminate: () => {},
          } as unknown as WorkerHandler;
        }
        return new WorkerHandler(dataDir, "MSE", direct);
      },
    });
    assertEquals(pool.length, 2);
    const results = await evaluateAll(pool, makeTasks(4), false, 0);
    assertEquals(results.length, 4);
    for (const r of results) {
      assert(Number.isFinite(r.error));
      assert(Number.isFinite(r.score));
    }
  } finally {
    for (const w of pool) w.terminate();
    await Deno.remove(dataDir, { recursive: true });
  }
});
