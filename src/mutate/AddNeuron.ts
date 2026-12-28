import type { Creature } from "@creature";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import {
  type ResolvedStructuralMutationOptions,
  resolveStructuralMutationOptions,
  type StructuralMutationOptions,
} from "@mutate/StructuralMutationOptions.ts";

/** Adds a hidden neuron, between any neuron and a later one. */
export class AddNeuron extends CoreMutationOperator {
  protected readonly operator = "ADD_NODE";
  private readonly structural: ResolvedStructuralMutationOptions;

  constructor(creature: Creature, options?: StructuralMutationOptions) {
    super(creature);
    this.structural = resolveStructuralMutationOptions(options);
  }

  protected override options() {
    return this.structural;
  }
}
