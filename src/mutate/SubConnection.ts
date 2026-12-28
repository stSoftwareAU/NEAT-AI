import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a connection from any neuron to a later one. */
export class SubConnection extends CoreMutationOperator {
  protected readonly operator = "SUB_CONN";
}
