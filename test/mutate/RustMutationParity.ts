/**
 * Core makes the recorded change to a creature, given the same draws (Issue #4453).
 *
 * The SUB_SELF_CONN cases in `test/data/recorded-mutations.json` are what the
 * TypeScript operator did to small random creatures at 16ae08b, the last commit
 * that had it. The SUB_BACK_CONN inputs and draws are from there too, but their
 * answers were changed on purpose for Issue #4464, because the old operator
 * removed forward connections. Do not edit a case to make this pass. The few
 * deliberate differences between core and the TypeScript are listed at the top
 * of core's `mutate.rs`, and no SUB_SELF_CONN case here meets one.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import recorded from "../data/recorded-mutations.json" with { type: "json" };

await initWasmActivation();

interface Recorded {
  operator: "SUB_SELF_CONN" | "SUB_BACK_CONN";
  /** UUIDs. Absent is the whole creature. */
  focus?: string[];
  /** What every call to the random source answered. */
  draw: number;
  /** How many calls there were. */
  used: number;
  /** UUID of the neuron changed. */
  site: string | null;
  input: CreatureExport;
  /** Absent when nothing changed. */
  saved?: CreatureExport;
}

function replay({ operator, focus, draw, input }: Recorded) {
  const creature = Creature.fromJSON(structuredClone(input));
  const before = new Set(creature.neurons);
  const names = creature.neurons.map((neuron, index) =>
    index < creature.input ? `input-${index}` : neuron.uuid
  );
  let used = 0;
  const generator = getRandomNumberGenerator();
  setRandomNumberGenerator({
    ...generator,
    random: () => {
      used++;
      return draw;
    },
  });
  try {
    const planned = [{
      operator,
      focus: focus?.map((uuid) => names.indexOf(uuid)),
    }];
    const { changed, mutations } = takeMutationTurn(creature, planned);
    return { creature, before, changed, used, site: mutations[0].siteIndex };
  } finally {
    setRandomNumberGenerator(generator);
  }
}

const CASES = recorded as unknown as Recorded[];

function hasForward({ input, neurons, synapses }: CreatureExport): boolean {
  const names = [
    ...Array.from({ length: input }, (_, index) => `input-${index}`),
    ...neurons.map((neuron) => neuron.uuid),
  ];
  return synapses.some((s) =>
    names.indexOf(s.fromUUID) < names.indexOf(s.toUUID)
  );
}

Deno.test("the recorded cases change and leave alone creatures for both operators", () => {
  for (const operator of ["SUB_SELF_CONN", "SUB_BACK_CONN"]) {
    const own = CASES.filter((c) => c.operator === operator);
    assert(own.some((c) => c.saved), `${operator} never changes one`);
    assert(own.some((c) => !c.saved), `${operator} never leaves one alone`);
  }
  assert(
    CASES.some((c) =>
      c.operator === "SUB_BACK_CONN" && !c.saved && hasForward(c.input)
    ),
    "SUB_BACK_CONN never leaves a forward connection alone",
  );
});

for (const [index, recording] of CASES.entries()) {
  Deno.test(`${recording.operator} ${index} makes the recorded creature`, () => {
    const { creature, before, changed, used, site } = replay(recording);
    assertEquals(changed, recording.saved !== undefined);
    assertEquals(used, recording.used);
    assertEquals(
      JSON.parse(JSON.stringify(creature.exportJSONUnchecked())),
      recording.saved ?? recording.input,
    );
    assert(
      creature.neurons.every((neuron) => before.has(neuron)),
      "a neuron that stayed was replaced",
    );
    const survives = creature.neurons.some((n) => n.uuid === recording.site);
    assertEquals(
      creature.neurons[site]?.uuid,
      survives ? recording.site! : undefined,
    );
  });
}
