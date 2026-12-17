/**
 * Issue #4281: how long discovery replay scoring blocks the evolve main thread
 * on a creature the size of the one reported (13,192 neurons / 63,857
 * synapses).
 *
 * The field logs show `[DiscoveryReplayRunner] Worker init failed; falling
 * back to direct execution` followed by a minutes-long `untracked` stall in
 * breeding. Before the fix `setupWorkerPool` replaced a failed slot with a
 * direct (in-process) worker, so replay scoring ran on the main thread. It now
 * retries the slot on a fresh worker thread.
 *
 * Two entries score the same creature once, over a 2,000-record dataset,
 * through `evaluateAll`:
 *
 * - `direct` — a direct worker, which is what the old fallback built;
 * - `worker thread after a failed slot` — a pool of two whose first worker
 *   fails its handshake, so the pool is built by the retry path.
 *
 * Each iteration prints the longest gap between main-thread timer ticks while
 * the scoring ran (`longest main-thread block`). That is the figure the fix
 * moves: the direct entry blocks for the whole scoring run, the worker entry
 * only for message passing.
 *
 * Run with: `deno bench -A bench/ReplayWorkerPoolLargeCreature.ts`
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { evaluateAll, setupWorkerPool } from "@discovery/ReplayHelpers.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";

const INPUTS = 2511;
const OUTPUTS = 5;
const RECORDS = 2000;

const json = buildLargeCreatureJSON({
  inputs: INPUTS,
  outputs: OUTPUTS,
  hidden: 10676,
  synapses: 63857,
  seed: 4281,
});
const creature = Creature.fromJSON(structuredClone(json), false);
creature.fix({ forwardOnly: true });
CreatureUtil.makeUUID(creature);

function makeRecords(): DataRecordInterface[] {
  const records: DataRecordInterface[] = [];
  for (let r = 0; r < RECORDS; r++) {
    const input = new Float32Array(INPUTS);
    for (let i = 0; i < INPUTS; i++) {
      input[i] = Math.sin(r * 0.37 + i * 0.11) * 0.5;
    }
    const output = new Float32Array(OUTPUTS);
    for (let o = 0; o < OUTPUTS; o++) {
      output[o] = Math.tanh(input[o] + input[o + 1]);
    }
    records.push({ input, output });
  }
  return records;
}

const dataDir = makeDataDir(makeRecords(), 500);

/** Run `fn` and return the longest gap between main-thread timer ticks. */
async function longestMainThreadBlockMs(
  fn: () => Promise<void>,
): Promise<number> {
  let longest = 0;
  let last = performance.now();
  let handle: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    handle = setTimeout(tick, 0);
  };
  handle = setTimeout(tick, 0);
  try {
    await fn();
  } finally {
    clearTimeout(handle);
    longest = Math.max(longest, performance.now() - last);
  }
  return longest;
}

/** A worker whose handshake fails, as in the field `handshakeMs=60000` line. */
function failingWorker(): WorkerHandler {
  return {
    waitUntilReady: () =>
      Promise.reject(
        new Error("[WasmWorkerInit] Worker init: no response after 60s"),
      ),
    terminate: () => {},
  } as unknown as WorkerHandler;
}

async function scoreOnce(workers: WorkerHandler[]): Promise<number> {
  try {
    return await longestMainThreadBlockMs(async () => {
      await evaluateAll(
        workers,
        [{ kind: "original", creature }],
        false,
        0,
      );
    });
  } finally {
    for (const w of workers) w.terminate();
  }
}

const options = { n: 3, warmup: 1, group: "replay scoring" };

Deno.bench(
  "direct (the pre-#4281 fallback)",
  { ...options, baseline: true },
  async () => {
    const workers = await setupWorkerPool({
      workerCount: 1,
      dataDir,
      costName: "MSE",
    });
    const blockedMs = await scoreOnce(workers);
    console.log(
      `direct: longest main-thread block ${blockedMs.toFixed(0)} ms`,
    );
  },
);

Deno.bench(
  "worker thread after a failed slot (#4281)",
  options,
  async () => {
    let created = 0;
    const workers = await setupWorkerPool({
      workerCount: 2,
      dataDir,
      costName: "MSE",
      createWorker: (direct) =>
        created++ === 0
          ? failingWorker()
          : new WorkerHandler(dataDir, "MSE", direct),
    });
    if (workers.length !== 2) {
      throw new Error(`expected a pool of 2, got ${workers.length}`);
    }
    const blockedMs = await scoreOnce(workers);
    console.log(
      `worker thread after a failed slot: longest main-thread block ${
        blockedMs.toFixed(0)
      } ms`,
    );
  },
);

globalThis.addEventListener("unload", () => {
  Deno.removeSync(dataDir, { recursive: true });
});
