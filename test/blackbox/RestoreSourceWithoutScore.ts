/**
 * A creature file can hold a memetic record without a usable score: an older one
 * has none, and a score of -Infinity is `null` in JSON. The creature still
 * restores (Issue #4490).
 */
import { assert, assertEquals } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import { Creature } from "@creature";

function creature(recorded: unknown, score?: number): Creature {
  const loaded = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0.5 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.2 }],
    tags: [{ name: "score", value: "-0.1" }],
    memetic: {
      generation: 4,
      ...(recorded === undefined ? {} : { score: recorded }),
      biases: { "output-0": 0.9 },
      weights: [],
    },
  } as unknown as CreatureExport);
  loaded.score = score;
  return loaded;
}

for (const recorded of [undefined, null, -Infinity]) {
  Deno.test(`restoreSource: a record whose score is ${recorded} still restores`, () => {
    const restored = restoreSource(creature(recorded, -0.1));
    assert(restored);
    assertEquals(restored.neurons[1].bias, 0.9);
    assertEquals(getTag(restored, "score"), "-0.1");
    assertEquals(restored.memetic?.score as unknown, recorded);
    assertEquals(restored.score as unknown, recorded);
  });
}

Deno.test("restoreSource: with no score at all there is nothing to go back to", () => {
  assertEquals(restoreSource(creature(null)), undefined);
});
