/**
 * What a species gives up when it stops improving is tested in
 * `neat-ai/src/species/stagnation/tests.rs`. This is about the way there and back.
 */

import { assertEquals } from "@std/assert";
import { Creature } from "../../mod.ts";
import { Genus } from "@neat/Genus.ts";
import { SpeciesPlateauDetector } from "@neat/SpeciesPlateauDetector.ts";

const WINDOWS = { haltWindow: 3, extinctionWindow: 5 };

/** A generation of two species, of which only the second gets better. */
function generation(turn: number) {
  const genus = new Genus();
  const species = [["TANH", 1], ["LOGISTIC", 1 + turn]] as const;
  const keys = species.map(([squash, score]) => {
    const creature = Creature.fromJSON({
      input: 1,
      output: 1,
      neurons: [{ type: "output", uuid: "output-0", bias: 0, squash }],
      synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
    });
    creature.uuid = squash;
    creature.score = score;
    return genus.addCreature(creature).speciesKey;
  });
  genus.updateSpeciesStatistics();
  return { genus, keys };
}

Deno.test("SpeciesPlateauDetector - a flat species gives up its places", () => {
  const on = new SpeciesPlateauDetector({ enabled: true, ...WINDOWS });
  const off = new SpeciesPlateauDetector({ enabled: false, ...WINDOWS });
  const quotas = Array.from({ length: 7 }, (_, turn) => {
    const { genus, keys } = generation(turn);
    const places = new Map([[keys[0], 20], [keys[1], 20]]);
    for (const detector of [on, off]) detector.recordGeneration(genus);
    assertEquals(off.applyToQuotas(places), places);

    const left = on.applyToQuotas(places);
    assertEquals([...left.keys()], keys);
    return [...left.values()];
  });
  const [even, half, none] = [[20, 20], [10, 30], [0, 40]];
  assertEquals(quotas, [even, even, even, half, half, none, none]);
});
