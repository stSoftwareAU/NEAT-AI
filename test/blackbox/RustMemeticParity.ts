/**
 * The Rust does with a memetic record what the TypeScript did (Issue #4490). See
 * `test/fixtures/memetic/README.md`. Do not edit a case to make this pass.
 */
import { assertEquals } from "@std/assert";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { convertMemeticToIntIds } from "@creature/CreatureSerialization.ts";
import {
  memeticNeuronNames,
  type MemeticWeightWireRow,
} from "@creature/MemeticWireExport.ts";
import {
  type CoreMemeticHistory,
  coreMemeticHistory,
} from "@wasm/WasmMemetic.ts";
import restoredCases from "../fixtures/memetic/restored.json" with {
  type: "json",
};
import historyCases from "../fixtures/memetic/history.json" with {
  type: "json",
};
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

interface Restored {
  creature: CreatureExport;
  score?: number;
  record: MemeticWireData;
  restored?: CreatureExport;
}

function sorted<T extends Omit<MemeticWeightWireRow, "weight">>(rows: T[]) {
  const name = (row: T) => `${row.fromUUID} ${row.toUUID}`;
  return rows.toSorted((a, b) => name(a) < name(b) ? -1 : 1);
}

/** `record`, and those it came from, with their rows in one order. */
function ordered(record: MemeticWireData): MemeticWireData {
  const { weights, ancestry, ...rest } = record;
  return {
    ...rest,
    weights: sorted(weights as MemeticWeightWireRow[]),
    ...(ancestry && { ancestry: ancestry.map(ordered) }),
  } as MemeticWireData;
}

function plain(creature: CreatureExport | undefined) {
  if (!creature) return;
  const whole = JSON.parse(JSON.stringify(creature));
  whole.memetic = ordered(whole.memetic);
  whole.synapses = sorted(whole.synapses);
  return whole;
}

for (const [i, one] of (restoredCases as unknown as Restored[]).entries()) {
  Deno.test(`a record restores the creature TypeScript did: case ${i}`, () => {
    const creature = Creature.fromJSON(one.creature);
    const ids = new Map(
      Array.from(memeticNeuronNames(creature), ([id, name]) => [name, id]),
    );
    // A neuron the creature does not have gets an id that nothing answers to.
    const { biases, weights } = one.record;
    const rows = weights as MemeticWeightWireRow[];
    const named = rows.flatMap(({ fromUUID, toUUID }) => [fromUUID, toUUID]);
    for (const uuid of [...Object.keys(biases!), ...named]) {
      if (!ids.has(uuid)) ids.set(uuid, 987654321);
    }
    creature.score = one.score;
    creature.memetic = convertMemeticToIntIds(one.record, ids)
      .memetic as MemeticInterface;

    const before = structuredClone(creature.memetic);
    const restored = restoreSource(creature);

    assertEquals(plain(restored?.exportJSON()), plain(one.restored));
    assertEquals(restored?.score, one.restored && one.record.score);
    assertEquals(creature.memetic, before, "the source must stay as it is");
    delete creature.memetic;
    assertEquals(
      creature.exportJSON(),
      Creature.fromJSON(one.creature).exportJSON(),
      "the source must stay as it is",
    );
  });
}

Deno.test("a record's history is what TypeScript made of it", () => {
  for (const [i, one] of historyCases.entries()) {
    const { record, ...expected } = one as unknown as CoreMemeticHistory & {
      record: MemeticWireData;
    };
    const comparable = (history: CoreMemeticHistory) => ({
      biases: history.biases,
      weights: sorted(history.weights),
      ancestry: (history.ancestry ?? []).map(ordered),
    });
    assertEquals(
      comparable(coreMemeticHistory(record)),
      comparable(expected),
      `case ${i}`,
    );
  }
});
