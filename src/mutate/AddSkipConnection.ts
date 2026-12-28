import type { Creature } from "@creature";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import {
  type ResolvedSkipConnectionOptions,
  resolveSkipConnectionOptions,
  type SkipConnectionOptions,
} from "@mutate/SkipConnectionOptions.ts";

/**
 * Adds a connection around the longest run of neurons in single file
 * (Issue #3973).
 */
export class AddSkipConnection extends CoreMutationOperator {
  protected readonly operator = "ADD_SKIP_CONN";
  private readonly skip: ResolvedSkipConnectionOptions;

  constructor(creature: Creature, options?: SkipConnectionOptions) {
    super(creature);
    this.skip = resolveSkipConnectionOptions(options);
  }

  protected override options() {
    return this.skip;
  }
}
