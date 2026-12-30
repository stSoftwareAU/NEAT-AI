import { assert, assertEquals, assertRejects } from "@std/assert";
import { Creature } from "@creature";
import type { CheckpointSource } from "@creature/CheckpointWriter.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import {
  persistEvolveOutcome,
  snapshotEvolveCaller,
} from "../../src/creature/EvolveTeardown.ts";

/**
 * A tiny 2-input, 1-output creature. `weight` and `bias` make each genome
 * distinguishable when comparing exports.
 */
function tinyCreature(weight: number, bias: number): Creature {
  return Creature.fromJSON({
    neurons: [{
      bias: 0,
      type: "input",
      squash: "LOGISTIC",
      index: 0,
    }, {
      bias: 0,
      type: "input",
      squash: "LOGISTIC",
      index: 1,
    }, {
      bias,
      type: "output",
      squash: "BIPOLAR_SIGMOID",
      index: 2,
    }],
    synapses: [{
      weight,
      from: 0,
      to: 2,
    }, { weight: weight / 2, from: 1, to: 2 }],
    input: 2,
    output: 1,
  });
}

/** The topology and weights of a creature, without score or tags. */
function genome(creature: Creature): string {
  const exported = creature.exportJSON();
  return JSON.stringify({
    neurons: exported.neurons,
    synapses: exported.synapses,
  });
}

/** The genome of every `*.json` checkpoint file in `dir`, sorted. */
async function savedGenomes(dir: string): Promise<string[]> {
  const genomes: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.name.endsWith(".json")) continue;
    const parsed = JSON.parse(await Deno.readTextFile(`${dir}/${entry.name}`));
    genomes.push(
      JSON.stringify({ neurons: parsed.neurons, synapses: parsed.synapses }),
    );
  }
  return genomes.sort();
}

function sourceOf(population: Creature[]): CheckpointSource {
  return { population, warmupGenerations: 0, currentGeneration: 1 };
}

Deno.test("persistEvolveOutcome checkpoints the caller's committed genome before restoring the champion (Issue #4239)", async () => {
  const root = await Deno.makeTempDir({ prefix: "persist-evolve-4239-" });
  try {
    const creatureStore = `${root}/store`;
    const caller = tinyCreature(0.5, -0.25);
    const other = tinyCreature(0.3, 0.1);
    const champion = tinyCreature(0.125, 0.5);
    // Captured before the call: the committed population and the champion.
    const callerGenome = genome(caller);
    const otherGenome = genome(other);
    const championGenome = genome(champion);
    const snapshot = snapshotEvolveCaller(caller);

    await persistEvolveOutcome({
      source: sourceOf([caller, other]),
      creatureStore,
      caller,
      champion,
      snapshot,
      debug: false,
      label: "test:persist",
    });

    const saved = await savedGenomes(creatureStore);
    assertEquals(
      saved,
      [callerGenome, otherGenome].sort(),
      "the checkpoint must hold the caller's committed genome, not the champion",
    );
    assert(
      !saved.includes(championGenome),
      "the champion must not be written in the caller's place",
    );
    assertEquals(genome(caller), championGenome);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("persistEvolveOutcome still restores the champion when the checkpoint write fails, then rethrows the write error (Issue #4239)", async () => {
  const root = await Deno.makeTempDir({ prefix: "persist-evolve-4239-" });
  try {
    // A regular file where the store's parent directory should be, so the
    // checkpoint cannot create its directory.
    const blocker = `${root}/blocker`;
    await Deno.writeTextFile(blocker, "not a directory");
    const caller = tinyCreature(0.5, -0.25);
    const other = tinyCreature(0.3, 0.1);
    const champion = tinyCreature(0.125, 0.5);
    const championGenome = genome(champion);
    const snapshot = snapshotEvolveCaller(caller);

    await assertRejects(
      () =>
        persistEvolveOutcome({
          source: sourceOf([caller, other]),
          creatureStore: `${blocker}/store`,
          caller,
          champion,
          snapshot,
          debug: false,
          label: "test:write-fails",
        }),
      DiscoveryError,
      "saving the population: Not a directory",
    );

    assertEquals(genome(caller), championGenome);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("persistEvolveOutcome throws an AggregateError when both the checkpoint write and the champion restore fail (Issue #4239)", async () => {
  const root = await Deno.makeTempDir({ prefix: "persist-evolve-4239-" });
  try {
    const blocker = `${root}/blocker`;
    await Deno.writeTextFile(blocker, "not a directory");
    const caller = tinyCreature(0.5, -0.25);
    const other = tinyCreature(0.3, 0.1);
    const champion = tinyCreature(0.125, 0.5);
    const snapshot = snapshotEvolveCaller(caller);
    // With both disposed, the restore has no usable genome to load.
    champion.dispose();
    snapshot.dispose();

    const error = await assertRejects(
      () =>
        persistEvolveOutcome({
          source: sourceOf([caller, other]),
          creatureStore: `${blocker}/store`,
          caller,
          champion,
          snapshot,
          debug: false,
          label: "test:both-fail",
        }),
      AggregateError,
      "test:both-fail: checkpoint write and champion restore both failed",
    );

    assertEquals(error.errors.length, 2);
    assert(error.errors[0] instanceof DiscoveryError);
    assert(error.errors[1] instanceof ValidationError);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("persistEvolveOutcome restores the champion without writing when there is no creatureStore (Issue #4239)", async () => {
  const caller = tinyCreature(0.5, -0.25);
  const champion = tinyCreature(0.125, 0.5);
  const championGenome = genome(champion);
  const snapshot = snapshotEvolveCaller(caller);
  // Reading the population would only happen inside a checkpoint write.
  const source: CheckpointSource = {
    get population(): Creature[] {
      throw new Error("no checkpoint write without a creatureStore");
    },
    warmupGenerations: 0,
    currentGeneration: 1,
  };

  await persistEvolveOutcome({
    source,
    caller,
    champion,
    snapshot,
    debug: false,
    label: "test:no-store",
  });

  assertEquals(genome(caller), championGenome);
});
