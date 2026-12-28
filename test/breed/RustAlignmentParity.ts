/**
 * The aligned fathers that the Rust has to give too (Issue #4474).
 * See `test/fixtures/breed/README.md`. Do not edit a case to make this pass.
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createCompatibleFatherFromCreatures } from "@breed/Father.ts";
import { Creature } from "@creature";
import { initWasmActivation } from "@wasm/mod.ts";
import {
  alignedFather,
  ALIGNMENT,
  type AlignmentCase,
  DISTANCE,
  readCases,
} from "./BreedCorpus.ts";

await initWasmActivation();

const cases = readCases<AlignmentCase>(ALIGNMENT);

/** The names an aligned father carries. Loading a creature sorts its synapses. */
function names({ neurons, synapses }: CreatureExport) {
  return {
    neurons: neurons.map((neuron) => neuron.uuid),
    synapses: synapses.map((s) => `${s.fromUUID} → ${s.toUUID} × ${s.weight}`)
      .sort(),
  };
}

Deno.test("the alignment corpus has cases", () => assert(cases.length > 0));

for (const recorded of cases) {
  const { name, mother, father, expected } = recorded;
  Deno.test(`alignment: ${name}`, () => {
    assertEquals(alignedFather(recorded), expected, name);

    const known = new Set(
      [mother, father].flatMap((parent) => parent.neurons.map((n) => n.uuid)),
    );
    for (const { uuid } of expected.neurons) {
      assert(known.has(uuid), `${name}: ${uuid} is no name of either parent`);
    }

    const live = createCompatibleFatherFromCreatures(
      Creature.fromJSON(structuredClone(mother)),
      Creature.fromJSON(structuredClone(father)),
      recorded.syntheticAlignmentThreshold,
    );
    assertEquals(names(live), names(expected), `${name}, loaded creatures`);
  });
}

Deno.test("no breeding corpus names anything by number", () => {
  for (const file of [DISTANCE, ALIGNMENT]) {
    const numbered = Deno.readTextFileSync(file).match(
      /"(id|fromId|toId)":|legacy-neuron/,
    );
    assertEquals(numbered, null, file.pathname);
  }
});
