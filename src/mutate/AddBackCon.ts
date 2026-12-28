import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Adds a connection from a later hidden neuron to an earlier one. */
export class AddBackCon extends CoreMutationOperator {
  protected readonly operator = "ADD_BACK_CONN";
}
