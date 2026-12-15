import { assert } from "@std/assert";
import type { ConnectionOptions } from "@connectionOptions";
import type { Neuron } from "@architecture/Neuron.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { Synapse } from "@architecture/Synapse.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import { AbstractMutationOperator } from "@mutate/AbstractMutationOperator.ts";
import { clampAndTrack } from "@utils/OverflowGuardStats.ts";
import type { Creature } from "@creature";
import {
  type ResolvedStructuralMutationOptions,
  resolveStructuralMutationOptions,
  type StructuralMutationOptions,
} from "@mutate/StructuralMutationOptions.ts";

/**
 * Maximum number of rejection sampling attempts before falling back to
 * the full available-connections list. Keeps the expected cost well
 * below the O(N²) full-scan for sparse networks.
 */
const MAX_REJECTION_ATTEMPTS = 20;

export class AddConnection extends AbstractMutationOperator {
  /**
   * Issue #3970: identity-initialised structural mutation. Supplies the
   * default weight scale for the main mutation path; a caller that passes
   * explicit {@link ConnectionOptions} still wins. Defaults reproduce the
   * historical behaviour exactly.
   */
  private readonly structural: ResolvedStructuralMutationOptions;

  constructor(creature: Creature, options?: StructuralMutationOptions) {
    super(creature);
    this.structural = resolveStructuralMutationOptions(options);
  }

  /**
   * Add a connection between two neurons.
   *
   * @param focusList - The list of focus indices.
   * @param options - The options for the connection.
   * @param options.weightScale - A scaling factor for the weight of the
   *   connection; defaults to the structural mutation weight scale.
   */
  public override mutate(
    focusList?: number[],
    options: ConnectionOptions = {
      weightScale: this.structural.structuralWeightScale,
    },
  ): boolean {
    // Issue #4260: guard frozen structure, as the base `mutate()` does.
    return this.guardFrozenStructure(() =>
      this.addConnection(focusList, options)
    );
  }

  private addConnection(
    focusList: number[] | undefined,
    options: ConnectionOptions,
  ): boolean {
    // Issue #3971: this operator overrides `mutate()`, so it clears the site
    // itself rather than relying on the base class.
    this.noteMutationSite(-1);

    const enforceForwardOnly = this.creature.forwardOnly === true;

    if (enforceForwardOnly) {
      // Forward-only invariant: neuron indices must be consistent.
      for (let i = 0; i < this.creature.neurons.length; i++) {
        if (this.creature.neurons[i].index !== i) {
          throw new TopologyError(
            `[AddConnection] Corrupt creature: neuron.index mismatch at neurons[${i}] ` +
              `(neuron.index=${this.creature.neurons[i].index}).`,
            "INVALID_STATE",
          );
        }
      }
    }

    // Issue #1587: Use rejection sampling for the simple case (no focusList).
    // Randomly pick (from, to) pairs and check validity in O(1) instead of
    // building the full O(N²) available-connections list.
    const hasFocus = focusList !== undefined && focusList.length > 0;

    if (!hasFocus) {
      const result = this.tryRejectionSampling(options);
      if (result !== undefined) {
        return result;
      }
      // Rejection sampling exhausted attempts — fall through to full scan.
    }

    // Full scan path: build the complete available-connections list.
    // Used when rejection sampling fails (dense network), or when a
    // focusList restricts the candidates.
    return this.fullScanMutate(focusList, options, enforceForwardOnly);
  }

  /**
   * Issue #1587: Rejection sampling — randomly pick neuron pairs and check
   * if they form a valid new connection. Returns `true` if a connection was
   * added, `false` if no connections are possible (fully connected), or
   * `undefined` if sampling was exhausted and the caller should fall back
   * to the full scan.
   */
  private tryRejectionSampling(
    options: ConnectionOptions,
  ): boolean | undefined {
    const neurons = this.creature.neurons;
    const inputCount = this.creature.input;
    const neuronCount = neurons.length;
    const rng = getRandomNumberGenerator();

    // Build list of valid "to" neuron indices (exclude constant neurons
    // and input neurons, which cannot be targets). Issue #4260: a frozen
    // neuron keeps its set of inward synapses, so it is never a target.
    const validToIndices: number[] = [];
    for (let i = inputCount; i < neuronCount; i++) {
      if (neurons[i].type !== "constant" && !neurons[i].frozen) {
        validToIndices.push(i);
      }
    }

    if (validToIndices.length === 0) {
      return false;
    }

    for (let attempt = 0; attempt < MAX_REJECTION_ATTEMPTS; attempt++) {
      // Pick a random "to" neuron from valid targets.
      const toIndex =
        validToIndices[Math.floor(rng.random() * validToIndices.length)];

      // Pick a random "from" neuron with forward ordering (from < to),
      // matching the constraint used by computeAvailableConnections().
      if (toIndex === 0) continue;
      const fromIndex = Math.floor(rng.random() * toIndex);

      // Check if this connection already exists (O(1) lookup).
      if (this.creature.hasConnection(fromIndex, toIndex)) {
        continue;
      }

      // Valid pair found — create the connection. Clamp proactively
      // (Issue #2421); Synapse.randomWeight is already bounded but future
      // callers may override `weightScale` to a large value.
      const weight = clampAndTrack(
        Synapse.randomWeight(options.weightScale),
        "mutation.synapse",
        "AddConnection",
      );
      this.creature.connect(fromIndex, toIndex, weight);
      delete this.creature.memetic;
      // Issue #3971: the target of the new synapse is the mutation site.
      this.noteMutationSite(toIndex);
      return true;
    }

    // Exhausted attempts — signal caller to fall back to full scan.
    return undefined;
  }

  /**
   * Original full-scan approach: builds the complete list of available
   * connections and selects from it. Used as fallback from rejection
   * sampling, and always used when a focusList is active.
   */
  private fullScanMutate(
    focusList: number[] | undefined,
    options: ConnectionOptions,
    enforceForwardOnly: boolean,
  ): boolean {
    const neurons = this.creature.neurons;
    const availablePairs = this.creature.getAvailableConnections(focusList);

    const available: [number, number, Neuron, Neuron][] = [];
    for (const [fromIndx, toIndx] of availablePairs) {
      const neuronFrom = neurons[fromIndx];
      const neuronTo = neurons[toIndx];
      // Issue #4260: a frozen neuron keeps its set of inward synapses, so it
      // is never a target; `guardFrozenStructure` stays as the backstop.
      if (neuronTo.frozen) continue;
      available.push([fromIndx, toIndx, neuronFrom, neuronTo]);
    }

    if (available.length === 0) {
      return false;
    }

    const pair = available[
      Math.floor(getRandomNumberGenerator().random() * available.length)
    ];
    const fromIndex = pair[0];
    const toIndex = pair[1];

    if (enforceForwardOnly) {
      assert(
        fromIndex < toIndex,
        `[AddConnection] Forward-only violation: attempted to connect ${fromIndex} -> ${toIndex}`,
      );
    }

    const weight = clampAndTrack(
      Synapse.randomWeight(options.weightScale),
      "mutation.synapse",
      "AddConnection",
    );
    this.creature.connect(fromIndex, toIndex, weight);
    delete this.creature.memetic;
    // Issue #3971: the target of the new synapse is the mutation site.
    this.noteMutationSite(toIndex);
    return true;
  }

  protected performMutation(_focusList?: number[]): boolean {
    // AddConnection overrides mutate() directly due to extra options parameter.
    // This method is never called.
    throw new TopologyError("unreachable", "INVALID_STATE");
  }
}
