/**
 * Rust makes the mutations TypeScript made, given the same draws (Issue #4453).
 *
 * `test/data/recorded-mutations.json` is what the TypeScript operators did to
 * small random creatures at 16ae08b, the last commit that had them. Do not
 * edit a case to make this pass. The few deliberate differences are listed at
 * the top of core's `mutate.rs`, and no case here meets one.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { SubBackCon } from "@mutate/SubBackCon.ts";
import { SubSelfCon } from "@mutate/SubSelfCon.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import recorded from "../data/recorded-mutations.json" with { type: "json" };

await initWasmActivation();

interface Recorded {
  operator: string;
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

const OPERATORS: Record<string, typeof SubSelfCon | typeof SubBackCon> = {
  SUB_SELF_CONN: SubSelfCon,
  SUB_BACK_CONN: SubBackCon,
};

function replay({ operator, focus, draw, input }: Recorded) {
  const creature = Creature.fromJSON(structuredClone(input));
  const before = new Set(creature.neurons);
  const names = creature.neurons.map((neuron, index) =>
    index < creature.input ? `input-${index}` : neuron.uuid
  );
  const mutation = new OPERATORS[operator](creature);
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
    const changed = mutation.mutate(focus?.map((uuid) => names.indexOf(uuid)));
    return { creature, before, changed, used, mutation };
  } finally {
    setRandomNumberGenerator(generator);
  }
}

const CASES = recorded as unknown as Recorded[];

Deno.test("the recorded cases change and leave alone creatures for both operators", () => {
  for (const operator of Object.keys(OPERATORS)) {
    const own = CASES.filter((c) => c.operator === operator);
    assert(own.some((c) => c.saved), `${operator} never changes one`);
    assert(own.some((c) => !c.saved), `${operator} never leaves one alone`);
  }
});

for (const [index, recording] of CASES.entries()) {
  Deno.test(`${recording.operator} ${index} makes the recorded creature`, () => {
    const { creature, before, changed, used, mutation } = replay(recording);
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
    const site = creature.neurons[mutation.lastMutationSiteIndex];
    const survives = creature.neurons.some((n) => n.uuid === recording.site);
    assertEquals(site?.uuid, survives ? recording.site! : undefined);
  });
}
