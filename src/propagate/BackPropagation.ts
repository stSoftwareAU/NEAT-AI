import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import { coreTrainingConfig } from "@wasm/WasmTrainingSupport.ts";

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
 * Throws a `REMOVED_OPTION` `ConfigurationError` when an option that NEAT-AI no
 * longer has is set (Issues #4240, #4241), and an `INVALID_TYPE` one when an
 * option is not of its type. Core holds the list.
 */
export function refuseRemovedOptions(options: BackPropagationOptions): void {
  coreTrainingConfig(options, () => 0);
}

/**
 * The settings of a training run: core's defaults and limits applied to
 * `options` (Issue #4488). With neither a learning rate nor a strategy, the
 * strategy is drawn at random.
 */
export function createBackPropagationConfig(
  options: BackPropagationOptions = {},
): BackPropagationConfig {
  const rng = getRandomNumberGenerator();
  return Object.freeze(coreTrainingConfig(options, () => rng.random()));
}
