/**
 * Issue #3436 — checkpoint writes must be bounded-batch, not
 * "stringify the whole population then Promise.all".
 *
 * These are outcome tests: they assert on the number of creatures held as JSON at
 * once (seen from their exports and the files on disk), on the files actually
 * produced, and on the semanticVersion / warm-up tag invariants at the export
 * boundary (#2349 / #2909). What becomes of the files when a save stops halfway is
 * in `neat-ai/tests/checkpoint.rs`.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { addTag, getTag, type TagsInterface } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CURRENT_CREATURE_SEMANTIC_VERSION } from "@creature";
import {
  type CheckpointSource,
  DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE,
  writeCreatures,
} from "@creature/CheckpointWriter.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";

function buildPopulation(size: number): Creature[] {
  const population: Creature[] = [];
  for (let i = 0; i < size; i++) {
    const creature = new Creature(3, 1, { layers: [{ count: 4 }] });
    creature.score = i;
    population.push(creature);
  }
  return population;
}

function source(
  population: Creature[],
  warmupGenerations = 0,
  currentGeneration = 0,
): CheckpointSource {
  return { population, warmupGenerations, currentGeneration };
}

interface CheckpointJson extends TagsInterface {
  semanticVersion?: string;
}

/** Read `1.json` … `<count>.json` from `dir`, parsed, in file order. */
function readCheckpoints(
  dir: string,
  count: number,
): Promise<CheckpointJson[]> {
  return Promise.all(
    Array.from(
      { length: count },
      (_, i) =>
        Deno.readTextFile(`${dir}/${i + 1}.json`).then((text) =>
          JSON.parse(text) as CheckpointJson
        ),
    ),
  );
}

/** Sorted file names in `dir`. */
async function listNames(dir: string): Promise<string[]> {
  const entries = await Array.fromAsync(Deno.readDir(dir));
  return entries.map((entry) => entry.name).sort();
}

/** Runs `work` right before `creature` is exported. */
function beforeExport(creature: Creature, work: () => void): void {
  const exportJSON = creature.exportJSON.bind(creature);
  creature.exportJSON = () => {
    work();
    return exportJSON();
  };
}

/** Puts a folder where the file of the member at `place` goes. */
function blockWrite(dir: string, place: number): void {
  Deno.mkdirSync(`${dir}.tmp/${place}.json`);
}

/**
 * Saves `population` to `dir`. Returns the most creatures that were exported and
 * not yet on disk.
 */
async function peakHeld(
  population: Creature[],
  dir: string,
  batchSize?: number,
): Promise<number> {
  let exported = 0;
  let peak = 0;
  for (const creature of population) {
    beforeExport(creature, () => {
      exported++;
      const written = [...Deno.readDirSync(`${dir}.tmp`)].length;
      peak = Math.max(peak, exported - written);
    });
  }
  await writeCreatures(source(population), dir, { batchSize });
  assertEquals((await listNames(dir)).length, population.length);
  return peak;
}

Deno.test("writeCreatures holds no more creatures as JSON than the batch size", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_batch_" });
  try {
    assertEquals(await peakHeld(buildPopulation(40), dir, 4), 4);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures holds as many creatures as JSON for a small population as for a large one", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_scale_" });
  try {
    const small = await peakHeld(buildPopulation(12), dir);
    const large = await peakHeld(buildPopulation(120), dir);
    assertEquals(small, DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE);
    assertEquals(large, DEFAULT_CHECKPOINT_WRITE_BATCH_SIZE);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures produces the same files regardless of batch size", async () => {
  const dirA = await Deno.makeTempDir({ prefix: "neat_ckpt_eqA_" });
  const dirB = await Deno.makeTempDir({ prefix: "neat_ckpt_eqB_" });
  try {
    const population = buildPopulation(9);
    await writeCreatures(source(population), dirA, { batchSize: 1 });
    await writeCreatures(source(population), dirB, { batchSize: 64 });

    const [batchedOne, batchedAll] = await Promise.all([
      readCheckpoints(dirA, 9),
      readCheckpoints(dirB, 9),
    ]);
    for (let i = 0; i < 9; i++) {
      assertEquals(
        JSON.stringify(batchedOne[i]),
        JSON.stringify(batchedAll[i]),
        `${i + 1}.json must be identical across batch sizes`,
      );
    }

    assertEquals(
      (await listNames(dirA)).length,
      9,
      "exactly one file per creature",
    );
  } finally {
    await Deno.remove(dirA, { recursive: true });
    await Deno.remove(dirB, { recursive: true });
  }
});

Deno.test("writeCreatures numbers files 1..N in population order", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_order_" });
  try {
    const population = buildPopulation(20);
    population.forEach((creature, i) => addTag(creature, "member", `${i}`));
    await writeCreatures(source(population), dir, { batchSize: 3 });

    const written = await readCheckpoints(dir, population.length);
    written.forEach((parsed, i) => {
      assertEquals(
        getTag(parsed, "member"),
        `${i}`,
        `${i + 1}.json must hold population member ${i}`,
      );
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures empties stale checkpoint files first", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_empty_" });
  try {
    await Deno.writeTextFile(`${dir}/99.json`, "{}");
    await writeCreatures(source(buildPopulation(2)), dir, { batchSize: 1 });

    assertEquals(
      await listNames(dir),
      ["1.json", "2.json"],
      "stale files removed",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures with an empty population writes nothing", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_none_" });
  try {
    await Deno.writeTextFile(`${dir}/1.json`, "{}");
    await writeCreatures(source([]), dir);
    assertEquals((await listNames(dir)).length, 0);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures heals an invalid semanticVersion before writing (#2349)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_semver_" });
  try {
    const population = buildPopulation(5);
    population[3].semanticVersion = "";
    await writeCreatures(source(population), dir, { batchSize: 2 });

    const written = await readCheckpoints(dir, 5);
    assertEquals(written[3].semanticVersion, CURRENT_CREATURE_SEMANTIC_VERSION);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures stamps warm-up tags on every batch while warming (#2909)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_warm_" });
  try {
    const population = buildPopulation(10);
    // Warming: currentGeneration <= warmupGenerations.
    await writeCreatures(source(population, 100, 7), dir, { batchSize: 3 });

    const written = await readCheckpoints(dir, 10);
    written.forEach((parsed, i) => {
      assertEquals(getTag(parsed, "warmupGenerations"), "100", `${i + 1}.json`);
      assertEquals(getTag(parsed, "currentGeneration"), "7", `${i + 1}.json`);
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures strips warm-up tags once warm (#2909)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_wa_" });
  try {
    const population = buildPopulation(6);
    // Warm: currentGeneration > warmupGenerations.
    await writeCreatures(source(population, 5, 9), dir, { batchSize: 4 });

    const written = await readCheckpoints(dir, 6);
    written.forEach((parsed, i) => {
      assertEquals(getTag(parsed, "warmupGenerations"), null, `${i + 1}.json`);
      assertEquals(getTag(parsed, "currentGeneration"), null, `${i + 1}.json`);
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures rejects an invalid batch size loudly", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_bad_" });
  try {
    const population = buildPopulation(2);
    await Promise.all(
      [0, -1, 1.5, Number.NaN].map((bad) =>
        assertRejects(
          () => writeCreatures(source(population), dir, { batchSize: bad }),
          RangeError,
          "batchSize",
        )
      ),
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures propagates a write failure instead of swallowing it", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_fail_" });
  try {
    const population = buildPopulation(6);
    beforeExport(population[2], () => blockWrite(dir, 3));
    await assertRejects(
      () => writeCreatures(source(population), dir, { batchSize: 2 }),
      DiscoveryError,
      "saving the population",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Issue #4050 (PR #4051 review): a generation abandoned past the hard
// deadline can dispose a population member — clearing its neurons and
// synapses — while a checkpoint write for the *previous* population is
// still in flight. The disposed creature used to throw a RangeError inside
// exportJSON() that writeCreatures mis-blamed on every RangeError, and the
// directory was emptied up front, so a crash partway through left the
// checkpoint with gaps instead of the last-good state.

Deno.test("writeCreatures skips a disposed creature in the middle and names it, writing every other member", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_disposed_" });
  try {
    const population = buildPopulation(5);
    population[2].dispose();

    await writeCreatures(source(population), dir, { batchSize: 2 });

    assertEquals(
      await listNames(dir),
      ["1.json", "2.json", "4.json", "5.json"],
      "every member except the disposed one (index 2 -> 3.json) is written",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures leaves out a member that could not be read again, and writes every other", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_unreadable_" });
  try {
    const population = buildPopulation(5);
    population[1].synapses[0].weight = NaN;
    population[3].neurons.at(-1)!.bias = Infinity;

    await writeCreatures(source(population), dir, { batchSize: 2 });
    assertEquals(await listNames(dir), ["1.json", "3.json", "5.json"]);

    const broken = [population[1], population[3]];
    await assertRejects(
      () => writeCreatures(source(broken), dir),
      DiscoveryError,
      "none of the 2 creatures can be saved",
    );
    assertEquals(await listNames(dir), ["1.json", "3.json", "5.json"]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures does not mislabel a genuine export error on a non-disposed creature as disposal", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_genuine_err_" });
  try {
    const population = buildPopulation(4);
    // A real, non-disposed creature (neurons.length >= input) whose export
    // fails for an unrelated reason. The old blanket `catch (RangeError)`
    // would have silently skipped this one and logged it as disposed; the
    // explicit neurons.length < input check does not match it, so the error
    // must propagate with its original message.
    population[1].exportJSON = () => {
      throw new RangeError("unrelated export bug, not disposal");
    };

    await assertRejects(
      () => writeCreatures(source(population), dir, { batchSize: 2 }),
      RangeError,
      "unrelated export bug, not disposal",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures survives a creature disposed mid-write by a racing generation", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_race_" });
  try {
    // 6 creatures, batchSize 2 -> batches [0,1], [2,3], [4,5]. Dispose
    // population[4] (file "5.json", in the third/last batch) while the
    // second batch is saved — exactly the window the abandoned background
    // evolve() races into in production.
    const population = buildPopulation(6);
    beforeExport(population[3], () => population[4].dispose());

    await writeCreatures(source(population), dir, { batchSize: 2 });

    assertEquals(
      await listNames(dir),
      ["1.json", "2.json", "3.json", "4.json", "6.json"],
      "5.json (disposed mid-write) is skipped; every other member is written",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures refuses to replace the checkpoint when every member is disposed", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_all_disposed_" });
  try {
    // Seed a last-good checkpoint first.
    const good = buildPopulation(3);
    await writeCreatures(source(good), dir);
    const before = await listNames(dir);

    const allDisposed = buildPopulation(2);
    for (const creature of allDisposed) creature.dispose();

    await assertRejects(
      () => writeCreatures(source(allDisposed), dir),
      DiscoveryError,
      "none of the 2 creatures can be saved",
    );

    assertEquals(
      await listNames(dir),
      before,
      "the last-good checkpoint must survive an all-disposed write attempt",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/** True when `path` exists; false only for ENOENT. */
async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

Deno.test("writeCreatures discards a stale leftover temp dir from a previous crash (#4051 review)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_stale_tmp_" });
  try {
    // Simulate a kill between mkdir and the final rename on a prior call:
    // a leftover sibling temp dir with stale content.
    const staleTempDir = `${dir}.tmp`;
    await Deno.mkdir(staleTempDir, { recursive: true });
    await Deno.writeTextFile(`${staleTempDir}/stale.json`, "{}");

    const population = buildPopulation(2);
    await writeCreatures(source(population), dir);

    assertEquals(
      await listNames(dir),
      ["1.json", "2.json"],
      "stale leftover content must not be merged into the new checkpoint",
    );
    assertEquals(
      await exists(staleTempDir),
      false,
      "leftover temp dir must be cleared, not left behind forever",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures recovers the last-good checkpoint from a leftover .old dir after a kill between swap renames (#4051 review)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_old_recover_" });
  try {
    const good = buildPopulation(2);
    good.forEach((creature, i) => addTag(creature, "member", `good-${i}`));
    await writeCreatures(source(good), dir);

    // Simulate a kill between the two swap renames: `dir` was renamed aside
    // to `.old` but the temp dir never got renamed into place.
    const oldDir = `${dir}.old`;
    await Deno.rename(dir, oldDir);
    assert(!(await exists(dir)), "precondition: dir missing like mid-crash");

    // A second write that itself fails must still recover the last-good
    // checkpoint from `.old` — recovery runs unconditionally before the
    // write even starts, independent of whether this write succeeds.
    const population = buildPopulation(3);
    beforeExport(population[0], () => blockWrite(dir, 1));
    await assertRejects(
      () => writeCreatures(source(population), dir),
      DiscoveryError,
      "saving the population",
    );

    assertEquals(
      await exists(oldDir),
      false,
      ".old must be recovered, not left behind",
    );
    const recovered = await readCheckpoints(dir, 2);
    recovered.forEach((parsed, i) => {
      assertEquals(
        getTag(parsed, "member"),
        `good-${i}`,
        "last-good checkpoint must be recovered from .old",
      );
    });
  } finally {
    // `dir` may legitimately not exist here if recovery did not run (the
    // very defect this test guards against) — clean up both possible
    // locations without letting a missing one mask the real assertion.
    await Promise.allSettled([
      Deno.remove(dir, { recursive: true }),
      Deno.remove(`${dir}.old`, { recursive: true }),
    ]);
  }
});

// PR #4051 review: `creatureStore` paths ending in a separator (which shell
// tab-completion adds by default) used to make `tempDir`/`oldDir` land
// *inside* the store instead of beside it, so the swap renamed the store
// into its own subdirectory and failed with EINVAL.
Deno.test("writeCreatures replaces an existing checkpoint when dir has a trailing separator (#4051 review)", async () => {
  const base = await Deno.makeTempDir({ prefix: "neat_ckpt_trailing_slash_" });
  const dir = `${base}/`;
  try {
    const first = buildPopulation(2);
    first.forEach((creature, i) => addTag(creature, "member", `first-${i}`));
    await writeCreatures(source(first), dir);

    const second = buildPopulation(3);
    second.forEach((creature, i) => addTag(creature, "member", `second-${i}`));
    await writeCreatures(source(second), dir);

    const written = await readCheckpoints(base, 3);
    written.forEach((parsed, i) => {
      assertEquals(
        getTag(parsed, "member"),
        `second-${i}`,
        `${i + 1}.json must hold the second checkpoint`,
      );
    });
    assertEquals(
      await exists(`${base}.tmp`),
      false,
      "tempDir must be a sibling of the store, not left behind inside it",
    );
    assertEquals(
      await exists(`${base}.old`),
      false,
      "oldDir must be cleaned up, not left behind",
    );
  } finally {
    await Promise.allSettled([
      Deno.remove(base, { recursive: true }),
      Deno.remove(`${base}.tmp`, { recursive: true }),
      Deno.remove(`${base}.old`, { recursive: true }),
    ]);
  }
});

Deno.test("writeCreatures leaves the previous checkpoint untouched when a write fails partway through", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_atomic_" });
  try {
    const good = buildPopulation(3);
    await writeCreatures(source(good), dir);
    const before = await readCheckpoints(dir, 3);

    const population = buildPopulation(6);
    beforeExport(population[2], () => blockWrite(dir, 3));
    await assertRejects(
      () => writeCreatures(source(population), dir, { batchSize: 2 }),
      DiscoveryError,
      "saving the population",
    );

    const after = await readCheckpoints(dir, 3);
    assertEquals(
      JSON.stringify(after),
      JSON.stringify(before),
      "the previous checkpoint's files must be byte-for-byte unchanged",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
