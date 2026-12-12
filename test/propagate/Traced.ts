import { assert } from "@std/assert";
import { Creature } from "../../mod.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { compactUnused } from "@compact/CompactUnused.ts";

Deno.test("Traced: compactUnused removes unused neurons from traced creature", () => {
  const json = JSON.parse(Deno.readTextFileSync("./test/data/traced.json"));

  const creature = Creature.fromJSON(json);
  creature.validate();

  const config = createBackPropagationConfig();

  const compact = compactUnused(creature.traceJSON(), config.plankConstant);
  if (compact) {
    compact.validate();
    assert(
      compact.neurons.length <= creature.neurons.length,
      "Compacted creature should have no more neurons than original",
    );
  }
});
