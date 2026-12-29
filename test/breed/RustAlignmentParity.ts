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

/** Hidden neurons by name, each between one input and the output. */
function parent(hidden: Record<string, number>): CreatureExport {
  const names = Object.keys(hidden);
  return {
    input: 2,
    output: 1,
    neurons: [
      ...names.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        bias: 0,
        squash: "TANH",
      })),
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: names.flatMap((uuid) => [
      { fromUUID: `input-${hidden[uuid]}`, toUUID: uuid, weight: 1 },
      { fromUUID: uuid, toUUID: "output-0", weight: 1 },
    ]),
  };
}

// A deliberate difference: core makes a `legacy-neuron-…` name from a neuron's
// place in an old file, so two parents that hold the same one need not be
// related. The TypeScript took it for the same neuron, and gave it out.
Deno.test("alignment: a legacy name is neither shared nor given", () => {
  const legacy = "legacy-neuron-at-0";
  const named = (mother: CreatureExport, father: CreatureExport) =>
    createCompatibleFather(mother, father).neurons[0].uuid;

  assertEquals(
    named(parent({ [legacy]: 0, hers: 1 }), parent({ [legacy]: 1 })),
    "hers",
    "both have it, in different places",
  );
  assertEquals(named(parent({ hers: 0 }), parent({ [legacy]: 0 })), "hers");
  assertEquals(named(parent({ [legacy]: 0 }), parent({ his: 0 })), "his");
});

Deno.test("alignment: the father comes back named by UUID alone", () => {
  const father = parent({ his: 0 });
  Object.assign(father.neurons[0], { id: 7 });
  Object.assign(father.synapses[0], { fromId: 0, toId: 7 });

  const aligned = createCompatibleFather(parent({ hers: 0 }), father);
  assertEquals(aligned, parent({ hers: 0 }));
  assertEquals(
    father.neurons[0].uuid,
    "his",
    "the caller's father is as it was",
  );
});

Deno.test("no breeding corpus names anything by number", () => {
  for (const file of [DISTANCE, ALIGNMENT]) {
    const numbered = Deno.readTextFileSync(file).match(
      /"(id|fromId|toId)":|legacy-neuron/,
    );
    assertEquals(numbered, null, file.pathname);
  }
});
