/**
 * The Rust gives a father the names the TypeScript gave (Issues #4474, #4478).
 * See `test/fixtures/breed/README.md`. Do not edit a case to make this pass.
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  createCompatibleFather,
  createCompatibleFatherFromCreatures,
} from "@breed/Father.ts";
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

// A deliberate difference: the TypeScript gave out `legacy-neuron-…` names. Core
// makes one from a neuron's place in an old file, so two parents sharing one say
// nothing about their neurons.
Deno.test("alignment: a name made from a place is neither shared nor given", () => {
  const parent = (hidden: string): CreatureExport => ({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: hidden, bias: 0, squash: "TANH" },
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: hidden, weight: 1 },
      { fromUUID: hidden, toUUID: "output-0", weight: 1 },
    ],
  });
  const named = (mother: string, father: string) =>
    createCompatibleFather(parent(mother), parent(father)).neurons[0].uuid;

  assertEquals(named("hers", "his"), "hers");
  assertEquals(named("hers", "legacy-neuron-at-0"), "hers");
  assertEquals(named("legacy-neuron-at-0", "his"), "his");
});

Deno.test("no breeding corpus names anything by number", () => {
  for (const file of [DISTANCE, ALIGNMENT]) {
    const numbered = Deno.readTextFileSync(file).match(
      /"(id|fromId|toId)":|legacy-neuron/,
    );
    assertEquals(numbered, null, file.pathname);
  }
});
