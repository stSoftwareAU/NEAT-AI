/**
 * Drives `trainDir` through `libneat_ai` (Issues #3741, #4241, #4620).
 *
 * Rust is the only trainer behind `trainDir`, and it is in NEAT-AI's own
 * library. A request it cannot honour throws a {@link RustTrainDirError} that
 * names the reason before any work starts.
 *
 * Rust runs the training and says how its result is to be finalised. What stays
 * here are the checks of removed options and output weights, and the finalising
 * itself, which works on the live creature.
 *
 * Each run writes the `[training-backend]` and `[training-phase]` lines that
 * `TrainDirBackendReport.ts` describes. A pooled worker relays them to the
 * parent's logger.
 */

import { resolve } from "@std/path";
import { blue } from "@std/fmt/colors";
import type { CostInterface } from "@costs/CostInterface.ts";
import {
  assertOutputWeightsMatchOutputs,
  validateOutputWeights,
} from "@costs/OutputWeights.ts";
import type { Creature } from "@creature";
import { refuseRemovedOptions } from "@propagate/BackPropagation.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { getLogger } from "@utils/Logger.ts";
import { getTag } from "@stsoftware/tags/mod";
import {
  overdueTraining,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import {
  finaliseDeadlineStopped,
  finaliseTraining,
  returnInputCreature,
} from "@architecture/training/TrainingTeardown.ts";
import type { TrainingSetupState } from "@architecture/training/TrainingSetup.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import {
  trainingCheck,
  trainingExpired,
  type TrainingRun,
  trainingRun,
  trainingRunAsync,
  type TrainingRunInput,
} from "@architecture/training/RustTrainingPolicy.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import {
  msFromDeadline,
  reportTrainDirBackend,
  reportTrainDirPhase,
} from "@architecture/training/TrainDirBackendReport.ts";

/** A numeric environment override; unset, blank or not allowed is absent. */
function readEnvNumber(key: string): number | undefined {
  try {
    const raw = Deno.env.get(key);
    return raw === undefined || raw.trim() === "" ? undefined : Number(raw);
  } catch {
    return undefined;
  }
}

/**
 * Throws a `REMOVED_OPTION` `ConfigurationError` for an option NEAT-AI no
 * longer has, then a {@link RustTrainDirError} when the Rust trainer cannot run
 * this request. Call it before setting the run up, so a refused request leaves
 * the creature untouched.
 */
export function assertRustTrainDirReady(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): void {
  refuseRemovedOptions(options);
  // An expired `hardDeadlineTS` is no reason to refuse: a run already out of time
  // returns on the normal result path (Issue #4241).
  const refusal = trainingCheck(
    cost.getName(),
    creature.forwardOnly === true,
    options,
  );
  if (refusal !== undefined) {
    throw new RustTrainDirError(
      `trainDir runs only on the Rust trainer, which cannot take this ` +
        `request: ${refusal.message}.`,
      refusal.reason,
    );
  }
  const outputWeights = validateOutputWeights(
    options.outputWeights,
    cost.getName(),
  );
  assertOutputWeightsMatchOutputs(outputWeights, creature.output);
}

// Isolated clock seam for deterministic finalisation-window tests.
let finalisationNow: () => number = Date.now;
export function __setFinalisationNowForTests(now?: () => number): void {
  finalisationNow = now ?? Date.now;
}

function reportPhase(
  setup: TrainingSetupState,
  phase: "native-returned" | "finalised",
  timedOut: boolean,
): void {
  reportTrainDirPhase(setup.ID, {
    phase,
    timedOut,
    msFromDeadline: msFromDeadline(setup.timeoutTS, finalisationNow()),
  });
}

/** Gives `creature` what it learnt and finalises it as the outcome says. */
export function packageTrainingResult(
  creature: Creature,
  setup: TrainingSetupState,
  { outcome, creature: best }: TrainingRun,
): TrainingResult {
  const { iteration, timedOut, bestMeasure, finalisation, note } = outcome;
  reportPhase(setup, "native-returned", timedOut);
  // Without one, the live creature already is the one to keep.
  if (best) creature.loadFrom(best, false, "training:rustTrainDir");
  if (note !== undefined) {
    getLogger().info(`Training ${blue(setup.ID)} ${note}`);
  }

  const bestError = outcome.error ?? Number.NaN;
  const finalise = (): TrainingResult => {
    if (finalisation === "input") {
      return returnInputCreature(creature, setup.syntheticKeys, {
        ID: setup.ID,
        iteration,
        error: bestError,
      });
    }
    const loop: TrainingLoopResult = {
      iteration,
      bestError,
      // The Rust trainer accumulates the trace; the TypeScript state stays empty.
      bestTraceJSON: outcome.trace ?? creature.traceJSON(),
    };
    // Issue #4394: a run already past its deadline runs none of the unbounded
    // synchronous finalisation stages.
    return finalisation === "stopped"
      ? finaliseDeadlineStopped(
        creature,
        loop,
        setup.backPropConfig.plankConstant,
        setup.syntheticKeys,
        setup.ID,
      )
      : finaliseTraining(
        creature,
        loop,
        setup.backPropConfig,
        setup.feedbackLoop,
        setup.syntheticKeys,
        setup.ID,
        // Issue #4489: the deadline itself, without the watchdog grace.
        () => trainingExpired(finalisationNow(), setup.timeoutTS),
      );
  };
  const finalised = finalise();

  if (timedOut && overdueTraining([setup.timeoutTS], finalisationNow())[0]) {
    getLogger().warn(
      `Training ${
        blue(setup.ID)
      } native adapter finalisation settled after the watchdog window (deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s); diagnostic only, the result is unchanged.`,
    );
  }

  reportPhase(setup, "finalised", timedOut);
  return { ...finalised, timedOut, bestMeasure };
}

/** What to train and how; it also writes the backend line. */
function planTraining(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): [CreatureExport, TrainingRunInput] {
  const config = setup.backPropConfig;
  const input: TrainingRunInput = {
    records,
    settings: {
      iterations: setup.iterations,
      targetError: setup.targetError,
      trainingSampleRate: setup.trainingSampleRate,
      timeoutTS: setup.timeoutTS,
    },
    config: {
      disableRandomSamples: config.disableRandomSamples,
      learningRate: config.learningRate,
      learningRateStrategy: config.learningRateStrategy,
      learningRateDecay: config.learningRateDecay,
      normaliseGradients: config.normaliseGradients,
      maximumBiasAdjustmentScale: config.maximumBiasAdjustmentScale,
      maximumWeightAdjustmentScale: config.maximumWeightAdjustmentScale,
    },
    trainingData: resolve(Deno.cwd(), dataDir),
    traceStore: options.traceStore,
    cost: cost.getName(),
    trainer: options.trainer,
    outputWeights: options.outputWeights,
    drawnSeed: crypto.getRandomValues(new Uint32Array(1))[0],
    seedOverride: readEnvNumber("NEAT_AI_BACKPROP_SEED"),
    stepScaleOverride: readEnvNumber("NEAT_AI_BACKPROP_STEP_SCALE"),
    errorTag: getTag(creature, "error") ?? undefined,
    untrainedErrorTag: getTag(creature, "untrained-error") ?? undefined,
  };
  reportTrainDirBackend(setup.ID, setup.timeoutTS > 0);
  return [creature.exportJSON(), input];
}

/**
 * Run the Rust trainer and package a TypeScript {@link TrainingResult}.
 * The caller checks the request first with {@link assertRustTrainDirReady}.
 */
export function runRustTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): TrainingResult {
  const run = trainingRun(
    ...planTraining(creature, dataDir, options, setup, cost, records),
  );
  return packageTrainingResult(creature, setup, run);
}

/**
 * Async twin of {@link runRustTrainDir} for the worker path (Issue #4126): the
 * training is awaited, so the thread is not blocked inside it.
 */
export async function runRustTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): Promise<TrainingResult> {
  const run = await trainingRunAsync(
    ...planTraining(creature, dataDir, options, setup, cost, records),
  );
  return packageTrainingResult(creature, setup, run);
}
