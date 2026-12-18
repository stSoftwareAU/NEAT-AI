/**
 * Replay Helpers Module
 *
 * Utility functions for the discovery replay process, including
 * batch evaluation, combo index generation, score comparison,
 * and concurrent task mapping.
 *
 * Extracted from DiscoveryReplayRunner.ts as part of #1598.
 */

import { assertExists } from "@std/assert";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { calculate as calculateScore } from "@architecture/Score.ts";
import type { WasmCacheConfig } from "@config/WasmCacheConfig.ts";
import type { CostName } from "@costs";
import type { Creature } from "@creature";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { getLogger } from "@utils/Logger.ts";
import type { SuccessCacheEntry } from "@discovery/SuccessCache.ts";

type EvaluationTask = {
  kind: "original" | "single" | "combo";
  creature: Creature;
  entry?: SuccessCacheEntry;
  description?: string;
};

export type { EvaluationTask };

/**
 * Evaluate a batch of replay tasks across a set of workers.
 *
 * @internal
 */
export async function evaluateAll(
  workers: WorkerHandler[],
  tasks: EvaluationTask[],
  feedbackLoop: boolean,
  costOfGrowth: number,
): Promise<Array<EvaluationTask & { error: number; score: number }>> {
  const queue = tasks.map((task, index) => ({ task, index }));
  const results: Array<
    (EvaluationTask & { error: number; score: number }) | undefined
  > = new Array(tasks.length);

  const processNext = async (worker: WorkerHandler): Promise<void> => {
    const next = queue.shift();
    if (!next) return;
    const { task, index } = next;

    const response = await worker.evaluate(task.creature, feedbackLoop);
    assertExists(
      response.evaluate,
      "Worker did not return evaluation data.",
    );
    const error = response.evaluate.error;
    const score = calculateScore(task.creature, error, costOfGrowth);
    results[index] = { ...task, error, score };

    await processNext(worker);
  };

  await Promise.all(workers.map((worker) => processNext(worker)));
  return results.filter((r) => r !== undefined);
}

function isRemovalType(changeType: string): boolean {
  return changeType === "remove-low-impact" || changeType === "remove-neuron" ||
    changeType === "remove-synapse";
}

/**
 * Build indices for combo candidates from successful singles.
 *
 * Generates combination strategies: all-combined and removal-only subsets.
 */
export function buildComboIndices(
  successfulSingles: Array<{ entry: SuccessCacheEntry }>,
  maxPairwise: number,
  maxTriples: number,
): number[][] {
  const combos: number[][] = [];
  const count = successfulSingles.length;
  if (count < 2) return combos;

  // All.
  combos.push(Array.from({ length: count }, (_, i) => i));

  // All removals as a separate candidate outcome (when there are 2+ removals).
  const removalOnly = successfulSingles
    .map((s, i) => (isRemovalType(s.entry.changeType) ? i : -1))
    .filter((i) => i >= 0);
  if (removalOnly.length >= 2 && removalOnly.length < count) {
    combos.push(removalOnly);
  }

  // Replay intentionally only evaluates the all-successful combination.
  // Pairwise/triple exploration can be reintroduced later if needed.
  void maxPairwise;
  void maxTriples;
  return combos;
}

/**
 * Build a human-readable description for a combo candidate.
 */
export function describeCombo(entries: SuccessCacheEntry[]): string {
  const types = Array.from(new Set(entries.map((e) => e.changeType)));
  const removalOnly = types.every(isRemovalType);
  if (removalOnly) {
    return `✂️ Replayed ${entries.length} cached pruning change${
      entries.length === 1 ? "" : "s"
    }`;
  }
  return `🏆 Replayed ${entries.length} cached change${
    entries.length === 1 ? "" : "s"
  } (${types.join(", ")})`;
}

/**
 * Parse a claimed numeric value from creature tags.
 */
export function parseClaimedTagNumber(
  tags: Array<{ name: string; value?: string }> | undefined,
  key: "score" | "error",
): number | undefined {
  if (!tags || tags.length === 0) return undefined;
  for (const tag of tags) {
    if (!tag?.name) continue;
    if (tag.name.toLowerCase() !== key) continue;
    const raw = tag.value ?? "";
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Whether a claimed score differs meaningfully from a re-computed score.
 * Uses a relaxed relative threshold so we do not report drift from normal
 * floating-point and string round-trip noise.
 */
export function scoreMeaningfullyDifferent(
  claimed: number | undefined,
  actual: number,
): boolean {
  if (claimed === undefined) return false;
  if (!Number.isFinite(actual)) return true;
  const absDiff = Math.abs(claimed - actual);
  if (absDiff <= 1e-12) return false;
  const denom = Math.max(1, Math.abs(claimed), Math.abs(actual));
  return absDiff / denom > 1e-6;
}

/**
 * Set up a pool of WorkerHandler instances for replay evaluation.
 *
 * Workers are warmed sequentially to avoid cold-cache download storms.
 * A worker that fails to initialise (for example a handshake timeout while the
 * parent's event loop was blocked) is terminated and retried once on a fresh
 * worker thread; if the retry fails the slot is dropped. It never falls back to
 * direct execution, which would run replay scoring on the evolve main thread
 * and freeze it (Issue #4281). A worker that cannot even be constructed is treated
 * the same as one that fails its handshake. Throws `WorkerInitFailedError` if
 * no worker starts. A single-worker pool still runs direct and rethrows on
 * failure.
 */
export async function setupWorkerPool(params: {
  workerCount: number;
  dataDir: string;
  costName: CostName;
  wasmCache?: WasmCacheConfig;
  outputWeights?: readonly number[];
  /** Test seam: builds a worker. Defaults to a real `WorkerHandler`. */
  createWorker?: (direct: boolean) => WorkerHandler;
}): Promise<WorkerHandler[]> {
  const { workerCount, dataDir, costName, wasmCache } = params;
  const createWorker = params.createWorker ??
    ((direct: boolean) =>
      new WorkerHandler(
        dataDir,
        costName,
        direct,
        wasmCache,
        undefined,
        undefined,
        params.outputWeights,
      ));
  const workers: WorkerHandler[] = [];
  let lastError: unknown;
  const terminateQuietly = (worker: WorkerHandler) => {
    try {
      worker.terminate();
    } catch {
      // The worker already failed to start; a termination error adds nothing.
    }
  };
  /**
   * Build one worker and wait for its handshake. Construction sits inside the
   * same boundary as the handshake, because `new Worker` can throw
   * synchronously; a worker that was built but never became ready is
   * terminated, and one that was never built has nothing to terminate.
   */
  const startWorker = async (direct: boolean): Promise<WorkerHandler> => {
    let worker: WorkerHandler | undefined;
    try {
      // Issue #1567: Propagate WASM cache limits to worker threads.
      worker = createWorker(direct);
      // Warm worker sequentially to avoid cold-cache download storms and
      // to ensure only usable workers are added to the pool.
      await worker.waitUntilReady();
      return worker;
    } catch (err) {
      if (worker) terminateQuietly(worker);
      throw err;
    }
  };
  for (let i = 0; i < workerCount; i++) {
    const preferDirect = workerCount === 1;
    try {
      // deno-lint-ignore no-await-in-loop
      workers.push(await startWorker(preferDirect));
      continue;
    } catch (err) {
      if (preferDirect) throw err;
      lastError = err;
      getLogger().warn(
        "[DiscoveryReplayRunner] Worker init failed; retrying on a fresh worker thread, not on the main thread.",
        err,
      );
    }
    // Issue #4281: never fall back to direct execution here. It would run
    // replay scoring on the evolve main thread. The handshake timeout is
    // usually caused by a parent stall that has ended, so one retry suffices.
    try {
      // deno-lint-ignore no-await-in-loop
      workers.push(await startWorker(false));
    } catch (retryErr) {
      lastError = retryErr;
      getLogger().warn(
        `[DiscoveryReplayRunner] Worker init failed again; dropping worker slot ${
          i + 1
        } of ${workerCount}: ${
          retryErr instanceof Error ? retryErr.message : String(retryErr)
        }`,
      );
    }
  }
  if (workers.length === 0) {
    const reason = lastError instanceof Error
      ? lastError.message
      : String(lastError);
    throw new WorkerInitFailedError(
      `[DiscoveryReplayRunner] no replay worker could be initialised (${workerCount} slot(s), each tried twice); this replay is skipped. Last init error: ${reason}`,
      workerCount,
      workerCount,
    );
  }
  return workers;
}

/**
 * Run an async function over inputs with bounded concurrency.
 */
export async function mapConcurrent<TIn, TOut>(
  inputs: readonly TIn[],
  concurrency: number,
  fn: (value: TIn, index: number) => Promise<TOut>,
): Promise<TOut[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results: TOut[] = new Array(inputs.length);
  let nextIndex = 0;

  const runOne = async (): Promise<void> => {
    while (true) {
      const i = nextIndex++;
      if (i >= inputs.length) return;
      // deno-lint-ignore no-await-in-loop -- This loop is the concurrency limiter; awaiting here is intentional.
      results[i] = await fn(inputs[i], i);
    }
  };

  const runners = Array.from(
    { length: Math.min(limit, inputs.length) },
    () => runOne(),
  );
  await Promise.all(runners);
  return results;
}
