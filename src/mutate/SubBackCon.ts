import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a connection from a later neuron to an earlier one. */
export class SubBackCon extends CoreMutationOperator {
  protected readonly operator = "SUB_BACK_CONN";
}
