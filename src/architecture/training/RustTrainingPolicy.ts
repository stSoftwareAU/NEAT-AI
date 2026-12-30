/**
 * RustTrainingPolicy.ts — The `training.*` calls into `libneat_ai` (Issue
 * #4489).
 *
 * Rust owns the training policy (`neat-ai/src`). This module is the wire shape
 * of each call and nothing else. There is no TypeScript fallback.
 *
 * JSON has no `undefined`, `NaN` or `Infinity`: an undefined field is dropped,
 * and a non-finite number arrives as `null`, which Rust reads as absent.
 * `trainingSettings` is the one call that refuses an infinite `iterations`
 * (`NOT_FINITE`) rather than send it.
 */

import type { TrainOptions } from "@config/TrainOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DatasetError } from "@errors/DatasetError.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import {
  callNeatAi,
  callNeatAiAbout,
  callNeatAiForCreatures,
} from "@utils/NeatAiLibrary.ts";

/**
 * What `ask` answers.
 *
 * @throws RustTrainDirError `LIBRARY_MISSING` when the `libneat_ai` that was
 *   found has no such call, as it is older than this package. Only the calls
 *   that a training starts with need this.
 */
function fromMatchingLibrary<Answer>(ask: () => Answer): Answer {
  try {
    return ask();
  } catch (error) {
    if (
      !(error instanceof TopologyError) ||
      !error.message.includes("there is no call named")
    ) throw error;
    throw new RustTrainDirError(
      `Training runs inside libneat_ai, but the one that was found cannot ` +
        `train, so it is older than this package. Install the matching one ` +
        `with \`./scripts/runlib.sh\` in the NEAT-AI repository, or point ` +
        `NEAT_AI_LIB_PATH at it. The call failed with: "${error.message}".`,
      "LIBRARY_MISSING",
    );
  }
}

/**
 * `training.dataset` found the dataset missing: the directory, or a `.bin` file
 * that vanished from it between listing and sizing.
 */
export type DatasetMissing =
  | { missing: "directory" }
  | { missing: "file"; path: string };

/**
 * `training.dataset`: what a data directory holds, or what is missing from it.
 * A folder or file that is there but cannot be read is `UNREADABLE`.
 */
export function trainingDataset(
  dataDir: string,
  recordBytes: number,
  disableRandomSamples?: boolean,
): { files: number; records: number; draws: number } | DatasetMissing {
  return fromMatchingLibrary(() =>
    callNeatAi(
      "training.dataset",
      { dataDir, recordBytes, disableRandomSamples },
      (message, path) =>
        new DatasetError(
          `training data could not be read: ${message}`,
          "UNREADABLE",
          path,
        ),
    )
  );
}

/** Why the Rust trainer cannot take a request, with its typed reason. */
export interface TrainingRefusal {
  reason: RustTrainDirErrorReason;
  message: string;
}

/**
 * `training.check`: the first thing that the Rust trainer cannot honour in a
 * run with this `cost` and these `options`.
 */
export function trainingCheck(
  cost: string,
  forwardOnly: boolean,
  options: TrainOptions,
): TrainingRefusal | undefined {
  const {
    dropoutRate,
    gradientOrthogonalisation,
    feedbackLoop,
    sparseRatio,
    trainer,
  } = options;
  const { refusal } = fromMatchingLibrary(() =>
    callNeatAi<{ refusal: TrainingRefusal | null }>("training.check", {
      cost,
      trainer,
      forwardOnly,
      options: {
        dropoutRate,
        gradientOrthogonalisation,
        feedbackLoop,
        sparseRatio,
      },
    })
  );
  return refusal ?? undefined;
}

/** `training.expired`: whether a run is out of time at `now`. */
export function trainingExpired(now: number, timeoutTS: number): boolean {
  return callNeatAi<{ expired: boolean }>("training.expired", {
    now,
    timeoutTS,
  }).expired;
}

/** The resolved settings of a run. */
export interface TrainingSettings {
  iterations: number;
  targetError: number;
  trainingSampleRate: number;
  timeoutTS: number;
}

/**
 * `training.settings`: the options with their defaults and limits applied.
 *
 * @throws {ConfigurationError} `NOT_FINITE` when `iterations` is infinite.
 */
export function trainingSettings(
  now: number,
  options: TrainOptions,
): TrainingSettings & { syntheticSynapses: boolean; feedbackLoop: boolean } {
  const {
    iterations,
    targetError,
    trainingSampleRate,
    trainingTimeOutMinutes,
    hardDeadlineTS,
    syntheticSynapses,
    feedbackLoop,
  } = options;
  // JSON would send Infinity as absent, which means the default.
  if (iterations !== undefined && Math.abs(iterations) === Infinity) {
    throw new ConfigurationError(
      `iterations must be a finite number, not ${iterations}`,
      "NOT_FINITE",
    );
  }
  return callNeatAi<
    TrainingSettings & { syntheticSynapses: boolean; feedbackLoop: boolean }
  >("training.settings", {
    now,
    options: {
      iterations,
      targetError,
      trainingSampleRate,
      trainingTimeOutMinutes,
      hardDeadlineTS,
      syntheticSynapses,
      feedbackLoop,
    },
  });
}

/** What a training run is made from, besides the creature. */
export interface TrainingRunInput {
  records: number;
  settings: TrainingSettings;
  config: Pick<
    BackPropagationArguments,
    | "disableRandomSamples"
    | "learningRate"
    | "learningRateStrategy"
    | "learningRateDecay"
    | "normaliseGradients"
    | "maximumBiasAdjustmentScale"
    | "maximumWeightAdjustmentScale"
  >;
  trainingData: string;
  traceStore?: string;
  cost: string;
  trainer?: string;
  outputWeights?: readonly number[];
  drawnSeed: number;
  seedOverride?: number;
  stepScaleOverride?: number;
  errorTag?: string;
  untrainedErrorTag?: string;
}

/** What came of a training run, and how it is to be finalised. */
export interface TrainingOutcome {
  iteration: number;
  /** `null` when no error is known; JSON has no `NaN`. */
  error: number | null;
  timedOut: boolean;
  bestMeasure: NonNullable<TrainingResult["bestMeasure"]>;
  finalisation: "input" | "stopped" | "full";
  note?: string;
  /** The best epoch's trace, when the run was given a `traceStore`. */
  trace?: CreatureTrace;
}

/** A run that is over. */
export interface TrainingRun {
  outcome: TrainingOutcome;
  /** The best creature found; with `input`, the one given is kept instead. */
  creature?: CreatureExport;
}

/** `training.run`: trains `creature` and returns once that is done. */
export function trainingRun(
  creature: CreatureExport,
  input: TrainingRunInput,
): TrainingRun {
  return trained(callNeatAiAbout("training.run", creature, { ...input }));
}

/** The longest that a run which is over waits to be noticed, in milliseconds. */
const LONGEST_PAUSE = 50;

/**
 * `training.start` and `training.take`: the same as {@link trainingRun} while
 * this thread goes on.
 *
 * Rust trains on a thread of its own, with memory of its own. So a worker can be
 * ended in the middle of a run, and the process can exit.
 */
export async function trainingRunAsync(
  creature: CreatureExport,
  input: TrainingRunInput,
): Promise<TrainingRun> {
  const { answer: { run } } = callNeatAiAbout<{ run: number }>(
    "training.start",
    creature,
    { ...input },
  );
  for (let pause = 1;; pause = Math.min(pause * 2, LONGEST_PAUSE)) {
    // deno-lint-ignore no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, pause));
    const taken = callNeatAiForCreatures<
      TrainingOutcome & { running?: boolean }
    >("training.take", { run });
    if (!taken.answer.running) return trained(taken);
  }
}

function trained(
  { answer, creatures }: {
    answer: TrainingOutcome;
    creatures: Iterable<CreatureExport>;
  },
): TrainingRun {
  const [creature] = creatures;
  return { outcome: answer, creature };
}

/**
 * `training.alignTrace`: which rows of `trace` the creature still has, and the
 * creature row each one matches. Only the names of the rows cross the boundary.
 */
export function trainingAlignTrace(
  creature: CreatureExport,
  trace: CreatureExport | CreatureTrace,
): {
  neurons: { row: number; creatureRow: number }[];
  synapses: { row: number; creatureRow: number; untyped: boolean }[];
} {
  const rows = ({ neurons, synapses }: CreatureExport | CreatureTrace) => ({
    neurons: neurons.map((n) => n.uuid ?? null),
    synapses: synapses.map(({ fromUUID, toUUID, type }) => ({
      fromUUID,
      toUUID,
      type,
    })),
  });
  return callNeatAi("training.alignTrace", {
    creature: rows(creature),
    trace: rows(trace),
  });
}

/** Stages executed by the live-creature adapter, in Rust's order. */
export type FinalisationStage =
  | "start"
  | "prune"
  | "exactZero"
  | "compactUnused"
  | "compactVariants"
  | "validate";

/** Rust selects the next stage, including whether there is time to start it. */
export function trainingFinalisationStep(
  after: FinalisationStage,
  expired: boolean,
  synthetic: boolean,
  compact: boolean,
  refused: boolean,
  compactWasAged: boolean,
): { next: FinalisationStage | "stopped" | "finish"; ageCompact: boolean } {
  return callNeatAi("training.finalisationStep", {
    after,
    expired,
    synthetic,
    compact,
    refused,
    compactWasAged,
  });
}

/** Core owns the tag arithmetic; the adapter applies edits to live objects. */
export function trainingGrace(tags: (string | null)[]): {
  remaining: number[];
  aged: ({ action: "keep" | "remove" } | { action: "set"; value: string })[];
} {
  return callNeatAi("training.grace", { tags });
}

/** Select a single compacted lineage, retaining the safe floor on ties. */
export function trainingCompactChoice(input: {
  safe?: string;
  aggressive?: string;
  safeScore?: number;
  aggressiveScore?: number;
}): "safe" | "aggressive" | "none" {
  return callNeatAi<{ choice: "safe" | "aggressive" | "none" }>(
    "training.compactChoice",
    input,
  ).choice;
}
