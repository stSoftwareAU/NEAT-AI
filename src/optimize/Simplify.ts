/** Behaviour-preserving simplification owned by the canonical Rust engine. */
import { addTag, removeTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { coreCompactCreature } from "@wasm/WasmCompactCreature.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";

export function simplify(creature: Creature): Creature | undefined {
  const result = coreCompactCreature({
    creature: creature.exportJSON(),
    mode: "simplify",
    selectionDraw: getRandomNumberGenerator().random(),
  });
  if (!result.ok || result.outcome === "noOp") return undefined;
  delete result.creature.memetic;
  addTag(result.creature, "approach", "simplified");
  removeTag(result.creature, "approach-logged");
  return Creature.fromJSON(result.creature);
}
