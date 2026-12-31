import { assert } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import type { CrisprInterface } from "@reconstruct/CRISPR.ts";
import { verifiedRepair } from "@repair/VerifiedRepair.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/**
 * Upgrade class providing static methods to correct and apply CRISPR modifications to creatures.
 */
export class Upgrade {
  /**
   * Corrects the input size of a given creature export and returns a new creature with the corrected input size.
   *
   * Repair runs through {@link verifiedRepair}, so it fires **only** when
   * `creatureValidate()` actually fails, shouts when it does, repairs the
   * element the failing rule named rather than sweeping the whole creature, and
   * refuses its own result if that result is worse than what arrived.
   *
   * Issue #3845: it used to run unconditionally. A valid, modern creature
   * carrying grafted `IF` structure had 46 of its 26,077 synapses rewired off
   * their shared bias-1 constants and onto arbitrary input neurons — in a
   * grafted decision tree the leaf value **is** the weight on that constant, so
   * a constant leaf became an input-dependent term and the creature lost 90.7 %
   * of its score (0.3690 → 0.0344). Every champion loaded through this path
   * arrived wrecked. As the repo owner put it: *"If you're repairing that means
   * the creature is invalid in some way. We should not need to repair any
   * creature now."*
   *
   * A creature that passes `validate()` is therefore returned untouched. That is
   * the whole fleet today: 50 sampled creatures plus the cluster champion all
   * validate, so in current production this pass never fires at all.
   *
   * Issue #3848: the gate alone was never enough. A *partly* invalid creature
   * passes through it and is repaired, so the repair itself must be safe — see
   * {@link module:src/repair/VerifiedRepair} for the contract it now holds to.
   *
   * @param json - The exported creature to be corrected.
   * @param input - The new input size to be applied to the creature.
   * @returns A new Creature instance with the corrected input size.
   * @throws Will throw an error if the input size is not a positive integer or if it attempts to reduce the input size.
   * @throws {RepairError} When repair was needed and produced something worse
   *   than it was given.
   */
  static correct(
    json: CreatureExport,
    input: number,
  ): Creature {
    assert(Number.isInteger(input) && input > 0, `Invalid input size ${input}`);

    const json2 = JSON.parse(JSON.stringify(json));

    const adjIndex = input - json.input;
    assert(adjIndex >= 0, `Can only expand models ${json.input} -> ${input}`);

    json2.input = input;
    const creature = Creature.fromJSON(json2);

    verifiedRepair(creature, { pass: "Upgrade.correct" });
    return creature;
  }

  /**
   * Cleans and updates legacy CRISPR data to the latest format.
   * Converts legacy node and connection properties to the newer neuron and synapse properties.
   * Ensures the mode is set to "insert" or "append".
   *
   * @param dnaLegacy - The legacy CRISPR data to be cleaned.
   * @returns The cleaned and updated CRISPR data.
   */
  static CRISPR(dnaLegacy: CrisprInterface): CrisprInterface {
    return callNeatAi<{ dna: CrisprInterface }>("crispr.upgrade", {
      dna: dnaLegacy,
    }).dna;
  }
}
