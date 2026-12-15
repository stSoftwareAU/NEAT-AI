import type { Neuron } from "@architecture/Neuron.ts";
// Issue #1143 - WASM backpropagation integration
import { unSquash as wasmUnSquash } from "@wasm/ActivationMethods.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

// Issue #2219: Named constants for backpropagation configuration defaults.

/** Maximum range for random generation selection (1 to this value). */
export const MAX_RANDOM_GENERATIONS = 10;

/** Default limit scale for bias values. */
export const DEFAULT_BIAS_LIMIT_SCALE = 10_000;

/** Default limit scale for weight values. */
export const DEFAULT_WEIGHT_LIMIT_SCALE = 100_000;

/** Default decay factor for learning rate decay/warm_restart strategies. */
export const LEARNING_RATE_DECAY_FACTOR = 0.95;

export type BackPropagationArguments = {
  disableRandomSamples: boolean;

  /**
   * The amount of previous generations if not set it'll be a random number between 1-10.
   * The higher number of generations the more dampening applied to weight/bias updates.
   * Issue #1436: Reduced from 1-100 and capped in weight/bias calculation to
   * prevent excessive inertia that slows training convergence.
   */
  generations: number;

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

  /**
   * The limit +/- of the bias, training will not adjust beyond this scale. Default 10_000, Minimum 1
   */
  limitBiasScale: number;

  /**
   * The limit +/- of the weight, training will not adjust beyond this scale. Default 100_000, Minimum 1
   */
  limitWeightScale: number;

  /** the minimum unit of weights/biases */
  plankConstant: number;

  /** Probability of changing a gene */
  trainingMutationRate: number;

  /** Disable Bias adjustment */
  disableBiasAdjustment: boolean;

  /** Disable weight adjustment */
  disableWeightAdjustment: boolean;

  /** The number of samples per batch */
  batchSize: number;

  /** Determine how many neurons to select based on the sparseRatio. */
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
   * #4240). `warm_restart` follows a cosine curve from `initialLearningRate`
   * down to `initialLearningRate × learningRateDecay^10` over 10 iterations,
   * then restarts; the period is fixed, so there is no `warmRestartPeriod`.
   */
  learningRateStrategy: "fixed" | "decay" | "adaptive" | "warm_restart";

  /** Initial learning rate for decay/adaptive/warm_restart strategies */
  initialLearningRate: number;

  /** Learning rate decay factor for decay/warm_restart strategies */
  learningRateDecay: number;

  /**
   * Issue #1859: L1 weight regularisation strength (weight sparsity).
   * Adds a penalty proportional to |w| that drives small weights to zero.
   * 0 = disabled (default), higher values = stronger sparsity pressure.
   */
  l1WeightDecay: number;

  /**
   * Issue #1859: L2 weight regularisation strength (weight decay).
   * Adds a penalty proportional to w² that shrinks all weights toward zero.
   * 0 = disabled (default), higher values = stronger decay.
   */
  l2WeightDecay: number;

  /**
   * Issue #1859: L1 bias regularisation strength (bias sparsity).
   * Adds a penalty proportional to |b| that drives small biases to zero.
   * 0 = disabled (default), higher values = stronger sparsity pressure.
   */
  l1BiasDecay: number;

  /**
   * Issue #1859: L2 bias regularisation strength (bias decay).
   * Adds a penalty proportional to b² that shrinks all biases toward zero.
   * 0 = disabled (default), higher values = stronger decay.
   */
  l2BiasDecay: number;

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
 * Options NEAT-AI no longer has (Issue #4241), with why. Only the TypeScript
 * trainer read them (removed in #4240), and the Rust trainer has no such
 * setting. NEAT-AI does not reject unknown option keys, so each is refused
 * rather than ignored without a word.
 */
const REMOVED_OPTIONS: Readonly<Record<string, string>> = {
  warmRestartPeriod:
    "the Rust trainer's warm-restart cycle is fixed at 10 iterations",
  biasWeightCoordinationFactor:
    "the Rust trainer has no bias-weight coordination step",
};

/** Throws a `REMOVED_OPTION` {@link ConfigurationError} for a removed option that is set. */
function refuseRemovedOptions(options: BackPropagationOptions | undefined) {
  if (options === undefined) return;
  const given = options as Record<string, unknown>;
  for (const [option, why] of Object.entries(REMOVED_OPTIONS)) {
    if (given[option] === undefined) continue;
    throw new ConfigurationError(
      `${option}: ${why}, so this option was removed from NEAT-AI (Issue #4241); ` +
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

    // Issue #1436: Reduce default range from 1-100 to 1-10 to avoid
    // excessive generational dampening that slows training convergence.
    generations: Math.max(
      options?.generations ??
        Math.floor(rng.random() * MAX_RANDOM_GENERATIONS) + 1,
      0,
    ),

    maximumBiasAdjustmentScale: Math.max(
      options?.maximumBiasAdjustmentScale ?? 1,
      0,
    ),

    maximumWeightAdjustmentScale: Math.max(
      options?.maximumWeightAdjustmentScale ?? 1,
      0,
    ),

    limitBiasScale: Math.max(
      options?.limitBiasScale ?? DEFAULT_BIAS_LIMIT_SCALE,
      1,
    ),

    limitWeightScale: Math.max(
      options?.limitWeightScale ?? DEFAULT_WEIGHT_LIMIT_SCALE,
      1,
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

    trainingMutationRate: Math.min(
      Math.max(
        options?.trainingMutationRate ?? rng.random(),
        0.01,
      ),
      1,
    ),

    plankConstant: options?.plankConstant ?? 0.000_000_1,

    disableBiasAdjustment: options?.disableBiasAdjustment ?? false,
    disableWeightAdjustment: options?.disableWeightAdjustment ?? false,
    batchSize: options?.batchSize ?? 64, // Enable mini-batching by default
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
    initialLearningRate: Math.min(
      Math.max(
        options?.initialLearningRate ?? 0.01,
        0.001,
      ),
      1,
    ),
    learningRateDecay: Math.min(
      Math.max(
        options?.learningRateDecay ?? LEARNING_RATE_DECAY_FACTOR,
        0.1,
      ),
      1,
    ),
    l1WeightDecay: Math.min(
      Math.max(options?.l1WeightDecay ?? 0, 0),
      1,
    ),
    l2WeightDecay: Math.min(
      Math.max(options?.l2WeightDecay ?? 0, 0),
      1,
    ),
    l1BiasDecay: Math.min(
      Math.max(options?.l1BiasDecay ?? 0, 0),
      1,
    ),
    l2BiasDecay: Math.min(
      Math.max(options?.l2BiasDecay ?? 0, 0),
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
