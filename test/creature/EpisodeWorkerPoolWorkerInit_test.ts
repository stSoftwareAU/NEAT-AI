/**
 * EpisodeWorkerPool worker-init behaviour (Issue #4322).
 *
 * A real worker that fails its init handshake is retried once on a fresh
 * worker thread and then dropped; the pool never rebuilds the slot as an
 * in-process handler. When no slot starts, `WorkerInitFailedError` is thrown.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { Creature } from "@creature";
import { EpisodeWorkerPool } from "@creature/EpisodeWorkerPool.ts";
import { buildRLSeedSet } from "@creature/EvolveRLSeedSet.ts";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

const SEED_REWARD_FIXTURE_URL = new URL(
  "./fixtures/SeedRewardAdapterFixture.ts",
  import.meta.url,
).href;

const MISSING_ADAPTER_URL = new URL(
  "./fixtures/DoesNotExistAdapterFixture.ts",
  import.meta.url,
).href;

Deno.test("EpisodeWorkerPool: real workers that cannot load the adapter throw WorkerInitFailedError", async () => {
  const err = await assertRejects(
    () =>
      EpisodeWorkerPool.create({
        adapter: { url: MISSING_ADAPTER_URL },
        threads: 2,
        direct: false,
      }),
    WorkerInitFailedError,
    "[EpisodeWorkerPool] no episode worker could be initialised",
  );
  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
  assert(
    err.message.includes("DoesNotExistAdapterFixture"),
    `Expected the message to name the cause, got: ${err.message}`,
  );
});

Deno.test("EpisodeWorkerPool: real workers start and run episodes", async () => {
  const pool = await EpisodeWorkerPool.create({
    adapter: { url: SEED_REWARD_FIXTURE_URL },
    threads: 2,
    direct: false,
  });
  try {
    assertEquals(pool.size, 2);
    const seedSet = buildRLSeedSet(7, 1, 2);
    const outcomes = await pool.runEpisodes(new Creature(1, 1), seedSet);
    assertEquals(outcomes.length, 2);
  } finally {
    pool.terminate();
  }
});
