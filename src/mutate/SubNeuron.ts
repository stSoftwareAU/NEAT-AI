import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Removes a hidden or constant neuron. */
export class SubNeuron extends CoreMutationOperator {
  protected readonly operator = "SUB_NODE";
}
