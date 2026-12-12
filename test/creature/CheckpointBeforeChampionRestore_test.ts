import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import {
  persistCheckpointThenRestoreChampion,
  snapshotEvolveCaller,
} from "../../src/creature/EvolveTeardown.ts";

// Issue #4239: populatePopulation() adopts the caller creature itself, so the
// caller can still be a population member at teardown. Loading the champion
// into the caller before the checkpoint is written saves the champion's genome
// in place of the caller's committed one.

function tinyCreature(weight: number, bias: number): Creature {
  return Creature.fromJSON({
    neurons: [
      { bias: 0, type: "input", squash: "LOGISTIC", index: 0 },
      { bias: 0, type: "input", squash: "LOGISTIC", index: 1 },
      { bias, type: "output", squash: "BIPOLAR_SIGMOID", index: 2 },
    ],
    synapses: [
      { weight, from: 0, to: 2 },
      { weight: weight / 2, from: 1, to: 2 },
    ],
    input: 2,
    output: 1,
  });
}

function genome(json: { neurons: unknown; synapses: unknown }): string {
  return JSON.stringify({ neurons: json.neurons, synapses: json.synapses });
}

async function savedGenomes(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.name.endsWith(".json")) continue;
    out.push(
      genome(JSON.parse(await Deno.readTextFile(`${dir}/${entry.name}`))),
    );
  }
  return out.sort();
}

Deno.test("Issue #4239: the checkpoint keeps the caller's committed genome when the caller is a population member", async () => {
  const caller = tinyCreature(0.1, 0.2);
  const snapshot = snapshotEvolveCaller(caller);
  const champion = tinyCreature(0.9, -0.4);
  const other = tinyCreature(0.5, 0.0);
  // The caller is adopted into the population, as populatePopulation() does.
  const source = {
    population: [caller, other],
    warmupGenerations: 0,
    currentGeneration: 0,
  };
  const expected = [genome(caller.exportJSON()), genome(other.exportJSON())]
    .sort();
  const store = await Deno.makeTempDir({ prefix: "neat-4239-" });
  try {
    await persistCheckpointThenRestoreChampion({
      source,
      creatureStore: store,
      caller,
      champion,
      snapshot,
      debug: false,
      label: "test:restoreBest",
    });

    assertEquals(
      await savedGenomes(store),
      expected,
      "the checkpoint must hold the committed genomes, not the restored champion",
    );
    assertEquals(
      genome(caller.exportJSON()),
      genome(champion.exportJSON()),
      "the caller must still receive the champion",
    );
  } finally {
    await Deno.remove(store, { recursive: true });
  }
});

Deno.test("Issue #4239: the champion is still restored when the checkpoint write fails", async () => {
  const caller = tinyCreature(0.1, 0.2);
  const snapshot = snapshotEvolveCaller(caller);
  const champion = tinyCreature(0.9, -0.4);
  const source = {
    population: [caller],
    warmupGenerations: 0,
    currentGeneration: 0,
  };
  const blocker = await Deno.makeTempFile({ prefix: "neat-4239-" });
  try {
    let failed = false;
    try {
      // A file where the store directory should be makes the write fail.
      await persistCheckpointThenRestoreChampion({
        source,
        creatureStore: `${blocker}/store`,
        caller,
        champion,
        snapshot,
        debug: false,
        label: "test:restoreBest",
      });
    } catch {
      failed = true;
    }
    assertEquals(failed, true, "the checkpoint failure must still surface");
    assertEquals(
      genome(caller.exportJSON()),
      genome(champion.exportJSON()),
      "the caller must receive the champion even though the write failed",
    );
  } finally {
    await Deno.remove(blocker);
  }
});

Deno.test("Issue #4239: with no creature store the champion is restored and nothing is written", async () => {
  const caller = tinyCreature(0.1, 0.2);
  const snapshot = snapshotEvolveCaller(caller);
  const champion = tinyCreature(0.9, -0.4);
  await persistCheckpointThenRestoreChampion({
    source: {
      population: [caller],
      warmupGenerations: 0,
      currentGeneration: 0,
    },
    creatureStore: undefined,
    caller,
    champion,
    snapshot,
    debug: false,
    label: "test:restoreBest",
  });
  assertEquals(genome(caller.exportJSON()), genome(champion.exportJSON()));
});
