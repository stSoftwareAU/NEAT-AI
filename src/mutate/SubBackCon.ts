/**
 * @module
 *
 * Mutation operator that removes a connection from a later neuron to an earlier
 * one (`from > to`). Self-connections belong to SubSelfCon.
 *
 * The choice is made here on purpose: core's own SUB_BACK_CONN
 * (`Graph::back_connections` in neat-core/src/mutate.rs) still picks forward
 * connections (Issue #4464). This can move back to `CoreMutationOperator` once
 * core picks backward ones.
 */
import type { Synapse } from "@architecture/Synapse.ts";
import { PruneConnectionOperator } from "@mutate/PruneConnectionOperator.ts";

export class SubBackCon extends PruneConnectionOperator {
  /** A backward connection with both ends in focus. */
  protected isCandidate(synapse: Synapse, focusList?: number[]): boolean {
    if (synapse.from <= synapse.to) return false;

    return this.creature.inFocus(synapse.to, focusList) &&
      this.creature.inFocus(synapse.from, focusList);
  }

  protected override performMutation(focusList?: number[]): boolean {
    const changed = super.performMutation(focusList);
    if (changed) delete this.creature.memetic;
    return changed;
  }
}
