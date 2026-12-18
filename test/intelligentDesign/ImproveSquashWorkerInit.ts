/**
 * Worker start-up for `scanForSquashImprovements()` (Issue #4322).
 *
 * A worker that fails its init handshake is retried once on a fresh worker
 * thread, dropped if the retry fails, and never replaced by a direct
 * (main-thread) worker. When no slot starts, `WorkerInitFailedError` is thrown.
 */

import { assert, assertEquals, assertExists, assertRejects } from "@std/assert";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import { Creature } from "@creature";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import {
  type ImproveSquashResult,
  scanForSquashImprovements,
} from "@intelligentDesign/ImproveSquash.ts";
import type { ResponseData } from "@intelligentDesign/workers/ResponseData.ts";

const INIT_TIMEOUT_MESSAGE =
  "[WasmWorkerInit] Worker init: no response after 60s";

function makeCreatureExport() {
  const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
  const exported = creature.exportJSON();
  normaliseCreatureExport(exported);
  for (const n of exported.neurons) {
    if (n.type === "hidden") n.squash = "TANH";
  }
  return exported;
}

interface FakeWorker {
  id: number;
  terminated: number;
  scoreCalls: number;
  waitUntilReady(): Promise<void>;
  score(creature: Creature, uuid: string): Promise<ResponseData>;
  terminate(): void;
}

/** `failRequests` holds the zero-based build requests whose handshake fails. */
function makePool(failRequests: (request: number) => boolean) {
  const built: FakeWorker[] = [];
  const createWorker = (): FakeWorker => {
    const id = built.length;
    const fails = failRequests(id);
    const fake: FakeWorker = {
      id,
      terminated: 0,
      scoreCalls: 0,
      waitUntilReady() {
        return fails
          ? Promise.reject(new Error(INIT_TIMEOUT_MESSAGE))
          : Promise.resolve();
      },
      score(creature: Creature, uuid: string): Promise<ResponseData> {
        fake.scoreCalls++;
        const json = creature.exportJSON();
        normaliseCreatureExport(json);
        return Promise.resolve({
          taskID: 1,
          duration: 1,
          score: {
            uuid,
            score: 0.5,
            creature: JSON.stringify(json, null, 1),
            error: 0.01,
          },
        });
      },
      terminate() {
        fake.terminated++;
      },
    };
    built.push(fake);
    return fake;
  };
  return { built, createWorker };
}

async function scan(
  createWorker: () => FakeWorker,
): Promise<ImproveSquashResult> {
  const dir = await Deno.makeTempDir({ prefix: "improve-squash-init-" });
  try {
    return await scanForSquashImprovements({
      creature: makeCreatureExport(),
      targetSquash: "GELU",
      outputDir: dir,
      dataDir: ".",
      bestScore: 1.0,
      cpuCount: 2,
      createWorker,
      alternativeSquashes: [],
      writeText: () => Promise.resolve(),
      remove: () => Promise.resolve(),
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function baseline(): Promise<ImproveSquashResult> {
  const pool = makePool(() => false);
  return await scan(pool.createWorker);
}

Deno.test("scan retries a failed worker slot on a fresh worker and scores", async () => {
  const expected = await baseline();
  assert(expected.attempted > 0);

  // Request 0 fails its handshake; request 1 is its retry and is healthy.
  const pool = makePool((request) => request === 0);
  const result = await scan(pool.createWorker);

  assertEquals(result.tested, expected.tested);
  assertEquals(result.attempted, expected.attempted);
  assertEquals(result.failed, 0);

  const failed = pool.built[0];
  assertExists(failed);
  assertEquals(failed.terminated, 1);
  assertEquals(failed.scoreCalls, 0);
  assertEquals(
    pool.built.slice(1).reduce((sum, w) => sum + w.scoreCalls, 0),
    result.attempted,
  );
});

Deno.test("scan drops a slot whose retry also fails and uses the surviving worker", async () => {
  const expected = await baseline();

  // Slot 0 -> request 0 (healthy). Slot 1 -> requests 1 and 2 fail (dropped).
  const pool = makePool((request) => request === 1 || request === 2);
  const result = await scan(pool.createWorker);

  assertEquals(result.tested, expected.tested);
  assertEquals(result.attempted, expected.attempted);
  assertEquals(result.failed, 0);

  const healthy = pool.built[0];
  assertEquals(healthy.scoreCalls, result.attempted);
  for (const w of pool.built.slice(1)) {
    assertEquals(w.scoreCalls, 0);
  }
  assertEquals(pool.built[1].terminated, 1);
  assertEquals(pool.built[2].terminated, 1);
});

Deno.test("scan throws WorkerInitFailedError when no worker slot initialises", async () => {
  const pool = makePool(() => true);

  const error = await assertRejects(
    () => scan(pool.createWorker),
    WorkerInitFailedError,
    "[ImproveSquash] no squash-scan worker could be initialised",
  );

  assertEquals(error.failedSlots, 2);
  assertEquals(error.threads, 2);
  assert(error.message.includes("no response after 60s"));
  assertEquals(pool.built.length, 4);
  for (const w of pool.built) {
    assertEquals(w.terminated, 1);
    assertEquals(w.scoreCalls, 0);
  }
});
