import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a connection from an earlier neuron to a later one. */
export class SubBackCon extends CoreMutationOperator {
  protected readonly operator = "SUB_BACK_CONN";
}
