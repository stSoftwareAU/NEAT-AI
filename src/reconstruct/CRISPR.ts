/**
 * @module
 *
 * Designed changes to a creature. The library does the work, in
 * `neat-ai/src/crispr/` (Issue #4506); what is here hands it the live creature and
 * puts the answer back on the same neurons.
 */
import type { TagsInterface } from "@stsoftware/tags/mod";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { Creature } from "@creature";
import { toMutationWire } from "@mutate/MutationTurn.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi, callNeatAiAbout } from "@utils/NeatAiLibrary.ts";
import { plain } from "@utils/PlainJson.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";
import {
  passesProducerCompileGate,
  withProducerStep,
} from "@wasm/ProducerCompileGuard.ts";

/**
 * Recommended `index` for the first output neuron in append-mode CRISPR DNA
 * (Issue #2509).
 *
 * `append()` computes `adjustIndx = firstNetworkOutputIndex - firstDnaOutputIndex +
 * dna.neurons.length` so any `fromRelative` / `toRelative` value `R` resolves
 * to network index `R + adjustIndx`. Picking a large, conventional anchor for
 * `firstDnaOutputIndex` keeps `R` values readable: with the recommended
 * `100000`, `fromRelative: 99999` reaches one slot below the first new
 * neuron — i.e. the **last** previously-existing output that has just been
 * demoted to hidden — and `fromRelative: 99998` reaches the second-last,
 * and so on.
 *
 * Authors are free to use any anchor (`DNA-SANE.json` and `DNA-VOLUME.json`
 * use `1000`), but new DNA should prefer `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX`
 * for consistency.
 */
export const CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX = 100_000;

/**
 * Convenience constant: `fromRelative` value that resolves to the demoted
 * previous `output-0` neuron when the DNA uses the recommended
 * `firstDnaOutputIndex = CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX` (Issue #2509).
 *
 * Equivalent to `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX - 1`. To reference the
 * second-last demoted output use `CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX - 2`,
 * and so on.
 *
 * Use this in append-mode DNA where exactly one previous output is being
 * demoted and you want the new `output-0` to read from it. See
 * `docs/CRISPR_GUIDE.md` for the full append+demote pattern.
 */
export const FROM_RELATIVE_DEMOTED_OUTPUT =
  CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX - 1;

/**
 * Interface representing the structure of the CRISPR modification data.
 */
export interface CrisprInterface extends TagsInterface {
  /**
   * Unique identifier for the CRISPR modification.
   */
  id: string;

  /**
   * Mode of modification - can be either "insert" or "append".
   */
  mode: "insert" | "append";

  /**
   * Array of neurons to be modified or added.
   */
  neurons?: {
    /**
     * Unique identifier for the neuron.
     */
    id?: number;

    /**
     * Stable UUID for the neuron. Used by UUID-based alias resolution
     * to map human-readable labels to actual neuron UUIDs.
     */
    uuid?: string;

    /**
     * Index position of the neuron in the network.
     */
    index?: number;

    /**
     * Type of the neuron - can be either "output" or "hidden".
     */
    type: "output" | "hidden";

    /**
     * Activation function of the neuron.
     */
    squash: string;

    /**
     * Bias value for the neuron.
     */
    bias: number;

    /**
     * Optional comment for the neuron.
     */
    comment?: string;
  }[];

  /**
   * Array of synapses to be modified or added.
   */
  synapses: {
    /**
     * Index of the source neuron.
     */
    from?: number;

    /**
     * Relative index of the source neuron.
     */
    fromRelative?: number;

    /**
     * Runtime ID of the source neuron.
     */
    fromId?: number;

    /**
     * Stable wire-format source endpoint UUID (matches neuron `uuid` / `input-N` / `output-N`).
     */
    fromUUID?: string;

    /**
     * Index of the destination neuron.
     */
    to?: number;

    /**
     * Relative index of the destination neuron.
     */
    toRelative?: number;

    /**
     * Runtime ID of the destination neuron.
     */
    toId?: number;

    /**
     * Stable wire-format destination endpoint UUID.
     */
    toUUID?: string;

    /**
     * Weight of the synapse.
     */
    weight: number;

    /**
     * Type of the synapse - can be "positive", "negative", or "condition".
     */
    type?: "positive" | "negative" | "condition";

    /**
     * Optional comment for the synapse.
     */
    comment?: string;
  }[];
}

/** Why the library leaves a piece of DNA out. */
export interface RefusedDNA {
  code: string;
  message: string;
}

/**
 * CRISPR Class
 *
 * This class provides methods for targeted genetic modifications to the AI entities,
 * inspired by the CRISPR gene-editing technology.
 */
export class CRISPR {
  private creature: Creature;

  /**
   * Constructor for the CRISPR class.
   * @param creature - The creature instance to apply modifications on.
   */
  constructor(creature: Creature) {
    // shallowClone preserves runtime neuron ids; public exportJSON omits ids and
    // would remap ids on re-import, breaking CRISPR DNA fromId/toId resolution.
    this.creature = creature.shallowClone();
  }

  /**
   * Static method to edit aliases in the CRISPR DNA.
   *
   * Supports two alias map types:
   * - `Record<number, number>`: remaps numeric `neuron.id`, `synapse.fromId`, and `synapse.toId`
   * - `Record<string, string>`: remaps UUID-based `neuron.uuid`, `synapse.fromUUID`, and `synapse.toUUID`
   *
   * @param dna - The CRISPR DNA to edit.
   * @param aliases - A record of aliases to replace in the DNA.
   * @returns The edited CRISPR DNA.
   */
  static editAliases(
    dna: CrisprInterface,
    aliases: Record<number, number> | Record<string, string>,
  ): CrisprInterface {
    return callNeatAi<{ dna: CrisprInterface }>("crispr.rename", {
      dna,
      aliases,
    }).dna;
  }

  /**
   * Applies the CRISPR DNA modifications to the creature.
   *
   * The creature that comes back is the one given to the constructor when the DNA
   * is in it already, or cannot be used. The log says why it cannot.
   *
   * @param dna - The CRISPR DNA to apply.
   * @returns The modified creature.
   */
  cleaveDNA(dna: CrisprInterface): Creature {
    CreatureUtil.makeUUID(this.creature);
    const modified = this.creature.shallowClone();
    const { wire, putBack } = toMutationWire(modified, false);
    const { answer, creatures } = callNeatAiAbout<{
      skipped?: RefusedDNA;
      ids?: Record<string, number>;
    }>("crispr.apply", wire, {
      dna: plain(dna),
      ids: modified.neurons.slice(modified.input).map(({ id }) => id),
      seed: seedForElsewhere(),
    });
    if (answer.skipped) return this.skip(dna, answer.skipped);
    const [changed] = creatures;
    if (!changed) return this.creature;
    putBack(changed, answer.ids);
    modified.tags = changed.tags;

    // Issue #2671: WASM compile sanity gate. Hand-crafted CRISPR injections
    // can construct creatures that are valid yet trap inside the WASM
    // constructor.
    // Issue #2685: Attribute the rejection to the CRISPR sub-step the
    // injection used (`append`, `insert`) so the histogram tracks the specific
    // operator.
    const compiles = withProducerStep(
      `CRISPR.${dna.mode ?? "default"}:${dna.id}`,
      () => passesProducerCompileGate(modified, "CRISPR"),
    );
    if (!compiles) {
      return this.skip(dna, {
        code: "WASM_COMPILE_FAILED",
        message:
          "modified creature fails WASM compile probe; reverting to original.",
      });
    }
    CreatureUtil.makeUUID(modified);
    return modified;
  }

  /** The creature as it was, after a line in the log about `dna`. */
  private skip(dna: CrisprInterface, { code, message }: RefusedDNA): Creature {
    const id = typeof dna?.id === "string" && dna.id.trim()
      ? dna.id
      : "<missing-or-invalid id>";
    getLogger().warn(`CRISPR '${id}' skipped (${code}): ${message}`);
    return this.creature;
  }
}
