import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a self-connection, as {@link AddSelfCon} adds. */
export class SubSelfCon extends CoreMutationOperator {
  protected readonly operator = "SUB_SELF_CONN";
}
