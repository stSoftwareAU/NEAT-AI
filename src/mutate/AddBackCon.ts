import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Adds a connection between two neurons that are not inputs, earlier to later. */
export class AddBackCon extends CoreMutationOperator {
  protected readonly operator = "ADD_BACK_CONN";
}
