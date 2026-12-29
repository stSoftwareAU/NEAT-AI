/**
 * The Rust gives a father the names the TypeScript gave (Issues #4474, #4478).
 * See `test/fixtures/breed/README.md`. Do not edit a case to make this pass.
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import {
  aligned,
  ALIGNMENT,
  type AlignmentCase,
  DISTANCE,
  readCases,
  unchanged,
} from "./BreedCorpus.ts";

await initWasmActivation();

const cases = readCases<AlignmentCase>(ALIGNMENT);

Deno.test("the alignment corpus has cases", () => assert(cases.length > 0));

for (const recorded of cases) {
  const { name, mother, father, expected } = recorded;
  Deno.test(`alignment: ${name}`, () => {
    assertEquals(
      aligned(mother, father, recorded.syntheticAlignmentThreshold),
      unchanged(expected),
      name,
    );

    const known = new Set(
      [mother, father].flatMap((parent) => parent.neurons.map((n) => n.uuid)),
    );
    for (const { uuid } of expected.neurons) {
      assert(known.has(uuid), `${name}: ${uuid} is no name of either parent`);
    }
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
    aligned(mother, father).neurons[0].uuid;

  assertEquals(
    named(parent({ [legacy]: 0, hers: 1 }), parent({ [legacy]: 1 })),
    "hers",
    "both have it, in different places",
  );
  assertEquals(named(parent({ hers: 0 }), parent({ [legacy]: 0 })), "hers");
  assertEquals(named(parent({ [legacy]: 0 }), parent({ his: 0 })), "his");
});

Deno.test("alignment: the father comes back named by UUID alone", () => {
  assertEquals(
    aligned(parent({ hers: 0 }), parent({ his: 0 })),
    unchanged(parent({ hers: 0 })),
  );
});

// Two machines can hold the same creature with its connections listed otherwise.
Deno.test("alignment: the order of the connections does not matter", () => {
  const reversed = (creature: CreatureExport): CreatureExport => ({
    ...creature,
    synapses: creature.synapses.toReversed(),
  });
  for (const recorded of cases) {
    assertEquals(
      aligned(
        reversed(recorded.mother),
        reversed(recorded.father),
        recorded.syntheticAlignmentThreshold,
      ).neurons,
      unchanged(recorded.expected).neurons,
      recorded.name,
    );
  }
});

// The notes are about the names he had before.
Deno.test("alignment: the father keeps his tags and loses his fine-tuning notes", () => {
  const father = parent({ his: 0 });
  const tags = [{ name: "source", value: "test" }];
  const memetic = { generation: 1, score: 1, biases: { his: 0 }, weights: {} };
  const result = aligned(parent({ hers: 0 }), { ...father, tags, memetic });
  assertEquals(result.tags, tags);
  assertEquals("memetic" in result, false);
});

Deno.test("no breeding corpus names anything by number", () => {
  for (const file of [DISTANCE, ALIGNMENT]) {
    const numbered = Deno.readTextFileSync(file).match(
      /"(id|fromId|toId)":|legacy-neuron/,
    );
    assertEquals(numbered, null, file.pathname);
  }
});
