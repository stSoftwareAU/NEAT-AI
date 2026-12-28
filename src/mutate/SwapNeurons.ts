import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";

/** Swaps the squash and bias of two hidden neurons. */
export class SwapNeurons extends CoreMutationOperator {
  protected readonly operator = "SWAP_NODES";
}
