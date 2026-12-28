/**
 * @module
 *
 * A mutation operator that NEAT-AI-core carries out (Issue #4453). Core picks
 * the place, makes the change, tidies up what it stranded and leaves frozen
 * structure in place. This hands it the live creature and the random numbers,
 * and puts the answer back on the same neurons.
 */
import type { Creature } from "@creature";
import {
  applyCoreGraph,
  exportCoreGraph,
  toCoreWire,
} from "@compact/CoreGraphAdapter.ts";
import type { RadioactiveInterface } from "@mutate/RadioactiveInterface.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  coreMutateCreature,
  type CoreMutationName,
} from "@wasm/WasmMutateCreature.ts";

export abstract class CoreMutationOperator implements RadioactiveInterface {
  /** The operator, as core knows it. */
  protected abstract readonly operator: CoreMutationName;

  private siteIndex = -1;

  constructor(private readonly creature: Creature) {}

  /**
   * Index of the neuron the most recent {@link mutate} changed, or `-1` when it
   * changed nothing or the neuron went with the change.
   */
  public get lastMutationSiteIndex(): number {
    return this.siteIndex;
  }

  /** Make one change, in `focusList` when it names any neurons. */
  public mutate(focusList?: number[]): boolean {
    this.siteIndex = -1;
    const { creature } = this;
    const source = exportCoreGraph(creature);
    // It describes the creature before the change, so core would drop it.
    delete source.memetic;
    const { wire, uuidOf, fromWire } = toCoreWire(source);
    const mutation = coreMutateCreature({
      operator: this.operator,
      creature: wire,
      focus: focusList?.length
        ? focusList.map((index) => uuidOf(creature.neurons[index].id))
        : undefined,
    }, () => getRandomNumberGenerator().random());
    if (!mutation) return false;

    const site = mutation.creature.neurons.findIndex((n) =>
      n.uuid === mutation.site
    );
    applyCoreGraph(creature, fromWire(mutation.creature));
    delete creature.memetic;
    if (site >= 0) this.siteIndex = creature.input + site;
    return true;
  }
}
