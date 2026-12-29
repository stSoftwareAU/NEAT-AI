/**
 * What `Offspring.breed` does around NEAT-AI-core's crossover: it prepares the
 * parents and makes a live creature of the child. Which child two parents have
 * is core's to test, and `test/breed/RustCrossoverParity.ts` replays core's
 * recorded children through here.
 */
import { assert, assertEquals, assertMatch, assertThrows } from "@std/assert";
import { Offspring } from "@architecture/Offspring.ts";
import { Creature } from "@creature";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

for (const [input, output] of [[3, 1], [2, 2]]) {
  Deno.test(`parents of ${input} inputs and ${output} outputs do not fit 2 and 1`, () => {
    assertThrows(
      () => Offspring.breed(new Creature(2, 1), new Creature(input, output)),
      Error,
      "same species",
    );
  });
}

Deno.test("large parents have a whole child, and stay as they were", async () => {
  await initWasmForTests();
  setRandomNumberGenerator(createSeededRng(4482));
  try {
    const parents = [[200, 150, 100], [180, 160, 80]].map((layers) =>
      new Creature(50, 20, { layers: layers.map((count) => ({ count })) })
    );
    parents.forEach((parent, i) => parent.score = i);
    const before = parents.map((p) => JSON.stringify(p.exportJSON()));

    const child = Offspring.breed(parents[0], parents[1]);
    assert(child, "20 outputs of two parents are not all of one");
    child.validate();
    assertEquals([child.input, child.output], [50, 20]);
    assertMatch(child.uuid!, /^[0-9a-f-]{36}$/);
    const outputs = child.activate(new Float32Array(50).fill(0.5));
    assertEquals(outputs.length, 20);
    assert(outputs.every(Number.isFinite));

    // The child shares no live part with them.
    for (const neuron of child.neurons) neuron.bias += 1;
    for (const synapse of child.synapses) synapse.weight += 1;
    assertEquals(parents.map((p) => JSON.stringify(p.exportJSON())), before);
    assertEquals(parents.map((p) => p.score), [0, 1]);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});
