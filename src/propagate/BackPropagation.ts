import type { Neuron } from "@architecture/Neuron.ts";
// Issue #1143 - WASM backpropagation integration
import { unSquash as wasmUnSquash } from "@wasm/ActivationMethods.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

// Issue #2219: Named constants for backpropagation configuration defaults.

/** Default decay factor for learning rate decay/warm_restart strategies. */
export const LEARNING_RATE_DECAY_FACTOR = 0.95;

export type BackPropagationArguments = {
  disableRandomSamples: boolean;

  /**
   * The learning rate. Between 0..1, Default 0.01.
   */
  learningRate: number;

  /**
   * The maximum +/- the bias will be adjusted in one training iteration. Default 10, Minimum 0.1
   */
  maximumBiasAdjustmentScale: number;

  /**
   * The maximum +/- the weight will be adjusted in one training iteration. Default 10, Minimum 0.1
   */
  maximumWeightAdjustmentScale: number;

  /** the minimum unit of weights/biases */
  plankConstant: number;

  /**
   * Fraction of neurons the TypeScript sparse helpers (`src/propagate/sparse/`)
   * select. The Rust trainer updates every neuron, so `trainDir` refuses a
   * value below 1 (`RustTrainDirError`, `SPARSE`, Issue #4240).
   */
  sparseRatio: number;

  /**
   * Learning rate strategy: 'fixed', 'decay', 'adaptive', 'warm_restart'.
   *
   * On the Rust trainer (Issue #4241), `decay` multiplies the rate by
   * `learningRateDecay` each iteration. `adaptive` decays by
   * `sqrt(learningRateDecay)` each iteration and raises the rate (×1.1 when the
   * error fell below 95% of the previous, ×1.3 when it fell less) or lowers it
   * (×1/ratio, at least ×0.5) from each epoch's outcome; it has no
   * error-magnitude scaling (that was the TypeScript trainer's, removed in
   * #4240). `warm_restart` follows a cosine curve from `learningRate` down to
   * `learningRate × learningRateDecay^10` over 10 iterations, then restarts;
   * the period is fixed, so there is no `warmRestartPeriod`.
   */
  learningRateStrategy: "fixed" | "decay" | "adaptive" | "warm_restart";

  /** Learning rate decay factor for decay/warm_restart strategies */
  learningRateDecay: number;

  /**
   * Issue #1860: Dropout regularisation rate (0.0 to 1.0).
   * During training, this fraction of hidden neurons are randomly disabled
   * (activations set to zero) with inverted scaling applied to the rest.
   * During inference, all neurons are active and no dropout is applied.
   * 0 = disabled (default), typical values 0.1 to 0.5.
   */
  dropoutRate: number;

  /**
   * Issue #1872: Normalise gradient accumulation for high fan-out neurons.
   * When enabled, accumulated error signals from multiple downstream paths
   * are divided by sqrt(targetDeltaCount) instead of being summed directly.
   * This dampens gradient magnification in neurons with many outward
   * connections while preserving some scaling (similar to AdaGrad-style
   * normalisation).
   * false = disabled (default, preserves existing sum behaviour).
   */
  normaliseGradients: boolean;

  /**
   * Issue #2529: Optional Muon-style orthogonalised gradient updates.
   *
   * When set to `"muon"`, after a backprop training step the per-target
   * neuron incoming-weight gradient deltas are stacked into a per-layer
   * matrix and orthogonalised via the standard quintic Newton-Schulz
   * iteration. This decorrelates per-neuron update directions and (per
   * the DeepSeek V4 paper) accelerates convergence and improves
   * stability over AdamW.
   *
   * Default `"none"` preserves existing behaviour exactly.
   */
  gradientOrthogonalisation: "none" | "muon";
};

export type BackPropagationOptions = Partial<BackPropagationArguments>;

export type BackPropagationConfig = Readonly<BackPropagationArguments>;

/**
 * Training options NEAT-AI no longer has (Issues #4240, #4241), with why. Only
 * the TypeScript trainer read them (removed in #4240), and the Rust trainer has
 * no such setting, so `trainDir` used to ignore them without a word. NEAT-AI
 * does not reject unknown option keys, so each is refused instead.
 */
const REMOVED_OPTIONS: Readonly<Record<string, string>> = {
  warmRestartPeriod:
    "the Rust trainer's warm-restart cycle is fixed at 10 iterations",
  biasWeightCoordinationFactor:
    "the Rust trainer has no bias-weight coordination step",
  generations: "the Rust trainer has no generational dampening",
  trainingMutationRate: "the Rust trainer has no training mutation step",
  limitBiasScale: "the Rust trainer has no bias magnitude limit option",
  limitWeightScale: "the Rust trainer has no weight magnitude limit option",
  disableBiasAdjustment: "the Rust trainer always adjusts biases",
  disableWeightAdjustment: "the Rust trainer always adjusts weights",
  batchSize: "the Rust trainer has no mini-batch size option",
  initialLearningRate:
    "the Rust trainer starts every learning-rate strategy from learningRate",
  l1WeightDecay: "the Rust trainer has no L1 or L2 regularisation option",
  l2WeightDecay: "the Rust trainer has no L1 or L2 regularisation option",
  l1BiasDecay: "the Rust trainer has no L1 or L2 regularisation option",
  l2BiasDecay: "the Rust trainer has no L1 or L2 regularisation option",
  log: "the Rust trainer does not log per iteration",
};

/** Throws a `REMOVED_OPTION` {@link ConfigurationError} for a removed option that is set. */
export function refuseRemovedOptions(
  options: BackPropagationOptions | undefined,
): void {
  if (options === undefined) return;
  const given = options as Record<string, unknown>;
  for (const [option, why] of Object.entries(REMOVED_OPTIONS)) {
    if (given[option] === undefined) continue;
    throw new ConfigurationError(
      `${option}: ${why}, so this option was removed from NEAT-AI (Issues #4240, #4241); ` +
        "remove it from the training options",
      "REMOVED_OPTION",
    );
  }
}

export function createBackPropagationConfig(
  options?: BackPropagationOptions,
): BackPropagationConfig {
  refuseRemovedOptions(options);
  const rng = getRandomNumberGenerator();
  const config: BackPropagationArguments = {
    disableRandomSamples: options?.disableRandomSamples ?? false,

    maximumBiasAdjustmentScale: Math.max(
      options?.maximumBiasAdjustmentScale ?? 1,
      0,
    ),

    maximumWeightAdjustmentScale: Math.max(
      options?.maximumWeightAdjustmentScale ?? 1,
      0,
    ),

    // Issue #1437: Use a sensible fixed default (0.01) instead of random()^3
    // which was heavily biased towards tiny values (mean ~0.05).
    learningRate: Math.min(
      Math.max(
        options?.learningRate ?? 0.01,
        0.001,
      ),
      1,
    ),

    plankConstant: options?.plankConstant ?? 0.000_000_1,

    sparseRatio: options?.sparseRatio ?? 1,
    learningRateStrategy: options?.learningRateStrategy ??
      (options?.learningRate !== undefined
        ? "fixed"
        // Issue #1437: Randomise strategy selection including warm_restart
        : (() => {
          const rand = rng.random();
          if (rand < 0.3) return "decay";
          if (rand < 0.55) return "adaptive";
          if (rand < 0.75) return "warm_restart";
          return "fixed";
        })()),
    learningRateDecay: Math.min(
      Math.max(
        options?.learningRateDecay ?? LEARNING_RATE_DECAY_FACTOR,
        0.1,
      ),
      1,
    ),
    dropoutRate: Math.min(
      Math.max(options?.dropoutRate ?? 0, 0),
      1,
    ),
    normaliseGradients: options?.normaliseGradients ?? false,
    // Issue #2529: Default-off Muon-style orthogonalised gradient updates.
    gradientOrthogonalisation: options?.gradientOrthogonalisation === "muon"
      ? "muon"
      : "none",
  };

  return Object.freeze(config);
}

export function toValue(neuron: Neuron, activation: number, hint?: number) {
  if (neuron.type === "input" || neuron.type === "constant") {
    return activation;
  }

  // Issue #1143 - Use WASM unSquash when available
  if (neuron.squash) {
    const value = wasmUnSquash(neuron.squash, activation, hint);
    return limitValue(value);
  }

  return activation;
}

export function limitValue(value: number) {
  if (!Number.isFinite(value)) {
    if (Number.isNaN(value)) return 0;
    return value > 0 ? 1e12 : -1e12;
  }
  if (value > 1e12) return 1e12;
  if (value < -1e12) return -1e12;

  return value;
}
