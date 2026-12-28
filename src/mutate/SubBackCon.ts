import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a connection using core's SUB_BACK_CONN policy. */
export class SubBackCon extends CoreMutationOperator {
  protected readonly operator = "SUB_BACK_CONN";
}
