/**
 * @module
 *
 * A mutation operator that NEAT-AI-core carries out (Issue #4453), on its own:
 * one change, and no repair after it. Evolution gives each creature a whole
 * {@link takeMutationTurn} in one call instead.
 */
import type { Creature } from "@creature";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import type { RadioactiveInterface } from "@mutate/RadioactiveInterface.ts";
import type {
  CoreMutation,
  CoreMutationName,
  CoreMutationOptions,
} from "@wasm/WasmMutateCreature.ts";

export abstract class CoreMutationOperator implements RadioactiveInterface {
  /** The operator, as core knows it. */
  protected abstract readonly operator: CoreMutationName;

  private siteIndex = -1;

  constructor(protected readonly creature: Creature) {}

  /** What tunes the operator. */
  protected options(): CoreMutationOptions | undefined {
    return undefined;
  }

  /**
   * Index of the neuron the most recent {@link mutate} changed, or `-1` when it
   * changed nothing or the neuron went with the change.
   */
  public get lastMutationSiteIndex(): number {
    return this.siteIndex;
  }

  /** Make one change, in `focusList` when it names any neurons. */
  public mutate(focusList?: number[]): boolean {
    return this.makeOne(focusList, this.options()).changed;
  }

  protected makeOne(
    focus: number[] | undefined,
    options: CoreMutationOptions | undefined,
  ): CoreMutation {
    this.siteIndex = -1;
    const planned = [{ operator: this.operator, focus }];
    const [made] = takeMutationTurn(this.creature, planned, options).mutations;
    this.siteIndex = made.siteIndex;
    return made;
  }
}
