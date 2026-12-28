import type { ConnectionOptions } from "@connectionOptions";
import type { Creature } from "@creature";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import {
  resolveStructuralMutationOptions,
  type StructuralMutationOptions,
} from "@mutate/StructuralMutationOptions.ts";

/** Adds a connection from any neuron to a later one. */
export class AddConnection extends CoreMutationOperator {
  protected readonly operator = "ADD_CONN";
  private readonly weightScale: number;

  constructor(creature: Creature, options?: StructuralMutationOptions) {
    super(creature);
    this.weightScale =
      resolveStructuralMutationOptions(options).structuralWeightScale;
  }

  /** Make one change, with `weightScale` in place of the operator's own. */
  public override mutate(
    focusList?: number[],
    { weightScale }: ConnectionOptions = { weightScale: this.weightScale },
  ): boolean {
    const options = { structuralWeightScale: weightScale };
    return this.makeOne(focusList, options).changed;
  }
}
