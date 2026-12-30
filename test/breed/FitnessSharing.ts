/**
 * Issue #2453 — fitness sharing in parent selection and per-species
 * breeding quotas.
 *
 * The rules are tested in `neat-ai/src/species/tests.rs`, and the shared fitness
 * in NEAT-AI-core (`neat-core/tests/parent_choice.rs`). Here the genus of
 * TypeScript gets its quotas, and the config switches sharing off.
 */

import { assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature, type CreatureExport, CreatureUtil } from "../../mod.ts";
import { Genus } from "@neat/Genus.ts";
import { buildAdjustedFitnessMap } from "@breed/ParentSelection.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";

/**
 * Build a creature placed in a species bucket determined by
 * `hiddenCount`. Species.calculateKey buckets by hidden count
 * (NEURON_BUCKET_SIZE=10), so 0-9 hidden → bucket 0, 10-19 → bucket 1, etc.
 *
 * Each creature is given at least one hidden neuron with a fresh
 * `crypto.randomUUID()` so its overall topology hash is unique — this
 * stops the genus deduplicating identical topologies into a single
 * member.
 */
function makeCreature(score: number, hiddenCount: number): Creature {
  // Always add at least 1 hidden neuron to guarantee a unique topology.
  const effectiveHidden = Math.max(1, hiddenCount);
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];
  let lastUuid: string | null = null;
  for (let i = 0; i < effectiveHidden; i++) {
    const uuid = crypto.randomUUID();
    neurons.push({
      type: "hidden",
      uuid,
      squash: "LOGISTIC",
      bias: 0.05 * (i + 1),
    });
    synapses.push({
      fromUUID: i === 0 ? "input-0" : lastUuid!,
      toUUID: uuid,
      weight: 0.5 + 0.001 * i,
    });
    lastUuid = uuid;
  }
  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0,
  });
  synapses.push({
    fromUUID: lastUuid!,
    toUUID: "output-0",
    weight: 0.7,
  });
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons,
    synapses,
  };
  const creature = Creature.fromJSON(json);
  CreatureUtil.makeUUID(creature);
  creature.score = score;
  addTag(creature, "score", score.toString());
  return creature;
}

function buildTwoSpeciesGenus(
  bigSize: number,
  smallSize: number,
  rawScore: number,
): { genus: Genus; smallUUIDs: Set<string>; bigUUIDs: Set<string> } {
  const genus = new Genus();
  const smallUUIDs = new Set<string>();
  const bigUUIDs = new Set<string>();
  // Big species: 1 hidden neuron (bucket 0).
  for (let i = 0; i < bigSize; i++) {
    const c = makeCreature(rawScore, 1);
    bigUUIDs.add(c.uuid!);
    genus.addCreature(c);
  }
  // Small species: 11 hidden neurons (bucket 1).
  for (let i = 0; i < smallSize; i++) {
    const c = makeCreature(rawScore, 11);
    smallUUIDs.add(c.uuid!);
    genus.addCreature(c);
  }
  genus.updateSpeciesStatistics();
  // Sanity check: two species, each populated as requested.
  assertEquals(genus.speciesMap.size, 2);
  assertEquals(genus.population.length, bigSize + smallSize);
  return { genus, smallUUIDs, bigUUIDs };
}

Deno.test("Issue #2453 — each species gets its places under its own key", () => {
  const genus = new Genus();
  const uuids = [[1, 5], [11, 3], [21, 2]].map(([hidden, score]) => {
    const [creature] = [0, 1].map(() => {
      const member = makeCreature(score, hidden);
      genus.addCreature(member);
      return member;
    });
    return creature.uuid!;
  });
  genus.updateSpeciesStatistics();

  const quotas = genus.sharePlaces(53, 1);
  assertEquals(quotas.size, 3);
  assertEquals(
    uuids.map((uuid) => quotas.get(genus.creatureToSpeciesMap.get(uuid)!)),
    [26, 16, 11],
  );
  assertEquals(genus.sharePlaces(0, 1), new Map());
});

Deno.test(
  "Issue #2453 — fitnessSharing config flag defaults to enabled",
  () => {
    const config = createNeatConfig({});
    assertEquals(config.fitnessSharing.enabled, true);
    assertEquals(config.fitnessSharing.minSpeciesSlots, 1);
  },
);

Deno.test(
  "Issue #2453 — fitnessSharing config flag honours overrides",
  () => {
    const config = createNeatConfig({
      fitnessSharing: { enabled: false, minSpeciesSlots: 3 },
    });
    assertEquals(config.fitnessSharing.enabled, false);
    assertEquals(config.fitnessSharing.minSpeciesSlots, 3);
  },
);

Deno.test("Issue #4480 — children that join while others are bred leave the shares alone", () => {
  const { genus, smallUUIDs } = buildTwoSpeciesGenus(9, 1, 0.5);
  const shares = buildAdjustedFitnessMap(genus);
  assertEquals(shares.get([...smallUUIDs][0]), 0.5);

  for (const hidden of [1, 11, 11]) {
    const child = makeCreature(0, hidden);
    child.score = undefined;
    genus.addCreature(child);
  }

  assertEquals(buildAdjustedFitnessMap(genus), shares);
});
