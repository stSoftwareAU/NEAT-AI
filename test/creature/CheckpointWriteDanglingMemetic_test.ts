/**
 * Issue #4062 — a population checkpoint must never carry a creature whose
 * `memetic` names a synapse (or neuron) the same file does not carry.
 *
 * These tests exercise the write boundary. Most inject a synthetic fault; one
 * runs a real `SubConnection` mutation between batches, as an abandoned
 * generation would. None identifies a production producer of a stale memetic.
 * The library prunes such rows when it reads the export; core's validator would
 * otherwise reject the file with
 * "Memetic from id X to id Y has no matching synapses".
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "../../src/Creature.ts";
import { writeCreatures } from "../../src/creature/CheckpointWriter.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { creatureValidate } from "../../src/architecture/CreatureValidate.ts";
import { takeMutationTurn } from "../../src/mutate/MutationTurn.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "../../src/utils/RandomNumberGenerator.ts";
import { danglingMemeticReferences } from "../_memeticReferences.ts";
import { getLogger, type Logger, setLogger } from "../../src/utils/Logger.ts";

function baseExport(): CreatureExport {
  return {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "IDENTITY", bias: 0.1 },
      { uuid: "hidden-1", type: "hidden", squash: "IDENTITY", bias: 0.2 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.2 },
      { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.3 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.25 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.35 },
    ],
    memetic: {
      generation: 4,
      score: -0.2,
      biases: { "hidden-0": 0.1, "hidden-1": 0.2 },
      weights: [
        { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.25 },
        { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.35 },
      ],
      ancestry: [{
        generation: 3,
        score: -0.3,
        biases: { "hidden-0": 0.11, "hidden-1": 0.21 },
        weights: [
          { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.26 },
          { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.36 },
        ],
      }],
    },
  } as unknown as CreatureExport;
}

/** A live creature carrying a valid memetic record. */
function memeticCreature(): Creature {
  const creature = Creature.fromJSON(baseExport());
  assertEquals(
    danglingMemeticReferences(creature.exportJSON()),
    [],
    "fixture must start with a valid memetic",
  );
  return creature;
}

/**
 * Removes the hidden-1 -> output-0 synapse straight from the live creature
 * WITHOUT touching memetic — a synthetic fault, not a production mutation.
 */
function dropSynapseKeepingMemetic(
  creature: Creature,
  fromUuid = "hidden-1",
): void {
  const hidden = creature.neurons.find((n) =>
    n.uuid === fromUuid ||
    (n.type === "input" && `input-${n.index}` === fromUuid)
  );
  const output = creature.neurons.find((n) => n.type === "output");
  assert(hidden && output);
  creature.synapses = creature.synapses.filter((s) =>
    !(s.from === hidden.index && s.to === output.index)
  );
  delete creature.uuid;
}

/** Runs `work` once, right after `creature` is exported. */
function afterExport(creature: Creature, work: () => void): void {
  const exportJSON = creature.exportJSON.bind(creature);
  creature.exportJSON = () => {
    const json = exportJSON();
    creature.exportJSON = exportJSON;
    work();
    return json;
  };
}

type Row = { fromUUID: string; toUUID: string; weight: number };
type Snapshot = {
  biases?: Record<string, number>;
  weights?: Row[];
  ancestry?: Snapshot[];
};

function pairs(snapshot: Snapshot): string[] {
  return (snapshot.weights ?? []).map((r) => `${r.fromUUID}->${r.toUUID}`);
}

async function readAll(dir: string): Promise<CreatureExport[]> {
  const entries = await Array.fromAsync(Deno.readDir(dir));
  const out: CreatureExport[] = [];
  for (const entry of entries) {
    out.push(
      JSON.parse(
        // deno-lint-ignore no-await-in-loop
        await Deno.readTextFile(`${dir}/${entry.name}`),
      ) as CreatureExport,
    );
  }
  return out;
}

Deno.test("writeCreatures never writes a memetic row naming a missing synapse (#4062)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_memetic_" });
  try {
    const population = [memeticCreature(), memeticCreature()];
    const stale = population[1];
    // Inject a synthetic fault between exports. This does not exercise
    // evolve() or identify how a production creature becomes stale.
    afterExport(population[0], () => dropSynapseKeepingMemetic(stale));

    await writeCreatures(
      { population, warmupGenerations: 0, currentGeneration: 0 },
      dir,
      { batchSize: 1 },
    );

    const files = await readAll(dir);
    assertEquals(files.length, 2);

    // Precondition: the live creature really is stale, so the test cannot
    // pass vacuously.
    const liveDangling = danglingMemeticReferences(stale.exportJSON());
    assert(
      liveDangling.length > 0,
      "live creature must carry a dangling memetic reference",
    );

    let sawValid = 0;
    for (const file of files) {
      assertEquals(
        danglingMemeticReferences(file),
        [],
        "written file must not carry a dangling memetic reference",
      );
      const synapses = new Set(
        file.synapses.map((s) => `${s.fromUUID}->${s.toUUID}`),
      );
      const labels = new Set<string>(["input-0", "input-1"]);
      for (const n of file.neurons) labels.add(n.uuid as string);

      const walk = (snap: Snapshot): void => {
        for (const p of pairs(snap)) assert(synapses.has(p), `dangling ${p}`);
        for (const k of Object.keys(snap.biases ?? {})) {
          assert(labels.has(k), `dangling bias ${k}`);
        }
        for (const a of snap.ancestry ?? []) walk(a);
      };
      walk(file.memetic as unknown as Snapshot);

      if (
        pairs(file.memetic as unknown as Snapshot).includes(
          "hidden-1->output-0",
        )
      ) sawValid++;
    }
    // Positive control: the untouched creature keeps its valid rows.
    assertEquals(sawValid, 1, "the unmutated creature keeps its memetic rows");
    for (const file of files) {
      assert(
        pairs(file.memetic as unknown as Snapshot).includes(
          "hidden-0->output-0",
        ),
        "valid rows survive in every file",
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a stale-memetic checkpoint file passes core validation (#4062)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_memetic_val_" });
  try {
    // A redundant input-0 -> output-0 shortcut: dropping it leaves every
    // neuron connected, so the only fault in the file would be the memetic.
    const json = baseExport();
    json.synapses.push({
      fromUUID: "input-0",
      toUUID: "output-0",
      weight: 0.4,
    });
    (json.memetic as unknown as Snapshot).weights?.push({
      fromUUID: "input-0",
      toUUID: "output-0",
      weight: 0.4,
    });
    const creature = Creature.fromJSON(json);
    dropSynapseKeepingMemetic(creature, "input-0");
    assert(
      danglingMemeticReferences(creature.exportJSON()).length > 0,
      "precondition: live memetic is stale",
    );

    await writeCreatures(
      { population: [creature], warmupGenerations: 0, currentGeneration: 0 },
      dir,
      { batchSize: 1 },
    );

    const [file] = await readAll(dir);
    const reloaded = Creature.fromJSON(file, true);
    creatureValidate(reloaded);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

function captureWarnings(warnings: string[]): Logger {
  return {
    debug: () => {},
    info: () => {},
    warn: (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    },
    error: () => {},
  };
}

Deno.test("writeCreatures warns with the pruned count when it drops a dangling memetic reference (#4062)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_memetic_warn_" });
  const previous = getLogger();
  const warnings: string[] = [];
  setLogger(captureWarnings(warnings));
  try {
    const creature = memeticCreature();
    dropSynapseKeepingMemetic(creature);
    await writeCreatures(
      { population: [creature], warmupGenerations: 0, currentGeneration: 0 },
      dir,
      { batchSize: 1 },
    );
    const relevant = warnings.filter((w) => w.includes("[CheckpointWriter]"));
    assertEquals(relevant.length, 1);
    assert(relevant[0].includes("Pruned 2 "), relevant[0]);
    assert(relevant[0].includes("Issue #4062"), relevant[0]);
  } finally {
    setLogger(previous);
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writeCreatures does not warn when every memetic reference is valid (#4062)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_memetic_nowarn_" });
  const previous = getLogger();
  const warnings: string[] = [];
  setLogger(captureWarnings(warnings));
  try {
    await writeCreatures(
      {
        population: [memeticCreature()],
        warmupGenerations: 0,
        currentGeneration: 0,
      },
      dir,
      { batchSize: 1 },
    );
    assertEquals(
      warnings.filter((w) => w.includes("[CheckpointWriter]")).length,
      0,
    );
  } finally {
    setLogger(previous);
    await Deno.remove(dir, { recursive: true });
  }
});

/**
 * Applies one real `SubConnection` mutation that removes `from -> to`, the way
 * a generation abandoned past the hard deadline keeps mutating a population
 * member while a checkpoint is written. The operator is used directly, without
 * the `Mutator` wrapper that rebuilds the memetic afterwards, so whatever it
 * leaves behind is exactly what a checkpoint export could meet.
 */
function removeEdgeWithSubConnection(
  creature: Creature,
  fromUuid: string,
  toUuid: string,
): void {
  const from = creature.neurons.findIndex((n) => n.uuid === fromUuid);
  const to = creature.neurons.findIndex((n) => n.uuid === toUuid);
  assert(from >= 0 && to >= 0, "fixture must carry both neurons");
  const forward = creature.synapses.filter((s) => s.to > s.from);
  const position = forward.findIndex((s) => s.from === from && s.to === to);
  assert(position >= 0, "fixture must carry the synapse to remove");

  const previous = getRandomNumberGenerator();
  setRandomNumberGenerator({
    random: () => (position + 0.5) / forward.length,
    randomInt: (min: number) => min,
    choice: <T>(array: readonly T[]) => array[0],
    seeded: false,
    seed: null,
  });
  try {
    assert(
      takeMutationTurn(creature, [{ operator: "SUB_CONN" }]).changed,
      "the removal must apply",
    );
  } finally {
    setRandomNumberGenerator(previous);
  }
}

Deno.test("a checkpoint written while an abandoned generation prunes a synapse holds only valid creatures (#4062)", async () => {
  const dir = await Deno.makeTempDir({ prefix: "neat_ckpt_abandoned_" });
  try {
    const population = [
      memeticCreature(),
      memeticCreature(),
      memeticCreature(),
    ];
    const racing = population[2];
    // The first batch is about to be written; the abandoned generation now
    // mutates a member that has not been exported yet.
    afterExport(population[0], () => {
      removeEdgeWithSubConnection(racing, "hidden-1", "output-0");
    });

    await writeCreatures(
      { population, warmupGenerations: 0, currentGeneration: 0 },
      dir,
      { batchSize: 1 },
    );

    // Precondition: the mutation landed before the racing member was
    // exported, so the test cannot pass without the race having happened.
    assert(
      racing.synapses.length < population[0].synapses.length,
      "the abandoned generation must have removed a synapse",
    );
    const files = await readAll(dir);
    assertEquals(files.length, 3);
    let shortened = 0;
    for (const file of files) {
      assertEquals(
        danglingMemeticReferences(file),
        [],
        "written file must not carry a dangling memetic reference",
      );
      creatureValidate(Creature.fromJSON(file, true));
      if (file.synapses.length < population[0].synapses.length) shortened++;
    }
    assertEquals(shortened, 1, "exactly the racing member was mutated");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
