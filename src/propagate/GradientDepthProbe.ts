/**
 * @module
 *
 * Measures how much gradient actually reaches a neuron, bucketed by depth
 * (Issue #3972). Core does the measuring (Issue #4488).
 *
 * `docs/GRADIENT_DEPTH_PROBE.md` owns the explanation: why the measurement
 * exists, what each metric answers, how the reverse sweep models each squash,
 * and why it changes nothing.
 */

import type { Creature } from "@creature";
import {
  longestSerialChain,
  type SerialChain,
} from "@propagate/SerialChains.ts";
import {
  coreGradientDepth,
  type CoreGradientDepthBucket,
  coreNeuronDepths,
} from "@wasm/WasmTrainingSupport.ts";

/** Why a neuron saw an exactly-zero gradient on one sample. */
export type ZeroGradientCause =
  /**
   * Every route out ran into a squash whose `derivative()` returned zero at
   * the value it was handed. That covers two different faults, which
   * {@link GradientDepthBucket.zeroDerivativeSquashes} separates by name: a
   * saturating squash outside its live region (`HARD_TANH` beyond `(-1, 1)`),
   * and a piecewise-constant one that returns zero for every input (`STEP`,
   * `BIPOLAR`), which passes no gradient anywhere at any depth.
   */
  | "zero-derivative"
  /**
   * The route lost a `MINIMUM` / `MAXIMUM` and sat outside the runner-up
   * proximity window, so the engine leaks it nothing either.
   */
  | "unselected-min-max"
  /** Every route out fed the branch an `IF` did not take. */
  | "untaken-if-branch"
  /** Every route out fed an `IF` condition — a threshold with no derivative. */
  | "if-condition"
  /** Every route out had weight zero. */
  | "zero-weight"
  /** Routes were open, but the neurons they lead to already had no gradient. */
  | "downstream-zero"
  /** Routes were open and carried gradient, but the contributions cancelled. */
  | "cancellation"
  /** The neuron has no forward route to anything at all. */
  | "unreached";

/** The measured gradient profile of one depth level. */
export interface GradientDepthBucket {
  /** Depth, as {@link depthPerNeuron} counts it. */
  depth: number;
  /** Distinct neurons at this depth that were measured. */
  neurons: number;
  /** Neuron × sample measurements taken at this depth. */
  observations: number;
  /** Measurements whose gradient was exactly zero. */
  zeroObservations: number;
  /** `zeroObservations / observations`, or `0` when nothing was measured. */
  zeroFraction: number;
  /** Mean `|gradient|` over every measurement, zeroes included. */
  meanAbsGradient: number;
  /**
   * Median `|gradient|`, nearest-rank; `quantilesTruncated` says when it was
   * read from a truncated sample of the measurements.
   */
  medianAbsGradient: number;
  /** 95th percentile `|gradient|`, nearest-rank. */
  p95AbsGradient: number;
  /** Largest `|gradient|` seen. */
  maxAbsGradient: number;
  /** Consecutive-sample pairs where both gradients were non-zero. */
  signFlipComparisons: number;
  /** Of those pairs, how many reversed sign — the shattered-gradient signal. */
  signFlips: number;
  /** `signFlips / signFlipComparisons`, or `0` when nothing was comparable. */
  signFlipRate: number;
  /** Zero-gradient measurements attributed to each construct. */
  zeroCauses: Record<ZeroGradientCause, number>;
  /**
   * Squash names blamed for `zero-derivative`, by blocked route. Read this
   * before concluding anything about saturation: a `STEP` here is a squash
   * with no slope anywhere, not one that saturated.
   */
  zeroDerivativeSquashes: Record<string, number>;
  /** True when the quantiles come from a truncated sample of measurements. */
  quantilesTruncated: boolean;
}

/** The whole profile: one bucket per depth, plus the serial-chain cut. */
export interface GradientDepthProfile {
  /** Samples fed through the creature. */
  samples: number;
  /** Deepest depth level measured. */
  maxDepth: number;
  /** One bucket per depth that held at least one measured neuron. */
  buckets: GradientDepthBucket[];
  /** The longest serial chain, when the topology has one. */
  serialChain?: SerialChain;
  /** The same measurements restricted to that chain. */
  serialChainProfile?: SerialChainProfile;
}

/**
 * The chain cut of the profile.
 *
 * Every chain depth holds exactly one neuron, so the **per-depth** view of the
 * chain is already in {@link GradientDepthProfile.buckets} — the rows between
 * `startDepth` and `endDepth`. What is added here is the aggregate across the
 * whole chain, which no single depth bucket can show.
 */
export interface SerialChainProfile {
  /** Depth of the chain's first member. */
  startDepth: number;
  /** Depth of the chain's last member. */
  endDepth: number;
  /** Members of the chain. */
  totalMembers: number;
  /**
   * Members actually measured. Output neurons are excluded from measurement —
   * their gradient is the seed — so a chain ending at an output measures one
   * fewer member than it has.
   */
  measuredNeurons: number;
  /**
   * Every measurement of every chain member, pooled. Its `depth` field carries
   * `startDepth` so the record is self-describing; it is a chain aggregate, not
   * a depth level.
   */
  aggregate: GradientDepthBucket;
}

/** Knobs for {@link probeGradientDepth}. */
export interface GradientDepthProbeOptions {
  /**
   * Per-bucket cap on retained `|gradient|` values, which the quantiles are
   * read from. Beyond the cap the bucket keeps the first `limit` values and
   * reports `quantilesTruncated`. Default `100_000`.
   */
  quantileSampleLimit?: number;
}

/**
 * Measure the gradient reaching every hidden neuron, bucketed by depth.
 *
 * Output neurons are excluded: their gradient is the seed the sweep starts
 * from, not a measurement of anything.
 *
 * @param creature The creature to profile. It is only read.
 * @param samples Input rows, in the order they should be treated as
 *   consecutive steps — the sign-flip rate compares neighbouring rows.
 * @param options See {@link GradientDepthProbeOptions}.
 * @returns The per-depth profile, plus the serial-chain restriction.
 * @throws RangeError when `samples` is empty, or a row is the wrong width.
 */
export function probeGradientDepth(
  creature: Creature,
  samples: readonly Float32Array[],
  options: GradientDepthProbeOptions = {},
): GradientDepthProfile {
  if (samples.length === 0) {
    throw new RangeError("probeGradientDepth needs at least one sample");
  }
  const limit = options.quantileSampleLimit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new RangeError(
      `quantileSampleLimit must be a positive integer, got ${limit}`,
    );
  }
  const rows = new Float32Array(samples.length * creature.input);
  samples.forEach((sample, row) => {
    if (sample.length !== creature.input) {
      throw new RangeError(
        `sample width ${sample.length} does not match creature input ` +
          `${creature.input}`,
      );
    }
    rows.set(sample, row * creature.input);
  });

  const profile = coreGradientDepth(creature, rows, limit);
  const chain = longestSerialChain(creature);
  const aggregate = profile.serialChain?.aggregate;
  return {
    samples: profile.samples,
    maxDepth: profile.maxDepth,
    buckets: profile.buckets.map(bucketOf),
    serialChain: chain,
    serialChainProfile: chain && aggregate && {
      startDepth: chain.startDepth,
      endDepth: chain.endDepth,
      totalMembers: chain.members.length,
      measuredNeurons: aggregate.neurons,
      aggregate: bucketOf(aggregate),
    },
  };
}

function bucketOf(bucket: CoreGradientDepthBucket): GradientDepthBucket {
  return {
    ...bucket,
    zeroDerivativeSquashes: Object.fromEntries(bucket.zeroDerivativeSquashes),
  };
}

/** The longest path from an input to each neuron, by neuron index. */
export function depthPerNeuron(creature: Creature): Int32Array {
  return Int32Array.from(coreNeuronDepths(creature));
}
