/**
 * Drive `trainDir` through `libneat_ai_backpropagation` over Deno FFI
 * (Issues #3741, #3765, #4119, #4241).
 *
 * Rust is the only trainer behind `trainDir` (Issue #4241). There is no
 * TypeScript / WASM training loop behind it, no CLI-spawn fallback and no
 * switch that turns Rust off. A request the Rust trainer cannot honour (see
 * {@link rustTrainDirUnsupportedReason}) throws a {@link RustTrainDirError}
 * that names the reason before any work starts, and a library that cannot be
 * resolved or opened throws one that names the fix.
 *
 * `trainingSampleRate` maps to `maxRecords` (seeded random sample unless
 * `disableRandomSamples`). `traceStore` is forwarded to the ABI.
 *
 * `trainer: "ordinary"` selects the ordinary trainer through variational v1.
 * An unsupported explicit request is refused before setup; unset omits the
 * wire field so the library retains mode selection.
 *
 * Output weights: `outputWeights` goes to the trainer as the request's
 * `outputWeights` only when the library advertises the output-weights
 * capability for the cost; otherwise the request is refused with reason
 * `OUTPUT_WEIGHTS` rather than trained unweighted. Unset, the field is omitted.
 *
 * Frozen (Issue #4240): a creature with a frozen neuron or synapse trains as
 * any other; the trainer leaves the frozen bias and weight bit-identical and
 * keeps the marks. A library older than {@link FROZEN_MIN_VERSION} would move
 * them, so with one loaded such a creature is refused with reason `FROZEN`.
 *
 * Deadline (Issue #4119): the run's one absolute timeout, `setup.timeoutTS`,
 * goes to the trainer as `deadlineEpochMs` only when the library advertises
 * the deadline capability. A capable trainer's response is the whole summary.
 * A timed-out run returns on the normal result path, without the unbounded
 * finalisation stages (Issue #4394). A legacy library never receives the
 * deadline, and a run with a deadline on one logs a warning once per library.
 *
 * Backend report (Issue #4146): each native train writes one
 * `[training-backend]` line before invoking native training (see
 * `TrainDirBackendReport.ts`). The once-per-library `[NEAT-AI] trainDir using
 * ...` line and the legacy-deadline warning go through the same reporter, so a
 * pooled worker relays them to the parent's logger.
 */

import { join, resolve } from "@std/path";
import { blue } from "@std/fmt/colors";
import type { CostInterface } from "@costs/CostInterface.ts";
import { MSE } from "@costs/MSE.ts";
import {
  assertOutputWeightsMatchOutputs,
  validateOutputWeights,
} from "@costs/OutputWeights.ts";
import type { Creature } from "@creature";
import { refuseRemovedOptions } from "@propagate/BackPropagation.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import { getLogger } from "@utils/Logger.ts";
import { getTag } from "@stsoftware/tags/mod";
import { TRAINING_TASK_WATCHDOG_GRACE_MS } from "@neat/PerTaskTrainingTimeout.ts";
import {
  finaliseDeadlineStopped,
  finaliseTraining,
  returnInputCreature,
} from "@architecture/training/TrainingTeardown.ts";
import type { TrainingSetupState } from "@architecture/training/TrainingSetup.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { msFromDeadline } from "@architecture/training/TrainDirBackendReport.ts";
import { readDatasetDirEntriesSync } from "@architecture/DatasetIO.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";
import {
  closeNativeBackpropLibrary,
  findNativeBackpropLibrary,
  FROZEN_MIN_VERSION,
  isNativeBackpropAvailable,
  isNativeTrainCost,
  nativeBackpropCostCapability,
  nativeBackpropDeadlineCapability,
  nativeBackpropFrozenCapability,
  type NativeBackpropMeasure,
  nativeBackpropOutputWeightsCapability,
  nativeBackpropTargetErrorCapability,
  nativeBackpropTrain,
  nativeBackpropTrainAsync,
  type NativeBackpropTrainRequest,
  type NativeBackpropTrainResponse,
  nativeBackpropVariationalCapability,
  type NativeTrainCost,
  unsupportedTrainCostMessage,
} from "@architecture/training/NativeBackpropLibrary.ts";
import {
  reportTrainDirBackend,
  reportTrainDirMessage,
  reportTrainDirPhase,
} from "@architecture/training/TrainDirBackendReport.ts";

/**
 * What a deadline-capable trainer reported beyond the MSE figures (Issue
 * #4119). Legacy summaries leave it unset.
 */
interface NativeRunDetail {
  bestMeasure: NativeBackpropMeasure;
  /** Phase the run stopped in; `undefined` when it did not time out. */
  phase: string | undefined;
  /** `false` when the run did not time out. */
  weightsChanged: boolean;
}

/** Derived from `journal.jsonl` epoch lines (`TrainEpochRecord`). */
interface TrainSummary {
  baselineMse: number;
  bestMse: number;
  acceptedEpochs: number;
  completedEpochs: number;
  timedOut: boolean;
  native?: NativeRunDetail;
}

interface TrainJournalLine {
  kind?: string;
  epoch?: number;
  beforeMse?: number;
  afterMse?: number;
  accepted?: boolean;
}

function summariseTrainJournal(journalPath: string): TrainSummary {
  const lines = Deno.readTextFileSync(journalPath).split("\n");
  let baselineMse = Number.NaN;
  let bestMse = Number.POSITIVE_INFINITY;
  let acceptedEpochs = 0;
  let completedEpochs = 0;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const rec = JSON.parse(line) as TrainJournalLine;
    if (rec.kind !== "epoch") continue;
    completedEpochs = Math.max(completedEpochs, rec.epoch ?? 0);
    if (!Number.isFinite(baselineMse) && Number.isFinite(rec.beforeMse)) {
      baselineMse = rec.beforeMse as number;
    }
    if (rec.accepted === true && Number.isFinite(rec.afterMse)) {
      acceptedEpochs++;
      bestMse = Math.min(bestMse, rec.afterMse as number);
    }
  }
  if (!Number.isFinite(bestMse)) {
    bestMse = baselineMse;
  }
  return {
    baselineMse,
    bestMse,
    acceptedEpochs,
    completedEpochs,
    timedOut: false,
  };
}

function readEnvString(key: string): string | undefined {
  try {
    const v = Deno.env.get(key);
    if (v === undefined || v.trim() === "") return undefined;
    return v;
  } catch {
    return undefined;
  }
}

function toAbiStrategy(
  strategy: TrainingSetupState["backPropConfig"]["learningRateStrategy"],
): NativeBackpropTrainRequest["learningRateStrategy"] {
  return strategy === "warm_restart" ? "warmRestart" : strategy;
}

let loggedTrainDirBackend: string | undefined;

function stepScale(): number {
  const raw = readEnvString("NEAT_AI_BACKPROP_STEP_SCALE");
  if (raw === undefined) return 0.01;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1) : 0.01;
}

/**
 * Seed for sparse selection and record sampling. Override with
 * `NEAT_AI_BACKPROP_SEED`.
 */
function resolveTrainSeed(disableRandomSamples: boolean): number {
  const raw = readEnvString("NEAT_AI_BACKPROP_SEED");
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  if (disableRandomSamples) return 1;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] >>> 0;
}

/** Count little-endian f32 records in a `trainDir` dataset. */
function countDatasetRecords(
  dataDir: string,
  bytesPerRecord: number,
): number {
  if (bytesPerRecord <= 0) return 0;
  let total = 0;
  for (const entry of readDatasetDirEntriesSync(dataDir)) {
    if (!entry.isFile || !entry.name.endsWith(".bin")) continue;
    const size = Deno.statSync(join(dataDir, entry.name)).size;
    total += Math.floor(size / bytesPerRecord);
  }
  return total;
}

/** Why the Rust trainer cannot take a request, with its typed reason. */
export interface RustTrainDirUnsupported {
  reason: RustTrainDirErrorReason;
  message: string;
}

/**
 * Why the Rust trainer cannot take this `trainDir` request, or `undefined`
 * when it can (Issue #4241). Each of these used to divert the request to the
 * TypeScript / WASM loop without a word; each is now an error.
 *
 * Reads the options themselves rather than the training setup, so it can run
 * before setup touches the creature (synthetic synapses) or exports it.
 */
export function rustTrainDirUnsupportedReason(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): RustTrainDirUnsupported | undefined {
  // An expired `hardDeadlineTS` is not a reason: it reaches the trainer as
  // `deadlineEpochMs`, and a run already out of time returns on the normal
  // result path rather than as a worker error (Issue #4241).
  const costMessage = unsupportedTrainCostMessage(cost.getName());
  if (costMessage !== undefined) {
    return { reason: "COST", message: costMessage };
  }
  if ((options.dropoutRate ?? 0) > 0) {
    return {
      reason: "DROPOUT",
      message: `dropout (dropoutRate ${options.dropoutRate}) is not supported`,
    };
  }
  if (options.gradientOrthogonalisation === "muon") {
    return {
      reason: "MUON",
      message: "Muon gradient orthogonalisation is not supported",
    };
  }
  if (creature.forwardOnly !== true) {
    return {
      reason: "RECURRENT",
      message: "a recurrent creature (forwardOnly !== true) is not supported",
    };
  }
  if (options.feedbackLoop === true) {
    return {
      reason: "FEEDBACK_LOOP",
      message: "feedbackLoop is not supported",
    };
  }
  // The Rust trainer updates every neuron; a smaller ratio would be ignored.
  if (options.sparseRatio !== undefined && options.sparseRatio < 1) {
    return {
      reason: "SPARSE",
      message: `sparse training (sparseRatio ${options.sparseRatio}) is not ` +
        "supported; the Rust trainer updates every neuron",
    };
  }
  return undefined;
}

/**
 * Throws a `REMOVED_OPTION` `ConfigurationError` for an option NEAT-AI no
 * longer has, then a {@link RustTrainDirError} when the Rust trainer cannot run
 * this request: first an unsupported option, named; then a missing library, with
 * the fix. Call it before setting the run up, so a refused request leaves the
 * creature untouched.
 */
export function assertRustTrainDirReady(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): void {
  refuseRemovedOptions(options);
  const unsupported = rustTrainDirUnsupportedReason(creature, options, cost);
  if (unsupported !== undefined) {
    throw new RustTrainDirError(
      `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
        `which cannot take this request: ${unsupported.message}.`,
      unsupported.reason,
    );
  }
  const outputWeights = validateOutputWeights(
    options.outputWeights,
    cost.getName(),
  );
  assertOutputWeightsMatchOutputs(outputWeights, creature.output);
  assertNativeLibraryAvailable();
  assertLibraryKeepsFrozen(creature);
  assertLibraryTakesCost(cost);
  if (
    options.trainer !== undefined &&
    (options.trainer !== "ordinary" ||
      !nativeBackpropVariationalCapability().includes("ordinary"))
  ) {
    throw new RustTrainDirError(
      "trainDir trainer must be ordinary and requires the variational capability listing ordinary; update NEAT-AI-Backpropagation.",
      "VARIATIONAL",
    );
  }
  assertLibraryTakesOutputWeights(outputWeights, cost);
}

/**
 * Output weights need a library that advertises them for the cost; any other
 * library would train unweighted, so the request is refused instead.
 */
function assertLibraryTakesOutputWeights(
  outputWeights: readonly number[] | undefined,
  cost: CostInterface,
): void {
  if (outputWeights === undefined) return;
  const name = cost.getName();
  const capability = nativeBackpropOutputWeightsCapability();
  if (capability?.costs.includes(name)) return;
  const advertised = capability === undefined
    ? "it advertises no outputWeights capability"
    : `it weights only ${capability.costs.join(", ") || "no cost"}`;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library cannot apply outputWeights with cost ${name} ` +
      `(${advertised}). Update NEAT-AI-Backpropagation to a release with the ` +
      "outputWeights capability.",
    "OUTPUT_WEIGHTS",
  );
}

/**
 * A creature with a frozen neuron or synapse needs a library that leaves the
 * frozen values in place (Issue #4240); an older library would move them.
 */
function assertLibraryKeepsFrozen(creature: Creature): void {
  const part = creature.neurons.some((neuron) => neuron.frozen)
    ? "neuron"
    : creature.synapses.some((synapse) => synapse.frozen)
    ? "synapse"
    : undefined;
  if (part === undefined || nativeBackpropFrozenCapability()) return;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library would move the values of a frozen ${part}. ` +
      `Update NEAT-AI-Backpropagation to ${FROZEN_MIN_VERSION} or later.`,
    "FROZEN",
  );
}

/**
 * A cost other than MSE needs a library that advertises it (Issue #4241); an
 * older library measures MSE only and must not be sent `cost`.
 */
function assertLibraryTakesCost(cost: CostInterface): void {
  const name = cost.getName();
  if (name === MSE.NAME) return;
  const advertised = nativeBackpropCostCapability();
  if (advertised.includes(name)) return;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library cannot measure cost ${name} (it advertises ${
        advertised.length === 0 ? "no cost capability" : advertised.join(", ")
      }). Update NEAT-AI-Backpropagation to a release with the cost capability.`,
    "COST",
  );
}

/**
 * Throws a {@link RustTrainDirError} naming the fix when
 * `libneat_ai_backpropagation` cannot be resolved or opened.
 */
function assertNativeLibraryAvailable(): void {
  if (isNativeBackpropAvailable()) return;
  throw new RustTrainDirError(
    "trainDir requires libneat_ai_backpropagation, which was not found or " +
      "failed to load. Build it with `cargo build --release -p " +
      "neat_ai_backpropagation` in NEAT-AI-Backpropagation and point " +
      "NEAT_AI_BACKPROP_LIB_PATH at the library (or its directory), or put " +
      "it in ~/.cargo/lib/ or a sibling ../NEAT-AI-Backpropagation/target/release/. " +
      "The process also needs --allow-ffi.",
    "LIBRARY_MISSING",
  );
}

function buildTrainRequestFields(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  outputDir: string,
): {
  epochs: number;
  maxRecords: number | undefined;
  seed: number;
  disableRandomSamples: boolean;
  learningRate: number;
  learningRateStrategy:
    TrainingSetupState["backPropConfig"]["learningRateStrategy"];
  learningRateDecay: number;
  normaliseGradients: boolean;
  maximumBiasAdjustmentScale: number;
  maximumWeightAdjustmentScale: number;
  stepScale: number;
  traceStore: string | undefined;
  creatureJson: string;
  trainingData: string;
  outputDir: string;
} {
  const cfg = setup.iterationConfig;
  let maxRecords: number | undefined;
  if (setup.trainingSampleRate < 1) {
    const total = countDatasetRecords(dataDir, setup.BYTES_PER_RECORD);
    maxRecords = Math.max(1, Math.ceil(total * setup.trainingSampleRate));
  }
  const traceStore = options.traceStore?.trim() || undefined;
  return {
    epochs: setup.iterations,
    maxRecords,
    seed: resolveTrainSeed(cfg.disableRandomSamples),
    disableRandomSamples: cfg.disableRandomSamples === true,
    learningRate: cfg.learningRate,
    learningRateStrategy: cfg.learningRateStrategy,
    learningRateDecay: cfg.learningRateDecay,
    normaliseGradients: cfg.normaliseGradients,
    maximumBiasAdjustmentScale: cfg.maximumBiasAdjustmentScale,
    maximumWeightAdjustmentScale: cfg.maximumWeightAdjustmentScale,
    stepScale: stepScale(),
    traceStore,
    creatureJson: JSON.stringify(creature.exportJSON()),
    trainingData: resolve(Deno.cwd(), dataDir),
    outputDir: resolve(Deno.cwd(), outputDir),
  };
}

/**
 * The creature's own pre-training error: the first finite number among the
 * `error` tag and the `untrained-error` tag. The worker dispatch
 * (`WorkerHandler.trainTracked`) strips `error` and sends the pre-training
 * error as `untrained-error` instead, so a real worker only has the latter.
 * `undefined` when neither tag holds a finite number.
 */
export function preTrainingErrorTag(creature: Creature): number | undefined {
  for (const name of ["error", "untrained-error"]) {
    const tag = getTag(creature, name);
    if (tag === null) continue;
    const value = parseFloat(tag);
    if (Number.isFinite(value)) return value;
  }
  return undefined;
}

/**
 * True once `now` is past the task deadline plus the watchdog grace
 * (Issue #4119). A task with no deadline (`timeoutTS <= 0`) never is.
 */
export function isFinalisationWindowSpent(
  timeoutTS: number,
  now: number,
): boolean {
  return timeoutTS > 0 && now > timeoutTS + TRAINING_TASK_WATCHDOG_GRACE_MS;
}

// Isolated clock seam for deterministic finalisation-window tests.
let finalisationNow: () => number = Date.now;
export function __setFinalisationNowForTests(now?: () => number): void {
  finalisationNow = now ?? Date.now;
}

/**
 * Whole ms from the task deadline to now, for the `[training-phase]` lines
 * (Issue #4146). `undefined` when the task has no deadline.
 */
function msFromDeadlineNow(setup: TrainingSetupState): number | undefined {
  return msFromDeadline(setup.timeoutTS, finalisationNow());
}

function packageTrainingResult(
  creature: Creature,
  setup: TrainingSetupState,
  bestJson: CreatureExport,
  summary: TrainSummary,
  nativeTrace?: CreatureTrace,
): TrainingResult {
  // Read before `loadFrom`, while the creature still carries its pre-training tags.
  const carriedError = preTrainingErrorTag(creature);
  const native = summary.native;
  // Issue #4394: only a timeout reports `weightsChanged`, and only a timed-out
  // run can end with no completed epoch: a stopped run that trained nothing.
  const untrained = native !== undefined && summary.timedOut &&
    summary.completedEpochs === 0 && !native.weightsChanged;
  // An untrained run's live creature already is the input.
  if (!untrained) {
    creature.loadFrom(bestJson, false, "training:rustTrainDir");
  }

  let bestError = summary.bestMse;
  let errorNote = "";
  if (native !== undefined && native.bestMeasure.kind === "full") {
    bestError = native.bestMeasure.mse;
  } else if (native !== undefined) {
    // No full MSE was measured. Never invent a score, and never use a partial
    // MSE: carry the creature's own pre-training error (the `error` tag, or the
    // `untrained-error` tag the worker dispatch sends instead), or NaN (the
    // scheduler treats a non-finite error as a failed training result).
    bestError = carriedError ?? Number.NaN;
    errorNote = carriedError === undefined
      ? "; error is NaN (no finite pre-training error tag or untrained-error tag)"
      : `; error carried from the pre-training error (${carriedError}, the error or untrained-error tag)`;
  }

  if (native !== undefined && summary.timedOut) {
    getLogger().info(
      `Training ${blue(setup.ID)} stopped by the native deadline (phase ${
        native.phase ?? "unknown"
      }, ${summary.completedEpochs} epoch(s), weights changed: ${native.weightsChanged}, best measure: ${native.bestMeasure.kind})${errorNote}${
        untrained
          ? "; returning the input creature"
          : "; returning the trained weights without a compacted copy"
      }`,
    );
  }

  const iteration = Math.max(1, summary.completedEpochs);
  const finalise = (): TrainingResult => {
    if (untrained) {
      return returnInputCreature(creature, setup.syntheticKeys, {
        ID: setup.ID,
        iteration,
        error: bestError,
      });
    }
    const loop: TrainingLoopResult = {
      iteration,
      bestError,
      bestCreatureJSON: creature.exportJSON(),
      // The Rust trainer accumulates the trace; the TypeScript state stays empty.
      bestTraceJSON: nativeTrace ?? creature.traceJSON(),
      timedOut: summary.timedOut,
    };
    // Issue #4394: a timed-out run is already past its deadline, so it runs
    // none of the unbounded synchronous finalisation stages.
    return summary.timedOut
      ? finaliseDeadlineStopped(
        creature,
        loop,
        setup.iterationConfig.plankConstant,
        setup.syntheticKeys,
        setup.ID,
      )
      : finaliseTraining(
        creature,
        loop,
        setup.iterationConfig,
        setup.iterations,
        setup.feedbackLoop,
        setup.syntheticKeys,
        setup.ID,
      );
  };
  const finalised = finalise();

  if (
    native !== undefined && summary.timedOut &&
    isFinalisationWindowSpent(setup.timeoutTS, finalisationNow())
  ) {
    getLogger().warn(
      `Training ${
        blue(setup.ID)
      } native adapter finalisation settled after the watchdog window (deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s); diagnostic only, the result is unchanged.`,
    );
  }

  reportTrainDirPhase(setup.ID, {
    phase: "finalised",
    timedOut: summary.timedOut,
    msFromDeadline: msFromDeadlineNow(setup),
  });
  // Legacy trainers report no outcome beyond the MSE, so their result keeps
  // the old shape.
  if (native === undefined) return finalised;

  return {
    ...finalised,
    timedOut: summary.timedOut,
    bestMeasure: native.bestMeasure.kind,
  };
}

/**
 * Summary of a deadline-capable response (Issue #4119). The response alone is
 * the source: `journal.jsonl` may be absent when no epoch completed, so it is
 * not read.
 */
function summaryFromNativeResponse(
  response: NativeBackpropTrainResponse,
): TrainSummary {
  // The parser guarantees these for a deadline-capable response; the check
  // keeps a future parser change from turning into a silent default.
  if (
    response.bestMeasure === undefined ||
    response.completedEpochs === undefined ||
    response.timedOut === undefined
  ) {
    throw new Error(
      "native trainer response is missing a deadline field (bestMeasure, completedEpochs or timedOut)",
    );
  }
  return {
    baselineMse: response.baselineMse ?? Number.NaN,
    bestMse: response.bestMse ?? Number.NaN,
    acceptedEpochs: response.acceptedEpochs,
    completedEpochs: response.completedEpochs,
    timedOut: response.timedOut,
    native: {
      bestMeasure: response.bestMeasure,
      phase: response.timeout?.phase,
      weightsChanged: response.timeout?.weightsChanged ?? false,
    },
  };
}

/** Backends already warned about the missing deadline capability (Issue #4119). */
const legacyDeadlineWarnedBackends = new Set<string>();

/**
 * Warn once per backend that a run with a deadline reaches a trainer that
 * cannot enforce it (Issue #4119). The run itself is unchanged. The warning
 * goes through the training reporter, so a worker relays it to the parent
 * (Issue #4146).
 */
function warnLegacyDeadlineOnce(backendKey: string, backend: string): void {
  if (legacyDeadlineWarnedBackends.has(backendKey)) return;
  legacyDeadlineWarnedBackends.add(backendKey);
  reportTrainDirMessage(
    "warn",
    `[NEAT-AI] trainDir backend ${backend} does not advertise the native deadline capability, ` +
      `so the per-task deadline is NOT enforced natively. The stuck-task watchdog ` +
      `(deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s) is the only stop for this run; ` +
      `upgrade NEAT-AI-Backpropagation (issue #214) to enforce the deadline.`,
  );
}

/** Test seam: forget which backends have already been warned about. */
export function __resetNativeDeadlineDiagnosticsForTests(): void {
  legacyDeadlineWarnedBackends.clear();
  targetErrorWarnedBackends.clear();
}

/**
 * `cost` for any cost but MSE; absent for MSE, the trainer's default, so a
 * library without the cost capability still takes an MSE run.
 */
function costRequestField(cost: CostInterface): { cost?: NativeTrainCost } {
  const name = cost.getName();
  return name !== MSE.NAME && isNativeTrainCost(name) ? { cost: name } : {};
}

/** `outputWeights` when set; absent otherwise, so the request stays unweighted. */
function outputWeightsRequestField(
  outputWeights: readonly number[] | undefined,
): { outputWeights?: number[] } {
  return outputWeights === undefined
    ? {}
    : { outputWeights: [...outputWeights] };
}

/** Backends already warned about the missing targetError capability (Issue #4241). */
const targetErrorWarnedBackends = new Set<string>();

/**
 * Warn once per backend that the trainer cannot stop at `targetError`
 * (Issue #4241). The run trains every epoch; nothing else changes.
 */
function warnTargetErrorNotHonouredOnce(
  backendKey: string,
  backend: string,
): void {
  if (targetErrorWarnedBackends.has(backendKey)) return;
  targetErrorWarnedBackends.add(backendKey);
  reportTrainDirMessage(
    "warn",
    `[NEAT-AI] trainDir backend ${backend} does not advertise the targetError capability, ` +
      `so targetError is NOT honoured and every epoch runs; ` +
      `upgrade NEAT-AI-Backpropagation to a release with the targetError capability.`,
  );
}

/** `targetError` for a trainer that honours it; absent otherwise. */
function targetErrorRequestField(
  capable: boolean,
  targetError: number,
): { targetError?: number } {
  return capable ? { targetError } : {};
}

/** `deadlineEpochMs` for a deadline-capable trainer; absent otherwise. */
function deadlineRequestField(
  deadlineCapable: boolean,
  timeoutTS: number,
): { deadlineEpochMs?: number } {
  return deadlineCapable && timeoutTS > 0
    ? { deadlineEpochMs: Math.floor(timeoutTS) }
    : {};
}

interface FfiTrainPlan {
  request: NativeBackpropTrainRequest;
  deadlineCapable: boolean;
}

/** Build the request and write the backend report; shared by the sync and async paths. */
function prepareFfiTrain(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
): FfiTrainPlan {
  const outputDir = join(workDir, "out");
  Deno.mkdirSync(outputDir);
  const fields = buildTrainRequestFields(
    creature,
    dataDir,
    options,
    setup,
    outputDir,
  );
  const deadlineCapability = nativeBackpropDeadlineCapability();
  const deadlineCapable = deadlineCapability !== undefined;
  const targetErrorCapable = nativeBackpropTargetErrorCapability();
  const libraryPath = findNativeBackpropLibrary() ?? "loaded";
  const request: NativeBackpropTrainRequest = {
    creatureJson: fields.creatureJson,
    trainingData: fields.trainingData,
    outputDir: fields.outputDir,
    epochs: fields.epochs,
    maxRecords: fields.maxRecords ?? null,
    seed: fields.seed,
    disableRandomSamples: fields.disableRandomSamples,
    learningRate: fields.learningRate,
    learningRateStrategy: toAbiStrategy(fields.learningRateStrategy),
    learningRateDecay: fields.learningRateDecay,
    normaliseGradients: fields.normaliseGradients,
    maximumBiasAdjustmentScale: fields.maximumBiasAdjustmentScale,
    maximumWeightAdjustmentScale: fields.maximumWeightAdjustmentScale,
    stepScale: fields.stepScale,
    traceStore: fields.traceStore ?? null,
    ...deadlineRequestField(deadlineCapable, setup.timeoutTS),
    ...costRequestField(cost),
    ...(options.trainer === "ordinary"
      ? { variational: { mode: "ordinary" as const } }
      : {}),
    ...outputWeightsRequestField(options.outputWeights),
    ...targetErrorRequestField(targetErrorCapable, setup.targetError),
  };

  const backendKey = `ffi:${libraryPath}`;
  if (loggedTrainDirBackend !== backendKey) {
    loggedTrainDirBackend = backendKey;
    reportTrainDirMessage(
      "info",
      `[NEAT-AI] trainDir using FFI libneat_ai_backpropagation`,
    );
  }
  if (!deadlineCapable && setup.timeoutTS > 0) {
    warnLegacyDeadlineOnce(
      backendKey,
      `libneat_ai_backpropagation at ${libraryPath}`,
    );
  }

  if (!targetErrorCapable) {
    warnTargetErrorNotHonouredOnce(
      backendKey,
      `libneat_ai_backpropagation at ${libraryPath}`,
    );
  }

  reportTrainDirBackend(setup.ID, {
    backend: "ffi",
    deadlineSent: request.deadlineEpochMs !== undefined,
    capability: deadlineCapability === undefined
      ? "none"
      : String(deadlineCapability.version),
  });
  return { request, deadlineCapable };
}

/** Package a native response; shared by the sync and async paths. */
function finishFfiTrain(
  creature: Creature,
  setup: TrainingSetupState,
  response: NativeBackpropTrainResponse,
  deadlineCapable: boolean,
): TrainingResult {
  reportTrainDirPhase(setup.ID, {
    phase: "native-returned",
    timedOut: response.timedOut,
    msFromDeadline: msFromDeadlineNow(setup),
  });
  const bestJson = JSON.parse(response.bestCreatureJson) as CreatureExport;
  const nativeTrace = readNativeBestTrace(response.bestTracePath);
  if (deadlineCapable) {
    return packageTrainingResult(
      creature,
      setup,
      bestJson,
      summaryFromNativeResponse(response),
      nativeTrace,
    );
  }
  // Legacy library: the parser guarantees numeric MSEs for a legacy response.
  const summary: TrainSummary = {
    baselineMse: response.baselineMse as number,
    bestMse: response.bestMse as number,
    acceptedEpochs: response.acceptedEpochs,
    completedEpochs: Math.max(1, response.epochs),
    timedOut: false,
  };
  // Prefer journal when present (early-stop may complete fewer epochs).
  try {
    if (Deno.statSync(response.journalPath).isFile) {
      const fromJournal = summariseTrainJournal(response.journalPath);
      summary.completedEpochs = fromJournal.completedEpochs;
      summary.acceptedEpochs = fromJournal.acceptedEpochs;
      summary.baselineMse = fromJournal.baselineMse;
      summary.bestMse = fromJournal.bestMse;
    }
  } catch {
    // Response fields are authoritative when the journal is missing.
  }
  return packageTrainingResult(creature, setup, bestJson, summary, nativeTrace);
}

/**
 * The best epoch's trace the Rust trainer wrote beside `best.json` when the
 * request named a `traceStore` (NEAT-AI-Backpropagation#78), read before the
 * work directory is removed. `undefined` when the response names none.
 */
function readNativeBestTrace(
  path: string | null | undefined,
): CreatureTrace | undefined {
  if (!path) return undefined;
  return JSON.parse(Deno.readTextFileSync(path)) as CreatureTrace;
}

function ffiTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
): TrainingResult {
  const plan = prepareFfiTrain(
    creature,
    dataDir,
    options,
    setup,
    cost,
    workDir,
  );
  const response = nativeBackpropTrain(plan.request);
  return finishFfiTrain(creature, setup, response, plan.deadlineCapable);
}

async function ffiTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
): Promise<TrainingResult> {
  const plan = prepareFfiTrain(
    creature,
    dataDir,
    options,
    setup,
    cost,
    workDir,
  );
  const response = await nativeBackpropTrainAsync(plan.request);
  return finishFfiTrain(creature, setup, response, plan.deadlineCapable);
}

/**
 * Run the Rust trainer and package a TypeScript {@link TrainingResult}.
 * The caller checks the request first with {@link assertRustTrainDirReady}.
 * There is no fallback: a native failure throws.
 */
export function runRustTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
): TrainingResult {
  const workDir = Deno.makeTempDirSync({ prefix: "neat-ai-backprop-" });
  try {
    return ffiTrainDir(creature, dataDir, options, setup, cost, workDir);
  } finally {
    removeWorkDir(workDir);
  }
}

/**
 * Async twin of {@link runRustTrainDir} for the worker path (Issue #4126): the
 * native trainer is awaited, so the thread is not blocked inside it.
 */
export async function runRustTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
): Promise<TrainingResult> {
  const workDir = await Deno.makeTempDir({ prefix: "neat-ai-backprop-" });
  try {
    return await ffiTrainDirAsync(
      creature,
      dataDir,
      options,
      setup,
      cost,
      workDir,
    );
  } finally {
    await removeWorkDirAsync(workDir);
  }
}

async function removeWorkDirAsync(workDir: string): Promise<void> {
  try {
    await Deno.remove(workDir, { recursive: true });
  } catch (error) {
    getLogger().warn(
      `Failed to remove native training work directory ${workDir}`,
      error,
    );
  }
}

function removeWorkDir(workDir: string): void {
  try {
    Deno.removeSync(workDir, { recursive: true });
  } catch (error) {
    getLogger().warn(
      `Failed to remove native training work directory ${workDir}`,
      error,
    );
  }
}

/** Test helper: unload the FFI library between suites. */
export function __closeNativeBackpropLibraryForTests(): void {
  closeNativeBackpropLibrary();
}
