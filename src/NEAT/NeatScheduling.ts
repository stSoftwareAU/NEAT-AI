/**
 * NeatScheduling.ts - Discovery and training task scheduling.
 *
 * Extracted from Neat.ts (Issue #1599) to keep the Neat class
 * under 500 lines and each module focused on a single responsibility.
 *
 * A training result is fine-tuned cooperatively, yielding before each sub-step,
 * so its settle handler spans several event-loop turns (Issue #4316).
 */

import { assert } from "@std/assert";
import { blue } from "@std/fmt/colors";
import { ensureDirSync } from "@std/fs";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { isSeedWarmupStructuralLockActive } from "@architecture/CreatureFactory.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import {
  exportJSONWithRuntimeIds,
  exportJSONWithRuntimeIdsUnchecked,
} from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { isRustDiscoveryEnabled } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { calculate as calculateScore } from "@architecture/Score.ts";
import { computeTimeoutTS } from "@architecture/training/TrainingTimeout.ts";
import {
  computeEffectiveTrainingBudgetMs,
  isTrainingBudgetTooSmall,
  MIN_TRAINING_BUDGET_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import {
  createCompactOnce,
  fineTuneImprovementCooperatively,
} from "@blackbox/FineTune.ts";
import { fineTuneWork } from "@blackbox/FineTunePopulation.ts";
import { compactOnWorkerPool } from "@compact/OffThreadCompaction.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  allocateDiscoveryTimeouts,
  calculateDiscoveryTimeout,
  remainingTaskBudgetMinutes,
  resolveWallClockBudgetMinutes,
} from "@discovery/DiscoveryTimeout.ts";
import type { DiscoveryReplayDirResult } from "@neat/DiscoveryReplayQueue.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  removeTrainingTaskCapture,
  trainingTaskCaptureDir,
  writeTrainingTaskCapture,
} from "@neat/TrainingTaskCapture.ts";
import type { Neat } from "@neat/Neat.ts";
import {
  isTrainingErrorMaterialImprovement,
  isTrainingErrorRegression,
} from "@neat/TrainingErrorComparison.ts";
import { emitTrainingEvent } from "@neat/TrainingEventEmitter.ts";
import type { ResponseData } from "@multithreading/workers/WorkerHandler.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";

/**
 * Epochs requested for a scheduled per-generation training task (Issue #3776).
 *
 * A single epoch has nothing to compare itself against, so the training loop
 * can never reject an epoch that made the creature worse — GRQ #4063 saw every
 * scheduled backprop regress (~13× error) and be discarded downstream, burning
 * a heavy worker slot each time. Two epochs let the loop's own regression guard
 * revert a bad epoch before the result leaves the worker. The per-task
 * wall-clock budget still bounds the total work, so the second epoch is skipped
 * when the budget is already spent.
 */
const SCHEDULED_TRAINING_ITERATIONS = 2;

/**
 * Record a failed training completion without loading a worker-fabricated
 * creature export (Issue #3780).
 */
function recordTrainingTaskFailure(
  neat: Neat,
  creature: Creature,
  uuid: string,
  scheduledEpoch: number,
  cause: unknown,
): void {
  getLogger().error(
    `Training failed for creature ${
      uuid.substring(Math.max(0, uuid.length - 8))
    }:`,
    cause,
  );

  // Issue #2546: serialise for the diagnostic record without re-running the
  // writer-side forward-only assertion.
  let creatureExport: ReturnType<typeof exportJSONWithRuntimeIds>;
  try {
    creatureExport = exportJSONWithRuntimeIdsUnchecked(creature);
  } catch {
    creatureExport = {
      neurons: [],
      synapses: [],
      input: creature.input,
      output: creature.output,
    };
  }

  neat.recordTrainingComplete(uuid, scheduledEpoch, {
    taskID: 0,
    duration: 0,
    train: {
      ID: uuid,
      creature: creatureExport,
      error: Number.POSITIVE_INFINITY,
      trace: {
        input: creature.input,
        output: creature.output,
        neurons: [],
        synapses: [],
      },
    },
  });
}

/**
 * Count a skipped training dispatch, report it as a `training_skipped` event,
 * and log it (Issue #3779).
 *
 * The event fires unconditionally so a run-end summary can see skips without
 * `verbose`; the per-skip log line stays `verbose`-only for the per-creature
 * guard, which can fire once per creature per generation. `loud` promotes the
 * line to an unconditional warning — used by the population-wide gate, which
 * suppresses training for the entire population and must not be silent.
 */
function recordTrainingSkip(
  neat: Neat,
  uuid: string,
  details: {
    reason:
      | "creature_regressions"
      | "population_no_progress"
      | "population_regressions";
    threshold: number;
    consecutiveNoProgress: number;
    loud: boolean;
  },
): void {
  neat.trainingRegressionTracker.recordSkip();

  emitTrainingEvent(neat.config.onTrainingEvent, {
    kind: "training_skipped",
    timestamp: new Date().toISOString(),
    uuid,
    reason: details.reason,
    threshold: details.threshold,
    consecutiveNoProgress: details.consecutiveNoProgress,
    totalSkipped: neat.trainingRegressionTracker.totalSkipped,
  });

  const shortID = blue(uuid.substring(Math.max(0, uuid.length - 8)));
  if (
    details.reason === "population_no_progress" ||
    details.reason === "population_regressions"
  ) {
    const what = details.reason === "population_regressions"
      ? `regressed for ${details.consecutiveNoProgress} consecutive training outcomes`
      : `made no progress for ${details.consecutiveNoProgress} consecutive training outcomes`;
    const message = `Training ${shortID} skipped: population ${what} ` +
      `(threshold ${details.threshold}); training suppressed until an ` +
      `improvement or the next probe. Total skipped: ${neat.trainingRegressionTracker.totalSkipped}`;
    if (details.loud) {
      getLogger().warn(message);
    } else if (neat.config.verbose) {
      getLogger().info(message);
    }
    return;
  }

  if (neat.config.verbose) {
    getLogger().info(
      `Training ${shortID} skipped: ${details.threshold} consecutive regressions`,
    );
  }
}

/**
 * True when a deadline-stopped native run returned weights without a full-data
 * error measure (Issue #4119). Its `error` is the incumbent's, not an earned
 * figure, so the scheduler must not score the weights from it.
 */
export function isUnmeasuredTimeout(
  train: Pick<NonNullable<ResponseData["train"]>, "timedOut" | "bestMeasure">,
): boolean {
  return train.timedOut === true && train.bestMeasure !== undefined &&
    train.bestMeasure !== "full";
}

/**
 * True when the worker reported a train failure without a usable creature
 * payload (Issue #3780).
 */
export function isFailedTrainWorkerResponse(r: ResponseData): boolean {
  if (r.error !== undefined) return true;
  if (!r.train) return true;
  if (r.train.ID === "error") return true;
  if (!Number.isFinite(r.train.error)) return true;
  return false;
}

/**
 * Schedules structural discovery for a creature on a worker.
 *
 * Issue #1298: Uses adaptive discovery timeout based on creature complexity.
 * Issue #1538: Uses lightweight frozen config override.
 */
export function scheduleDiscovery(
  neat: Neat,
  creature: Creature,
  timeOutMinutes: number,
): void {
  // Issue #2828: never schedule structural Discovery while the seed
  // warm-up structural lock is active — Discovery prunes/rewires topology
  // and must wait until the warm-up window has elapsed.
  if (
    isSeedWarmupStructuralLockActive(
      neat.warmupGenerations,
      neat.currentGeneration,
    )
  ) {
    if (neat.config.verbose) {
      getLogger().info(
        `Skipping discovery: seed warm-up structural lock active ` +
          `(generation ${neat.currentGeneration}/${neat.warmupGenerations})`,
      );
    }
    return;
  }

  if (neat.config.discoverySampleRate <= 0) {
    return;
  }

  // Skip discovery if timeout is 0 or negative (discovery disabled)
  if (
    timeOutMinutes <= 0 || neat.config.discoveryRecordTimeOutMinutes <= 0
  ) {
    return;
  }

  // Skip discovery if Rust library or GPU is not available
  if (!isRustDiscoveryEnabled()) {
    return;
  }

  if (neat.doNotStartMore) return;

  if (
    neat.discoveryInProgress.size >= neat.config.maxConcurrentDiscoveries
  ) return;

  const uuid = CreatureUtil.makeUUID(creature);

  // Issue #2244: Prefer heavy pool for discovery tasks.
  // Issue #2329: When heavy pool is saturated and allowPoolBorrowing is
  // enabled, borrow an idle fast worker to reduce idle CPU time.
  let w = neat.heavyWorkerPool.selectWorker();
  let borrowedFromFast = false;
  if (!w && neat.config.allowPoolBorrowing) {
    const idleFastWorkers = neat.fastWorkerPool !== neat.heavyWorkerPool
      ? neat.fastWorkerPool.getIdleWorkers()
      : [];
    if (idleFastWorkers.length > 0) {
      w = idleFastWorkers[0];
      borrowedFromFast = true;
    }
  }
  if (!w) {
    getLogger().warn("[Neat] No workers available for discovery");
    return;
  }

  if (neat.config.verbose) {
    const borrowTag = borrowedFromFast ? " (borrowed from fast pool)" : "";
    getLogger().info(
      `Discovery ${
        blue(uuid.substring(Math.max(0, uuid.length - 8)))
      } scheduled${borrowTag}`,
    );
  }

  // Issue #1298: Adaptive discovery timeout based on creature complexity.
  const adaptiveTimeout = calculateDiscoveryTimeout({
    neuronCount: creature.neurons.length,
    synapseCount: creature.synapses.length,
  });

  // Issue #2432: split the caller's wall-clock budget between recording and
  // analysis so the *total* discovery time never exceeds `timeOutMinutes`.
  // Previously the worker would run recording for `effectiveTimeout` minutes
  // and *then* extend by a further `discoveryAnalysisTimeoutMinutes` (default
  // 10m) on top — silently inflating the caller's `--timeout` request.
  // GRQ #4141: when run_core.sh exported GRQ_TASK_DEADLINE_EPOCH /
  // GRQ_TASK_MAX_SECONDS, honour the env-derived remaining task budget.
  // GRQ #4471: it may only *tighten* the caller's request — used as a
  // replacement it inflated a 4m `--timeout` into a 179m plan. Unset-env
  // behaviour is unchanged.
  const { wallClockMinutes, clampedByEnv } = resolveWallClockBudgetMinutes({
    timeOutMinutes,
    envBudgetMinutes: remainingTaskBudgetMinutes(),
  });
  const allocation = allocateDiscoveryTimeouts({
    wallClockMinutes,
    configuredRecordMinutes: neat.config.discoveryRecordTimeOutMinutes,
    configuredAnalysisMinutes: neat.config.discoveryAnalysisTimeoutMinutes,
    adaptiveRecordMinutes: adaptiveTimeout,
  });
  const effectiveTimeout = allocation.recordMinutes;

  if (neat.config.verbose) {
    getLogger().info(
      `[Neat] Adaptive discovery timeout: ${adaptiveTimeout.toFixed(2)}m ` +
        `(neurons=${creature.neurons.length}, synapses=${creature.synapses.length}), ` +
        `effective=${effectiveTimeout.toFixed(2)}m, ` +
        `analysis=${allocation.analysisMinutes.toFixed(2)}m, ` +
        `total=${
          allocation.totalMinutes.toFixed(2)
        }m of ${wallClockMinutes}m budget${
          clampedByEnv ? " (clamped by task budget)" : ""
        }`,
    );
  }

  // Issue #1538: Use lightweight frozen override instead of full createNeatConfig()
  // `onTrainingEvent` is a main-thread callback and cannot cross `Worker.postMessage`.
  const { onTrainingEvent: _omitTrainingEvent, ...configSansCallback } = neat
    .config as NeatConfig & { onTrainingEvent?: unknown };
  const discoveryConfig: NeatConfig = Object.freeze({
    ...configSansCallback,
    discoveryRecordTimeOutMinutes: effectiveTimeout,
    // Issue #2432: clamp the analysis ceiling to the slack remaining after
    // recording so record + analysis ≤ caller's wall-clock budget.
    discoveryAnalysisTimeoutMinutes: allocation.analysisMinutes,
    // Issue #2898: pass the absolute hard deadline across the worker boundary so
    // the worker clamps every per-discovery deadline to T+15 regardless of how
    // long the request waited in the queue. The #2432 relative allocation above
    // stays as the phase-split mechanism. Only set when a hard deadline is
    // configured (0 means no `timeoutMinutes`), leaving behaviour unchanged.
    ...(neat.hardDeadlineTS > 0
      ? { discoveryHardDeadlineTS: neat.hardDeadlineTS }
      : {}),
  });

  const taskStartTime = Date.now();
  if (neat.config.verbose) {
    getLogger().info(
      `[Neat] Discovery request sent to worker for ${
        blue(uuid.substring(Math.max(0, uuid.length - 8)))
      }`,
    );
  }

  // Issue #3435: capture the abandon token at schedule time so a late-resolving
  // discovery promise discards its result (rather than re-inflating the complete
  // queue) if the run abandons in-flight work past the hard deadline meanwhile.
  const scheduledEpoch = neat.abandonEpoch;

  const discoveryPromise = w.discover(creature, discoveryConfig);

  const p = discoveryPromise.then((r) => {
    assert(r.discover, "No discovery found");

    // Issue #3435: discard late completions after a hard-deadline abandon before
    // doing any heavy work (building the improved creature) or pushing a large
    // result blob into the complete queue.
    if (neat.isRunAbandonedSince(scheduledEpoch)) {
      return;
    }

    const discoveryDurationMS = Date.now() - taskStartTime;
    neat.lastDiscoveryDurationMS = discoveryDurationMS;

    if (neat.config.verbose) {
      getLogger().info(
        `[Neat] Discovery completed for ${
          blue(uuid.substring(Math.max(0, uuid.length - 8)))
        } after ${(discoveryDurationMS / 1000).toFixed(1)}s`,
      );
    }

    // Issue #1020: Build the improved creature from the original creature.
    const improvedCreature = DiscoverStructure.addHelpfulSynapses(
      uuid,
      creature,
      r.discover.addHelpfulSynapses,
      neat.config.discoveryFailureCacheDir,
    );

    if (improvedCreature) {
      addTag(improvedCreature, "approach", "discovered");
      addTag(improvedCreature, "discoveryID", uuid);

      r.discover.improvedCreature = improvedCreature.exportJSON();

      if (neat.config.verbose) {
        getLogger().info(
          `[Neat] Built improved creature from discovery ${
            blue(uuid.substring(Math.max(0, uuid.length - 8)))
          } with ${r.discover.addHelpfulSynapses?.length ?? 0} synapses added`,
        );
      }
    }

    // Issue #3435: guarded push — discarded (with no map mutation) when the run
    // abandoned this task since it was scheduled.
    neat.recordDiscoveryComplete(uuid, scheduledEpoch, r);
  }).catch((error) => {
    // Issue #3435: a late failure after abandon must not push a stub into the
    // complete queue either.
    if (neat.isRunAbandonedSince(scheduledEpoch)) {
      return;
    }

    getLogger().error(
      `[Neat] Discovery failed for creature ${
        uuid.substring(Math.max(0, uuid.length - 8))
      } after ${((Date.now() - taskStartTime) / 1000).toFixed(1)}s:`,
      error,
    );

    neat.recordDiscoveryComplete(uuid, scheduledEpoch, {
      taskID: 0,
      duration: 0,
      discover: {
        ID: uuid,
      },
    });
  });

  neat.discoveryInProgress.set(uuid, p);
}

/** Earliest positive of the run's wall-clock end and hard deadline (Issue #4207). */
function earliestRunDeadlineTS(
  endTimeTS: number | undefined,
  hardDeadlineTS: number | undefined,
): number | undefined {
  const bounds = [endTimeTS ?? 0, hardDeadlineTS ?? 0].filter((t) => t > 0);
  return bounds.length > 0 ? Math.min(...bounds) : undefined;
}

/**
 * Fine-tunes one training result, backtracked then forward, yielding to the
 * event loop before each sub-step (Issue #4316). The two pairings share one
 * compaction, whose core call runs in a pool worker when one can take it.
 * `source` must be the task's own copy, because the run may dispose a population
 * creature while this is in progress. Sub-steps are reported as
 * `training-fine-tune-…` under whatever phase the run is in, and the run's own
 * operation is published again afterwards.
 * An abandoned run or the run's end time stops them, by the rule of the
 * generation's fine-tune ({@link fineTuneWork}); `cutShort` reports that one
 * of the two stopped a pairing, which keeps the variants it had made.
 */
async function fineTuneTrainingResult(
  neat: Neat,
  source: Creature,
  trainedCreature: Creature,
  scheduledEpoch: number,
): Promise<
  { backtracked: Creature[]; forward: Creature[]; cutShort: boolean }
> {
  const base = fineTuneWork(neat, scheduledEpoch, neat.runNow, "background");
  let cutShort = false;
  const work: EvolutionWork = {
    ...base,
    abandoned: () => {
      const stop = base.abandoned();
      if (stop) cutShort = true;
      return stop;
    },
    report: (operation, subject, progress) =>
      base.report(`training-${operation}`, subject, progress),
  };
  const compactOnce = createCompactOnce(
    source,
    neat.config.feedbackLoop,
    compactOnWorkerPool(neat),
  );
  const tune = (backtrack: boolean) =>
    fineTuneImprovementCooperatively(
      work,
      source,
      trainedCreature,
      neat.config.feedbackLoop,
      1,
      backtrack,
      neat.config.quantumStep,
      compactOnce,
    );
  try {
    const backtracked = await tune(true);
    const forward = await tune(false);
    return { backtracked, forward, cutShort };
  } finally {
    // Name the run's own operation again, so a later stall is billed to it.
    neat.markBackgroundOperation();
  }
}

/**
 * Writes one training trace to the trace store. A failure is logged, not thrown:
 * the trace is diagnostic output and must not reclassify an already queued
 * successful result as a failed training task (Issue #4099). Synchronous,
 * because the result is recorded and the task released before this runs, so
 * nothing waits for it and a run could exit part way through an async write.
 */
function writeTrainingTrace(
  traceStore: string,
  trace: NonNullable<ResponseData["train"]>["trace"],
  trainID: string,
): void {
  try {
    const traceNetwork = Creature.fromJSON(trace);
    CreatureUtil.makeUUID(traceNetwork);
    ensureDirSync(traceStore);
    Deno.writeTextFileSync(
      `${traceStore}/${traceNetwork.uuid}.json`,
      JSON.stringify(traceNetwork.traceJSON(), null, 1),
    );
  } catch (error) {
    getLogger().error(
      `Training trace persistence failed for ${trainID}:`,
      error,
    );
  }
}

/**
 * Schedules training for a creature on a worker.
 *
 * @param captureEnv - Environment lookup for the training-task capture
 *   directory (defaults to `Deno.env`); injected by tests so they never mutate
 *   the shared process environment (Issue #4034).
 * @param now - Clock for the task deadline (defaults to `Date.now`); injected
 *   by tests so they never patch the global clock (Issue #4118).
 */
export function scheduleTraining(
  neat: Neat,
  creature: Creature,
  trainingTimeOutMinutes: number,
  captureEnv?: (name: string) => string | undefined,
  now: () => number = Date.now,
): void {
  const uuid = CreatureUtil.makeUUID(creature);
  if (neat.trainingInProgress.has(uuid)) return;

  // Issue #3166: reject implausibly small training budgets instead of silently
  // dispatching a task that can only "time out" in milliseconds (the GRQ-16 run
  // saw 16–93 ms budgets that trained nothing). The effective budget is the
  // per-task relative timeout clamped by the run's wall-clock end or hard deadline, whichever is earlier; when that
  // is sub-second the run is either misconfigured or already out of time, so
  // skip and flag rather than burn a worker slot on a no-op.
  const nowTS = now();
  const timeoutTS = computeTimeoutTS(
    nowTS,
    trainingTimeOutMinutes,
    earliestRunDeadlineTS(neat.endTimeTS, neat.hardDeadlineTS),
  );
  const budgetMs = computeEffectiveTrainingBudgetMs(nowTS, timeoutTS);
  if (isTrainingBudgetTooSmall(budgetMs)) {
    getLogger().warn(
      `[Neat] Skipping training ${
        blue(uuid.substring(Math.max(0, uuid.length - 8)))
      }: implausibly small budget of ${
        Math.max(0, Math.round(budgetMs))
      }ms (< ${MIN_TRAINING_BUDGET_MS}ms). Likely misconfiguration or the run ` +
        `is out of time; not dispatching a task that can only time out.`,
    );
    return;
  }

  // Issue #3553: a creature is trained at most once per run. This guard was
  // previously gated on the unused `enableRepetitiveTraining` flag, which
  // defaulted to `false` and was never set by any consumer.
  if (neat.alreadyScheduledMap.has(uuid)) return;

  // Issue #2382: bypass training for creatures whose last N attempts all
  // produced a higher error and no usable fine-tune variant. The heavy
  // worker cost of another rollback is wasted on these creatures.
  const tracker = neat.trainingRegressionTracker;
  if (
    tracker.shouldSkip(
      uuid,
      neat.config.skipTrainingAfterConsecutiveRegressions,
    )
  ) {
    recordTrainingSkip(neat, uuid, {
      reason: "creature_regressions",
      threshold: neat.config.skipTrainingAfterConsecutiveRegressions,
      consecutiveNoProgress:
        tracker.entries.get(uuid)?.consecutiveRegressions ?? 0,
      loud: false,
    });
    return;
  }

  // Issue #3779: a per-creature streak almost never trips, because a creature
  // is trained at most once per run (#3553). Gate on the population-wide
  // no-progress streak as well so a doomed population stops dispatching.
  if (
    tracker.shouldSkipPopulation(
      neat.config.skipTrainingAfterPopulationNoProgress,
    )
  ) {
    recordTrainingSkip(neat, uuid, {
      reason: "population_no_progress",
      threshold: neat.config.skipTrainingAfterPopulationNoProgress,
      consecutiveNoProgress: tracker.populationConsecutiveNoProgress,
      // Loud once per probe window: the population-wide gate suppresses
      // training for every creature, so it must never be silent (#3779).
      loud: tracker.skipsSincePopulationProbe === 0,
    });
    return;
  }

  // GRQ #4717: the no-progress streak above cannot separate a doomed
  // population from one whose training has settled into the noise floor — a
  // no-change advances it exactly as a regression does. The regressions-only
  // streak is the stricter signal and is cleared by a no-change, so it gates at
  // a lower threshold without withholding work from a population that is still
  // improving.
  if (
    tracker.shouldSkipPopulationRegressions(
      neat.config.skipTrainingAfterPopulationRegressions,
    )
  ) {
    recordTrainingSkip(neat, uuid, {
      reason: "population_regressions",
      threshold: neat.config.skipTrainingAfterPopulationRegressions,
      consecutiveNoProgress: tracker.populationConsecutiveRegressions,
      loud: tracker.skipsSincePopulationProbe === 0,
    });
    return;
  }

  // Issue #2244: Prefer heavy pool for training tasks.
  // Issue #2329: When heavy pool is saturated and allowPoolBorrowing is
  // enabled, borrow an idle fast worker to reduce idle CPU time.
  const hasHealthyFastAlternative =
    neat.fastWorkerPool !== neat.heavyWorkerPool &&
    neat.fastWorkerPool.hasHealthyWorker();
  let w = neat.heavyWorkerPool.selectWorker("train", hasHealthyFastAlternative);
  let borrowedFromFast = false;
  if (!w && neat.config.allowPoolBorrowing) {
    const idleFastWorkers = neat.fastWorkerPool !== neat.heavyWorkerPool
      ? neat.fastWorkerPool.getIdleWorkers().filter((worker) =>
        !worker.hasDiscoveryInFlight()
      )
      : [];
    if (idleFastWorkers.length > 0) {
      w = idleFastWorkers[0];
      borrowedFromFast = true;
    }
  }
  if (!w) {
    getLogger().warn("[Neat] No workers available for training");
    return;
  }

  // A discovery reservation can defer dispatch. Only mark a creature scheduled
  // once a worker is selected, so it remains eligible when discovery returns.
  neat.alreadyScheduledMap.set(uuid, Date.now());
  if (neat.alreadyScheduledMap.size > 1000) {
    const minuteAgo = Date.now() - 60_000;
    for (const [key, value] of neat.alreadyScheduledMap) {
      if (value < minuteAgo) neat.alreadyScheduledMap.delete(key);
    }
  }

  // Issue #4099: logged whatever `verbose` says, like the terminal lines
  // (`completed`, `failed`, `abandoned`, `discarded`), so a scheduled-vs-terminal
  // count over a log matches in a default run.
  const borrowTag = borrowedFromFast ? " (borrowed from fast pool)" : "";
  getLogger().info(
    `Training ${
      blue(uuid.substring(Math.max(0, uuid.length - 8)))
    } scheduled${borrowTag}`,
  );

  const trainOptions: TrainOptions = {
    traceStore: neat.config.traceStore,
    iterations: SCHEDULED_TRAINING_ITERATIONS,
    targetError: neat.config.targetError,
    trainingSampleRate: neat.config.trainingSampleRate,
    disableRandomSamples: neat.config.disableRandomSamples,
    trainingTimeOutMinutes: trainingTimeOutMinutes,
    // Issue #4118 (builds on #2899): this is the task's own absolute deadline,
    // min(now + task cap, run wall-clock end / hard deadline, whichever
    // is earlier), fixed once at scheduling and handed
    // to the worker unchanged so neither queueing nor worker setup can renew the
    // budget. 0 / absent means no deadline configured.
    hardDeadlineTS: timeoutTS > 0 ? timeoutTS : undefined,
    maximumBiasAdjustmentScale: neat.config.maximumBiasAdjustmentScale,
    maximumWeightAdjustmentScale: neat.config.maximumWeightAdjustmentScale,
    feedbackLoop: neat.config.feedbackLoop,
    // The worker trains with the run's weighted MSE / RMSE, the same cost the
    // scorer ranks the population by.
    outputWeights: neat.config.outputWeights,
  };

  // Issue #3435: capture the abandon token at schedule time so a late-resolving
  // training promise discards its result if the run abandons in-flight work past
  // the hard deadline before it settles.
  const scheduledEpoch = neat.abandonEpoch;

  // GRQ #4489: dispatch through the tracked call so the task id is known —
  // without it the stuck-task watchdog can only forget the task, leaving the
  // request in flight and unsettled for the rest of the run. The creature uuid
  // labels the task so a quarantine of this worker names it (Issue #4095).
  const { taskID, response } = w.trainTracked(creature, trainOptions, uuid);

  // Issue #4524: the task's own copy. A generation that does not carry the
  // creature forward disposes it, which may happen before the worker answers.
  const source = creature.shallowClone();

  // Issue #4022 (GRQ #4490): while the capture is armed, the creature exactly
  // as dispatched is kept on disk until the task settles, so a task that never
  // comes back leaves the one creature that reproduces the hang.
  const captureDir = trainingTaskCaptureDir(captureEnv);
  const capture = captureDir === undefined
    ? Promise.resolve(undefined)
    : writeTrainingTaskCapture(captureDir, uuid, creature.exportJSON());
  /**
   * GRQ #4794: true once this task has been cancelled rather than answered.
   *
   * A cancelled task is the hung set — GRQ #4489 cancels exactly the tasks the
   * stuck-task watchdog gave up on — so its capture is the evidence the
   * capture exists to preserve and must outlive the settle.
   */
  let cancelled = false;

  /** False once this task has been dropped or a later one has replaced it. */
  const isCurrentTask = (): boolean => neat.trainingInProgress.get(uuid) === p;

  const p: Promise<void> = response.then(async (r) => {
    // Issue #3435: discard late completions after a hard-deadline abandon before
    // rebuilding the trained creature, fine-tuning, or writing traces.
    if (neat.isRunAbandonedSince(scheduledEpoch)) {
      return;
    }

    // Issue #3780: honour ResponseData.error / missing train payload instead of
    // calling Creature.fromJSON on a fabricated blank export (input: 0).
    if (isFailedTrainWorkerResponse(r)) {
      recordTrainingTaskFailure(
        neat,
        source,
        uuid,
        scheduledEpoch,
        r.error ??
          new Error(
            r.train
              ? `Training worker returned unusable result (ID=${r.train.ID}, error=${r.train.error})`
              : "Training worker returned no train payload",
          ),
      );
      return;
    }

    assert(r.train, "No train found");

    if (r.train.timedOut === true) {
      getLogger().info(
        `Training ${r.train.ID} stopped by its deadline (best measure: ${
          r.train.bestMeasure ?? "unknown"
        }); the returned weights go through the normal evaluation`,
      );
    }

    // Issue #4119: a native run stopped by its deadline without a full-data
    // measure changed the weights but measured no error (`r.train.error` is
    // only the incumbent's pre-training error, carried so the result stays
    // usable). Scoring, regression tracking and fine-tuning off that figure
    // would hand the changed weights a score they never earned, so they are
    // skipped: the weights queue unscored and the next generation evaluates
    // them through the normal fitness path.
    if (!isUnmeasuredTimeout(r.train)) {
      const errorTx = getTag(source, "error");
      assert(errorTx, "No error tag found");

      let trainingImprovement = true;
      if (isTrainingErrorRegression(r.train.error, parseFloat(errorTx))) {
        getLogger().warn(
          `Training ${
            blue(r.train.ID)
          } caused a higher error of ${r.train.error} from ${errorTx}`,
        );
        trainingImprovement = false;
      }
      const trainedCreature = Creature.fromJSON(r.train.creature);
      trainedCreature.score = calculateScore(
        trainedCreature,
        r.train.error,
        neat.config.costOfGrowth,
      );
      // Issue #4316: the request has been answered, so it is no longer subject
      // to the stuck-task watchdog, which would otherwise abandon it (and its
      // healthy worker) while the fine-tune below yields. A hard-deadline or
      // teardown abandon still takes it. A task already dropped is not fine-tuned:
      // its result would be discarded, and a deadline entry would be left over.
      if (!isCurrentTask()) return;
      neat.trainingTasks.delete(uuid);
      neat.trainingDeadlines.set(uuid, Number.POSITIVE_INFINITY);
      const { backtracked, forward, cutShort } = await fineTuneTrainingResult(
        neat,
        source,
        trainedCreature,
        scheduledEpoch,
      );
      // The run may have abandoned this task while the fine-tune yielded.
      if (neat.isRunAbandonedSince(scheduledEpoch) || !isCurrentTask()) {
        return;
      }

      if (backtracked.length > 0 || forward.length > 0) {
        const untrainedError = getTag(trainedCreature, "untrained-error");
        if (backtracked.length > 0) {
          const backtrackedCreature = exportJSONWithRuntimeIds(backtracked[0]);
          addTag(backtrackedCreature, "trainID", r.train.ID);
          addTag(backtrackedCreature, "trainVariant", "overshot");
          if (untrainedError) {
            addTag(backtrackedCreature, "untrained-error", untrainedError);
          }
          r.train.backtracked = backtrackedCreature;
        }
        if (forward.length > 0) {
          const forwardCreature = exportJSONWithRuntimeIds(forward[0]);
          addTag(forwardCreature, "trainID", r.train.ID);
          addTag(forwardCreature, "trainVariant", "undershot");
          if (untrainedError) {
            addTag(forwardCreature, "untrained-error", untrainedError);
          }
          r.train.forward = forwardCreature;
        }
        // Issue #2382: a fine-tune variant recovered the loss — reset streak.
        neat.trainingRegressionTracker.recordImprovement(uuid);
      } else if (trainingImprovement === false) {
        // Issue #4316: when the run's end time cut the fine-tune short, tuning
        // was never tried in full, so this is not a rollback with no tuning.
        if (!cutShort) {
          getLogger().warn(
            `Training ${
              blue(r.train.ID)
            } caused a higher error of ${r.train.error} from ${errorTx} and no tuning`,
          );
          // Issue #2382: rollback with no fine-tune — count as a regression.
          neat.trainingRegressionTracker.recordRegression(uuid);
        }
      } else if (
        isTrainingErrorMaterialImprovement(r.train.error, parseFloat(errorTx))
      ) {
        // Training lowered the error and no fine-tune was needed.
        neat.trainingRegressionTracker.recordImprovement(uuid);
      } else {
        // Issue #3779: the error moved by less than the noise floor (the `🫥`
        // outcome). A wasted heavy slot is not an improvement, so it must not
        // clear the no-progress streaks.
        neat.trainingRegressionTracker.recordNoChange(uuid);
      }
    }

    // Issue #3435: guarded push — discarded (with no map mutation) when the run
    // abandoned this task since it was scheduled.
    neat.recordTrainingComplete(uuid, scheduledEpoch, r);

    if (neat.config.traceStore && r.train.trace) {
      writeTrainingTrace(neat.config.traceStore, r.train.trace, r.train.ID);
    }
  }).catch((error) => {
    // GRQ #4794: the request was given up on, not answered.
    if (error instanceof WorkerTaskCancelledError) cancelled = true;
    // Issue #3435: a late failure after abandon must not push a stub (or
    // serialise the creature) into the complete queue.
    if (neat.isRunAbandonedSince(scheduledEpoch)) {
      return;
    }

    recordTrainingTaskFailure(neat, source, uuid, scheduledEpoch, error);
  }).finally(() => {
    source.dispose();
    // GRQ #4489: the handle is only useful while the request is in flight.
    // Guard on the task id so a later task for the same creature is not
    // dropped by an earlier one settling.
    if (neat.trainingTasks.get(uuid)?.taskID === taskID) {
      neat.trainingTasks.delete(uuid);
    }
    // Issue #4022: the task answered, so its capture is no longer evidence of
    // a hang and is removed.
    //
    // GRQ #4794: a CANCELLED task did not answer. The stuck-task watchdog
    // cancels precisely the tasks it abandoned (GRQ #4489), so removing the
    // capture here would delete the one creature that reproduces the hang —
    // the whole point of the capture — and leave the reader with the
    // `captured=0 atSchedule=0` silence this was written to end.
    if (cancelled) return;
    capture.then((path) =>
      path === undefined ? undefined : removeTrainingTaskCapture(path)
    );
  });

  neat.trainingTasks.set(uuid, { worker: w, taskID });
  neat.trainingInProgress.set(uuid, p);
  // Issue #3053: record this task's absolute per-task wall-clock deadline so the
  // incremental stuck-task watchdog can abandon it promptly if its worker
  // promise never settles. Issue #4118: the watchdog records the SAME deadline
  // the worker was handed, never recomputed after dispatch.
  neat.trainingDeadlines.set(uuid, timeoutTS);
}

/**
 * Issue #1150: Log a summary of the discovery replay result.
 */
export function logReplaySummary(
  config: NeatConfig,
  result: DiscoveryReplayDirResult,
): void {
  const totalEvaluated = result.evaluatedSingles + result.evaluatedCombos;

  // Build the summary parts
  const parts: string[] = [];
  parts.push(`evaluated: ${totalEvaluated}`);
  if (result.evaluatedSingles > 0) {
    parts.push(`singles: ${result.evaluatedSingles}`);
  }
  if (result.evaluatedCombos > 0) {
    parts.push(`combos: ${result.evaluatedCombos}`);
  }
  if (result.pruned > 0) {
    parts.push(`pruned: ${result.pruned}`);
  }
  if (result.skippedAlreadyApplied > 0) {
    parts.push(`already-applied: ${result.skippedAlreadyApplied}`);
  }
  if (result.skippedNotApplicable > 0) {
    parts.push(`not-applicable: ${result.skippedNotApplicable}`);
  }
  if (result.timedOut) {
    parts.push("(timed out)");
  }

  // Log outcome
  if (result.improvement) {
    const changeType = result.improvement.changeType ?? "unknown";
    const scoreDelta = result.improvement.scoreDelta?.toFixed(6) ?? "N/A";
    getLogger().info(
      `[Neat] Discovery replay: ${
        blue(changeType)
      } improved score by ${scoreDelta} (${parts.join(", ")})`,
    );
  } else {
    getLogger().info(
      `[Neat] Discovery replay: no improvement found (${parts.join(", ")})`,
    );
  }

  // In verbose mode, log details of successful single candidates
  if (config.verbose && result.evaluations) {
    const successfulCandidates = result.evaluations.filter(
      (e) => e.improved && e.kind !== "original",
    );
    if (successfulCandidates.length > 0) {
      getLogger().info("[Neat] Successful replay candidates:");
      for (const candidate of successfulCandidates) {
        const kind = candidate.kind === "combo" ? "combo" : "single";
        const changeType = candidate.changeType ?? "unknown";
        const description = candidate.description ?? candidate.key ?? "";
        const scoreDelta = candidate.scoreDelta?.toFixed(6) ?? "N/A";
        getLogger().info(
          `  - [${kind}] ${blue(changeType)}: ${description} (+${scoreDelta})`,
        );
      }
    }
  }
}
