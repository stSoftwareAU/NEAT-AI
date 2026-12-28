/**
 * @module
 *
 * Mutation operator that removes a feed-forward connection from the network.
 * See {@link module:src/mutate/PruneConnectionOperator} for the removal.
 */
import type { Synapse } from "@architecture/Synapse.ts";
import { PruneConnectionOperator } from "@mutate/PruneConnectionOperator.ts";

export class SubConnection extends PruneConnectionOperator {
  protected readonly label = "SubConnection";

  /** A forward connection with either end in focus. */
  protected isCandidate(synapse: Synapse, focusList?: number[]): boolean {
    // Self and back connections belong to SubSelfCon / SubBackCon.
    if (synapse.to <= synapse.from) return false;

    return this.creature.inFocus(synapse.to, focusList) ||
      this.creature.inFocus(synapse.from, focusList);
  }
}
