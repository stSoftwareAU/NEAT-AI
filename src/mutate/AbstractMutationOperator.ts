import type { Creature } from "@creature";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import type { RadioactiveInterface } from "@mutate/RadioactiveInterface.ts";
import {
  captureFrozenStructure,
  findFrozenStructureViolation,
} from "@architecture/FrozenStructure.ts";
import { restoreCreatureFromSnapshot } from "@architecture/RestoreCreatureSnapshot.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Abstract base class for mutation operators.
 *
 * Provides the shared creature reference and common helper methods used across
 * all mutation operators. Subclasses implement `performMutation()` with their
 * mutation-specific logic.
 *
 * Issue #1396: Extracts shared patterns from 12 mutation operator files to
 * reduce duplication and ensure consistent behaviour.
 *
 * Issue #4260: `mutate()` also guards frozen structure. `frozen` stops bias and
 * weight mutation; this guard makes every operator leave a frozen neuron, and
 * every frozen synapse, in place, so a structural edit cannot rewrite what the
 * caller froze.
 */
export abstract class AbstractMutationOperator implements RadioactiveInterface {
  protected readonly creature: Creature;

  /**
   * Issue #3971: neuron index the most recent mutation changed, or `-1` when
   * this operator names no site. Reset before every `mutate()` so a stale site
   * from an earlier call can never be attributed to a later mutation.
   */
  private siteIndex = -1;

  constructor(creature: Creature) {
    this.creature = creature;
  }

  /**
   * Index of the neuron the most recent {@link mutate} call changed, or `-1`
   * when unknown. Read by the per-operator telemetry to bucket the mutation by
   * depth (Issue #3971).
   */
  public get lastMutationSiteIndex(): number {
    return this.siteIndex;
  }

  /**
   * Record the neuron index this mutation changed. Called by subclasses at the
   * point the change is committed, using the **post-mutation** index.
   *
   * @param index - Neuron index of the mutation site.
   */
  protected noteMutationSite(index: number): void {
    this.siteIndex = index;
  }

  /**
   * Implements RadioactiveInterface.mutate().
   * Delegates to the subclass-specific `performMutation()`.
   *
   * Issue #4260: when the creature has frozen neurons or synapses, the creature
   * is snapshotted first and, if the mutation left any of them out of place
   * (see `findFrozenStructureViolation`), restored from the snapshot and
   * reported as unchanged (`false`). A creature with nothing frozen takes the
   * original path with no snapshot.
   */
  public mutate(focusList?: number[]): boolean {
    this.siteIndex = -1;
    return this.guardFrozenStructure(() => this.performMutation(focusList));
  }

  /**
   * Issue #4260: run `mutation`, and undo it when it leaves a frozen neuron or
   * frozen synapse out of place. An operator that overrides `mutate()` (for an
   * extra options parameter) routes its own body through here so the guard
   * still applies.
   *
   * @param mutation - The mutation body; returns true when it changed the creature.
   * @returns The body's result, or `false` when it was reverted.
   */
  protected guardFrozenStructure(mutation: () => boolean): boolean {
    const frozen = captureFrozenStructure(this.creature);
    if (!frozen) return mutation();

    const snapshot = this.creature.shallowClone();
    const changed = mutation();
    const violation = findFrozenStructureViolation(this.creature, frozen);
    if (violation === undefined) return changed;

    getLogger().debug(
      `[${this.constructor.name}] mutation reverted: ${violation}`,
    );
    restoreCreatureFromSnapshot(this.creature, snapshot);
    this.siteIndex = -1;
    return false;
  }

  /**
   * Subclasses implement this with their mutation-specific logic.
   *
   * @param focusList - Optional list of neuron indices to focus on.
   * @returns true if the mutation changed the creature, false otherwise.
   */
  protected abstract performMutation(focusList?: number[]): boolean;

  /**
   * Selects a random hidden neuron index, respecting focus list constraints.
   *
   * This pattern is shared by SwapNeurons and other operators that need to
   * select a random hidden neuron. It uses attempt-based retry with focus
   * relaxation.
   *
   * @param focusList - Optional focus list for neuron selection.
   * @param maxAttempts - Maximum number of selection attempts (default 12).
   * @param relaxAfter - After this many attempts, relax focus constraint (default 6).
   * @returns The selected neuron index, or -1 if no valid neuron found.
   */
  protected selectRandomHiddenNeuronIndex(
    focusList?: number[],
    maxAttempts = 12,
    relaxAfter = 6,
  ): number {
    const creature = this.creature;
    const rng = getRandomNumberGenerator();
    const hiddenCount = creature.neurons.length - creature.input -
      creature.output;
    if (hiddenCount <= 0) return -1;

    for (let attempts = 0; attempts < maxAttempts; attempts++) {
      const index = Math.floor(rng.random() * hiddenCount) + creature.input;
      const neuron = creature.neurons[index];
      if (neuron.type !== "hidden") continue;
      if (
        !creature.inFocus(index, focusList) && attempts < relaxAfter
      ) {
        continue;
      }
      return index;
    }
    return -1;
  }

  /**
   * Selects a random non-input neuron index (hidden or output), skipping
   * constants and respecting focus constraints.
   *
   * This pattern is shared by ModBias and ModActivation which select from
   * all non-input neurons.
   *
   * @param focusList - Optional focus list for neuron selection.
   * @param maxAttempts - Maximum number of selection attempts (default 12).
   * @param relaxAfter - After this many attempts, relax focus constraint (default 6).
   * @returns The selected neuron index, or -1 if no valid neuron found.
   */
  protected selectRandomNonInputNeuronIndex(
    focusList?: number[],
    maxAttempts = 12,
    relaxAfter = 6,
  ): number {
    const creature = this.creature;
    const rng = getRandomNumberGenerator();

    for (let attempts = 0; attempts < maxAttempts; attempts++) {
      const index = Math.floor(
        rng.random() * (creature.neurons.length - creature.input) +
          creature.input,
      );
      const neuron = creature.neurons[index];
      if (neuron.type === "constant") continue;
      if (
        !creature.inFocus(index, focusList) && attempts < relaxAfter
      ) {
        continue;
      }
      return index;
    }
    return -1;
  }
}
