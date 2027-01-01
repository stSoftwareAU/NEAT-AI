/**
 * Configuration for Markov Chain Monte Carlo (MCMC) acceptance criterion.
 *
 * Issue #2199: MCMC provides temperature-based acceptance for the
 * Metropolis-Hastings criterion. It limits how large weights and biases
 * grow: a mutation that only moves them, and makes them larger on average,
 * is accepted with a probability that decreases as temperature cools. The
 * creature's error plays no part, and every other mutation is accepted.
 *
 * Acceptance probability:
 *   P(accept) = min(1, exp(-deltaPenalty / temperature))
 * where the penalty is the mean magnitude penalty of the weights and biases,
 * 0 for one between -1 and 1.
 *
 * Temperature follows an exponential cooling schedule:
 *   T(g) = max(minTemperature, initialTemperature * coolingRate^g)
 *
 * The target acceptance rate (0.234) is the theoretically optimal rate
 * for high-dimensional MCMC (Roberts et al. 1997).
 */

/**
 * Issue #2456: Diversity-aware MCMC temperature curriculum.
 *
 * Couples the cooling schedule to the live diversity signal so that
 * temperature rises (reheats) when species count collapses or the
 * population becomes overcrowded within species.
 */
export interface DiversityAwareMCMCConfig {
  /** Whether diversity-aware reheating is active (default: true). */
  enabled?: boolean;

  /**
   * Reheat is triggered if the current species count drops below this
   * threshold (default: 4).
   */
  minSpecies?: number;

  /**
   * Reheat is triggered if the mean within-species compatibility exceeds
   * this threshold — large values indicate the population has crowded
   * into a small region of genome space (default: 0.85).
   */
  crowdingThreshold?: number;

  /**
   * Multiplicative factor applied to the current temperature when reheat
   * triggers. The result is clamped to `initialTemperature` from above
   * (default: 1.5).
   */
  reheatFactor?: number;
}

/** Required version of DiversityAwareMCMCConfig with all fields populated. */
export type RequiredDiversityAwareMCMCConfig = Required<
  DiversityAwareMCMCConfig
>;

/**
 * Issue #2527: GRPO-style group-relative advantage signal.
 *
 * When `mcmcAdvantageMode === "groupRelative"`, the M-H acceptance
 * compares the cohort-normalised delta `delta / (cohortStd + eps)`
 * against the temperature instead of the raw `delta`. The cohort is
 * the creature's species; if species size is below `minCohortSize`
 * the whole generation is used as a fallback. This mirrors the
 * normalisation used in DeepSeek V4 GRPO and makes the temperature
 * curriculum scale-invariant to the cost function.
 */
export type AdvantageMode = "absolute" | "groupRelative" | "rankShaped";

/**
 * Configuration for MCMC acceptance behaviour.
 */
export interface MCMCConfig {
  /** Whether MCMC acceptance is active (default: false). */
  enabled?: boolean;

  /** Starting temperature for Metropolis-Hastings acceptance (default: 1.0). */
  initialTemperature?: number;

  /** Floor temperature to prevent acceptance probability reaching zero (default: 0.01). */
  minTemperature?: number;

  /** Multiplicative cooling factor applied per generation (default: 0.995). */
  coolingRate?: number;

  /** Optimal acceptance rate for high-dimensional MCMC (default: 0.234). */
  targetAcceptanceRate?: number;

  /**
   * Issue #2201: Rate at which temperature is adjusted toward the target
   * acceptance rate each generation. Small values provide stability (default: 0.02).
   */
  adjustmentRate?: number;

  /**
   * Issue #2201: Tolerance band around the target acceptance rate within
   * which no temperature adjustment occurs (default: 0.05).
   */
  toleranceRate?: number;

  /**
   * Issue #2456: Diversity-aware MCMC temperature curriculum.
   *
   * When enabled, the cooling step reheats temperature (multiplied by
   * `reheatFactor`, capped at `initialTemperature`) whenever the live
   * diversity signal collapses — species count below `minSpecies` or
   * mean within-species compatibility above `crowdingThreshold`.
   * Otherwise the standard exponential cooling applies.
   */
  diversityAwareMCMC?: DiversityAwareMCMCConfig;

  /**
   * Acceptance signal mode, which also decides what the temperature is
   * measured in:
   *
   * - `"absolute"` (default) compares the raw penalty delta against the
   * temperature, so the temperature is in **penalty units**. One mutation
   * moves the penalty by far less than `minTemperature`, so with the
   * default temperatures nearly every mutation is accepted.
   * - `"groupRelative"` (Issue #2527) divides the delta by the cohort's
   *   standard deviation, so the temperature is in **cohort standard
   *   deviations**, mirroring DeepSeek V4 GRPO.
   * - `"rankShaped"` (Issue #3909) replaces the delta with the proposal's
   * quantile among recent proposals that raised the penalty — the Salimans et al. 2017
   *   rank transform — so the temperature is in **quantile units** and means
   *   the same thing at every stage of a run, whatever the size of the
   * network.
   *
   * Default: `"absolute"` so existing behaviour is unchanged.
   */
  mcmcAdvantageMode?: AdvantageMode;

  /**
   * Issue #2527: Minimum cohort size for `groupRelative` mode. When the
   * creature's species has fewer members than this threshold, the
   * advantage falls back to the full generation cohort. Default: 4.
   */
  minCohortSize?: number;

  /**
   * Issue #2527: Numerical stabiliser added to cohort std when computing
   * the group-relative advantage. Default: 1e-8.
   */
  advantageEps?: number;

  /**
   * Issue #2527: Symmetric clip on the group-relative advantage delta.
   * Set to `Infinity` to disable. Default: 10.
   */
  advantageClip?: number;

  /**
   * Issue #3909: Number of recent raw penalty deltas retained as the
   * reference cohort in `"rankShaped"` mode. A single generation only
   * proposes `populationSize * mutationRate` weight/bias mutations, so the
   * window spans generations to keep the ranking cohort meaningful. Ignored
   * by the other modes. Default: 128.
   */
  rankShapingWindow?: number;
}

/**
 * Required version of MCMCConfig with all fields populated. The nested
 * `diversityAwareMCMC` block is also fully populated.
 */
export type RequiredMCMCConfig =
  & Required<Omit<MCMCConfig, "diversityAwareMCMC">>
  & { diversityAwareMCMC: RequiredDiversityAwareMCMCConfig };
