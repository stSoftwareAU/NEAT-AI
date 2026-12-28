import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Adds a connection from a hidden neuron to itself. */
export class AddSelfCon extends CoreMutationOperator {
  protected readonly operator = "ADD_SELF_CONN";
}
