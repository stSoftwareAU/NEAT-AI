import { assert } from "@std/assert";
import type { Creature } from "@creature";
import type { Synapse } from "@architecture/Synapse.ts";
import {
  DEFAULT_WEIGHT_REGULARISATION_CONFIG,
  type RequiredWeightRegularisationConfig,
} from "@config/WeightRegularisationConfig.ts";
import { connectionKey } from "@creature/CreatureTopology.ts";
import {
  getRandomNumberGenerator,
  type RandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { AbstractMutationOperator } from "@mutate/AbstractMutationOperator.ts";
import { clampAndTrack } from "@utils/OverflowGuardStats.ts";
import { OUTLIER_REPAIR_SHARE } from "@mutate/MagnitudeOutlierRepair.ts";
import {
  pickOutlier,
  shrinkOutlier,
} from "@wasm/WasmMagnitudeOutlierRepair.ts";

/**
 * Upper bound on the number of (synapse, modification) draws attempted by a
 * single {@link ModWeight.performMutation} call before giving up.
 *
 * Issue #2383: Some draws cannot produce an observable weight change — for
 * example when the chosen synapse is already clamped at `maxAbsoluteWeight`
 * and the random modification has the same sign, or when the current weight
 * magnitude is so large that `currentWeight + modification` rounds back to
 * `currentWeight` under IEEE-754 precision. Rather than wasting the mutation
 * slot and emitting noisy telemetry, we retry a bounded number of times with
 * fresh random draws before returning false.
 */
const MOD_WEIGHT_MAX_RETRIES = 8;

/**
 * Mutation operator that modifies synapse weights.
 *
 * Issue #1309: Enhanced with weight regularisation to prevent extreme values
 * that cause brittleness. Supports:
 * - Hard limits on maximum absolute weight
 * - Hard limits on maximum weight change per mutation
 * - L2-style regularisation biasing towards smaller weights
 * - Small change preference reducing mutation magnitude
 *
 * Issue #2383: When a single draw would produce a silent no-op (clamped at
 * the weight boundary, or rounded away by floating-point precision), the
 * operator retries with a fresh synapse/modification up to a small budget
 * before giving up. Any non-empty synapse set should almost always yield an
 * observable change.
 *
 * Issue #4306: When a candidate synapse carries a weight beyond
 * `maxAbsoluteWeight`, about half of the calls walk one such weight down a
 * decade towards the limit instead of mutating normally. See
 * {@link ModWeight.repairOutlier}.
 */
export class ModWeight extends AbstractMutationOperator {
  private config: RequiredWeightRegularisationConfig;

  /**
   * Creates a new ModWeight mutation operator.
   *
   * @param creature - The creature to mutate
   * @param config - Optional weight regularisation configuration.
   *                 If not provided, uses sensible defaults.
   */
  constructor(
    creature: Creature,
    config?: RequiredWeightRegularisationConfig,
  ) {
    super(creature);
    this.config = config ?? DEFAULT_WEIGHT_REGULARISATION_CONFIG;
  }

  /**
   * Mutates a synapse weight with optional regularisation.
   */
  protected performMutation(focusList?: number[]): boolean {
    let relevantConnections: Synapse[];

    if (!focusList || focusList.length === 0) {
      // No focus - use all non-frozen connections
      relevantConnections = this.creature.synapses.filter((s) => !s.frozen);
    } else {
      // Single-pass: build result directly, deduplicate via Set<number>,
      // and check frozen status inline. Eliminates 2 intermediate allocations
      // (Set<Synapse> → Array.from → .filter) per mutation call. (Issue #2124)
      const seen = new Set<number>();
      const neuronCount = this.creature.neurons.length;
      relevantConnections = [];
      for (const focusIndex of focusList) {
        for (const syn of this.creature.outwardConnections(focusIndex)) {
          if (!syn.frozen) {
            const key = connectionKey(
              neuronCount,
              syn.from,
              syn.to,
              syn.type,
            );
            if (!seen.has(key)) {
              seen.add(key);
              relevantConnections.push(syn);
            }
          }
        }
        for (const syn of this.creature.inwardConnections(focusIndex)) {
          if (!syn.frozen) {
            const key = connectionKey(
              neuronCount,
              syn.from,
              syn.to,
              syn.type,
            );
            if (!seen.has(key)) {
              seen.add(key);
              relevantConnections.push(syn);
            }
          }
        }
      }
    }

    if (relevantConnections.length === 0) {
      return false;
    }

    const rng = getRandomNumberGenerator();
    if (this.repairOutlier(relevantConnections, rng)) {
      return true;
    }

    // Issue #2383: Retry on silent no-op. A single draw can fail to produce
    // an observable weight change when the synapse is clamped at the weight
    // boundary or when floating-point precision rounds the modification away.
    // Retry with a fresh synapse and a fresh random modification up to a
    // small budget before giving up. Even with a single synapse a retry can
    // succeed because the fresh random draw may produce a modification in
    // the opposite direction.
    for (let attempt = 0; attempt < MOD_WEIGHT_MAX_RETRIES; attempt++) {
      const indx = Math.floor(rng.random() * relevantConnections.length);
      const connection = relevantConnections[indx];

      // Issue #2421: Proactively clamp the computed weight before assignment
      // so that a runaway value cannot escape this operator even if
      // regularisation limits were misconfigured or disabled.
      const newWeight = clampAndTrack(
        this.calculateRegularisedWeight(connection.weight),
        "mutation.weight",
        "ModWeight",
      );

      if (newWeight !== connection.weight) {
        connection.weight = newWeight;
        assert(Number.isFinite(connection.weight), "weight must be a number");
        return true;
      }
    }

    return false;
  }

  /**
   * Issue #4306: walks one out-of-range weight back towards
   * `maxAbsoluteWeight`, one decade per call.
   *
   * The regularised path snaps an out-of-range weight straight to the limit,
   * which is likely to change the output and be rejected by selection. So
   * when a candidate is beyond the limit, {@link OUTLIER_REPAIR_SHARE} of the
   * calls repair one of them instead, and the rest mutate normally. The pick
   * is weighted in core by the decades each weight still sits above the limit
   * ({@link pickOutlier}), so a lone 9e15 is not drowned out by thousands of
   * values just beyond it. Frozen synapses are never candidates, because
   * `relevantConnections` excludes them.
   *
   * Draws no random number when no candidate is out of range, so creatures in
   * range keep their seeded behaviour.
   *
   * @param relevantConnections - The candidate synapses for this mutation.
   * @param rng - The random number generator for this mutation.
   * @returns true when an outlier was repaired, false otherwise.
   */
  private repairOutlier(
    relevantConnections: Synapse[],
    rng: RandomNumberGenerator,
  ): boolean {
    if (!this.config.enabled) return false;
    const limit = this.config.maxAbsoluteWeight;
    if (!Number.isFinite(limit)) return false;

    const outliers = relevantConnections.filter((s) =>
      Math.abs(s.weight) > limit
    );
    if (outliers.length === 0) return false;

    if (rng.random() >= OUTLIER_REPAIR_SHARE) return false;

    const outlier = outliers[
      pickOutlier(outliers.map((s) => s.weight), limit, rng.random())
    ];
    outlier.weight = shrinkOutlier(outlier.weight, limit);
    delete this.creature.uuid;
    return true;
  }

  /**
   * Calculates a new regularised weight value.
   *
   * Issue #1309: Implements weight regularisation with:
   * 1. L2-style bias towards smaller weights
   * 2. Small change preference
   * 3. Hard limits on maximum absolute weight
   * 4. Hard limits on maximum weight change
   *
   * @param currentWeight - The current weight value
   * @returns The new regularised weight value
   */
  private calculateRegularisedWeight(currentWeight: number): number {
    // If regularisation is disabled, use original logic
    if (!this.config.enabled) {
      return this.calculateUnregularisedWeight(currentWeight);
    }

    // Step 1: Calculate base modification using original quantum logic
    const weightMagnitude = Math.abs(currentWeight);
    let quantum = 1;

    if (weightMagnitude >= 1) {
      // Find the largest power of 10 smaller than the weightMagnitude
      quantum = Math.pow(10, Math.floor(Math.log10(weightMagnitude)));
    }

    // Step 2: Apply small change preference if enabled
    if (this.config.preferSmallChanges) {
      // Scale down the quantum based on smallChangeScale
      // This biases mutations towards smaller changes
      quantum *= this.config.smallChangeScale;
    }

    // Step 3: Generate modification with L2 regularisation
    let modification = this.generateL2RegularisedModification(
      currentWeight,
      quantum,
    );

    // Step 4: Enforce maximum weight change limit
    if (Math.abs(modification) > this.config.maxWeightChange) {
      modification = Math.sign(modification) * this.config.maxWeightChange;
    }

    // Step 5: Calculate and clamp the new weight
    let newWeight = currentWeight + modification;

    // Step 6: Enforce maximum absolute weight limit
    if (Math.abs(newWeight) > this.config.maxAbsoluteWeight) {
      newWeight = Math.sign(newWeight) * this.config.maxAbsoluteWeight;
    }

    return newWeight;
  }

  /**
   * Generates a modification biased by L2 regularisation.
   *
   * L2 regularisation penalises large weight magnitudes, encouraging
   * weights to move towards zero. The strength of this effect is
   * controlled by l2Strength (0 = no effect, 1 = strong pull to zero).
   *
   * @param currentWeight - The current weight value
   * @param quantum - The base magnitude for the modification
   * @returns The regularised modification value
   */
  private generateL2RegularisedModification(
    currentWeight: number,
    quantum: number,
  ): number {
    const rng = getRandomNumberGenerator();
    // Base random modification
    const baseModification = (rng.random() * 2 - 1) * quantum;

    if (this.config.l2Strength <= 0) {
      return baseModification;
    }

    // L2 regularisation: create a bias towards zero
    // The pull towards zero is proportional to the current weight magnitude
    // and the l2Strength parameter
    const l2Pull = -currentWeight * this.config.l2Strength * rng.random();

    // Blend the base modification with the L2 pull
    // Higher l2Strength means more influence from the pull towards zero
    const blendFactor = this.config.l2Strength;
    const modification = baseModification * (1 - blendFactor) +
      l2Pull * blendFactor;

    return modification;
  }

  /**
   * Calculates weight modification using the original unregularised logic.
   *
   * This preserves backward compatibility when regularisation is disabled.
   *
   * @param currentWeight - The current weight value
   * @returns The new weight value
   */
  private calculateUnregularisedWeight(currentWeight: number): number {
    const weightMagnitude = Math.abs(currentWeight);
    let quantum = 1;

    if (weightMagnitude >= 1) {
      // Find the largest power of 10 smaller than the weightMagnitude
      quantum = Math.pow(10, Math.floor(Math.log10(weightMagnitude)));
    }

    // Generate a random modification value based on the quantum
    const modification = (getRandomNumberGenerator().random() * 2 - 1) *
      quantum;

    return currentWeight + modification;
  }
}
