import { assertEquals } from "@std/assert";
import { Creature } from "@creature";

Deno.test("forwardOnly flag survives export/import", () => {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  creature.forwardOnly = true;

  const exported = creature.exportJSON();
  assertEquals(exported.forwardOnly, true, "forwardOnly should survive export");

  const loaded = Creature.fromJSON(exported);
  assertEquals(loaded.forwardOnly, true);
});
