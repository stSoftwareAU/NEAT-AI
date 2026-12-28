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
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { Synapse } from "@architecture/Synapse.ts";
import { PruneConnectionOperator } from "@mutate/PruneConnectionOperator.ts";

export class SubBackCon extends PruneConnectionOperator {
  protected readonly label = "SubBackCon";

  /** A backward connection with both ends in focus. */
  protected isCandidate(synapse: Synapse, focusList?: number[]): boolean {
    if (synapse.from <= synapse.to) return false;

    return this.creature.inFocus(synapse.to, focusList) &&
      this.creature.inFocus(synapse.from, focusList);
  }

  protected override exportForPrune(): CreatureExport {
    const exported = super.exportForPrune();
    // The memetic record describes the creature before the change.
    delete exported.memetic;
    return exported;
  }
}
