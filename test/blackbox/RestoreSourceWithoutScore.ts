/**
 * A creature file can hold a memetic record without a score: an older one can lack
 * it, and a score of -Infinity is `null` in JSON. Fine tuning beside a creature
 * without a score makes nothing, so there is none to restore (Issue #4490).
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import { Creature } from "@creature";

function creature(recorded: unknown): Creature {
  const loaded = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0.5 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.2 }],
    memetic: {
      generation: 4,
      ...(recorded === undefined ? {} : { score: recorded }),
      biases: { "output-0": 0.9 },
      weights: [],
    },
  } as unknown as CreatureExport);
  loaded.score = -0.1;
  return loaded;
}

for (const recorded of [undefined, null, -Infinity]) {
  Deno.test(`restoreSource: a record whose score is ${recorded} restores nothing`, () => {
    assertEquals(restoreSource(creature(recorded)), undefined);
  });
}

Deno.test("restoreSource: a score of 0 is a score", () => {
  const restored = restoreSource(creature(0));
  assert(restored);
  assertEquals(restored.score, 0);
  assertEquals(restored.neurons[1].bias, 0.9);
});
