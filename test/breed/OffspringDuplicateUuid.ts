import { assertThrows } from "@std/assert";
import { Offspring } from "@architecture/Offspring.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { Creature } from "../../mod.ts";

/**
 * Issue #2086: duplicate hidden `uuid` values break UUID-only export and import,
 * and neither twin can be paired with the other parent's neuron.
 */
Deno.test("a parent with duplicate hidden UUIDs is refused by name", () => {
  const [mother, father] = [1, 2].map(() =>
    new Creature(2, 1, { layers: [{ count: 2 }] })
  );
  mother.neurons[mother.input].uuid = "twin";
  mother.neurons[mother.input + 1].uuid = "twin";
  assertThrows(
    () => Offspring.breed(mother, father),
    TopologyError,
    "Duplicate neuron UUID twin",
  );
});
