import type { Creature } from "@creature";
import { coreSquashOptions } from "@mutate/CoreOptions.ts";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import {
  type DeepChainSquashOptions,
  type ResolvedDeepChainSquashOptions,
  resolveDeepChainSquashOptions,
} from "@mutate/DeepChainSquashOptions.ts";
import type { SquashEffectivenessTracker } from "@neat/SquashEffectivenessTracker.ts";

/** Gives a neuron another squash. */
export class ModActivation extends CoreMutationOperator {
  protected readonly operator = "MOD_SQUASH";
  private readonly deepChain: ResolvedDeepChainSquashOptions;

  constructor(
    creature: Creature,
    private readonly tracker?: SquashEffectivenessTracker,
    options?: DeepChainSquashOptions,
  ) {
    super(creature);
    this.deepChain = resolveDeepChainSquashOptions(options);
  }

  public override mutate(focusList?: number[]): boolean {
    const options = coreSquashOptions(this.tracker, this.deepChain);
    const { changed, resquash } = this.makeOne(focusList, options);
    this.tracker?.recordResquash(this.creature, resquash);
    return changed;
  }
}
