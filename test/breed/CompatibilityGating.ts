/**
 * Tests for the soft compatibility-gated cross-species breeding
 * probability (Issue #2455).
 *
 * The gate itself is NEAT-AI-core's to test
 * (`neat-core/tests/parent_choice.rs`). These cover its settings, and that a
 * power of 0 or a gate that is off takes the least compatible father.
 */
import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import {
  Creature,
  type CreatureExport,
  CreatureUtil,
  Selection,
} from "../../mod.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Genus } from "@neat/Genus.ts";
import { findFather } from "@breed/ParentSelection.ts";
import { DEFAULT_COMPATIBILITY_GATING_CONFIG } from "@config/CompatibilityGatingConfig.ts";

/**
 * Builds a creature whose hidden-neuron set matches the given UUIDs.
 * The shared UUIDs control the compatibility score with the mother.
 */
function createCreatureWithHidden(
  score: number,
  hiddenUUIDs: string[],
): Creature {
  const neurons: CreatureExport["neurons"] = hiddenUUIDs.map((uuid) => ({
    type: "hidden" as const,
    uuid,
    squash: "LOGISTIC",
    bias: 0.1,
  }));
  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0,
  });

  const synapses = [
    { fromUUID: "input-0", toUUID: hiddenUUIDs[0], weight: 0.5 },
  ];
  for (let i = 0; i < hiddenUUIDs.length - 1; i++) {
    synapses.push({
      fromUUID: hiddenUUIDs[i],
      toUUID: hiddenUUIDs[i + 1],
      weight: 0.3,
    });
  }
  synapses.push({
    fromUUID: hiddenUUIDs[hiddenUUIDs.length - 1],
    toUUID: "output-0",
    weight: 0.8,
  });

  const json: CreatureExport = {
    input: 2,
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

function createGenus(creatures: Creature[]): Genus {
  const genus = new Genus();
  for (const creature of creatures) {
    genus.addCreature(creature);
  }
  return genus;
}

Deno.test(
  "compatibilityGating - default config has gate enabled with power 1.5 and maxDraws 3",
  () => {
    const config = createNeatConfig({ seed: 1 });
    assertEquals(config.compatibilityGating.enabled, true);
    assertEquals(config.compatibilityGating.power, 1.5);
    assertEquals(config.compatibilityGating.maxDraws, 3);
  },
);

Deno.test(
  "compatibilityGating - exported defaults match NeatConfig defaults",
  () => {
    const config = createNeatConfig({ seed: 1 });
    assertEquals(
      config.compatibilityGating,
      DEFAULT_COMPATIBILITY_GATING_CONFIG,
    );
  },
);

Deno.test(
  "compatibilityGating - power: 0 distribution matches today's lowest-compat behaviour (regression)",
  () => {
    // Build a mother and a candidate pool whose compatibility scores
    // span 0..1. With `power: 0` the soft gate is bypassed and
    // diversity-driven selection falls back to the legacy
    // lowest-compatibility pick — the prior selection distribution.
    const motherHidden = [crypto.randomUUID(), crypto.randomUUID()];
    const mother = createCreatureWithHidden(0.95, motherHidden);

    const fullMatch = createCreatureWithHidden(0.9, [...motherHidden]);
    const halfMatch = createCreatureWithHidden(0.6, [
      motherHidden[0],
      crypto.randomUUID(),
    ]);
    const lowestMatch = createCreatureWithHidden(0.4, [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ]);
    const candidates = [fullMatch, halfMatch, lowestMatch];

    const genus = createGenus([mother, ...candidates]);

    const config = createNeatConfig({
      selection: Selection.POWER,
      globalBreedingRate: 1,
      diversityBreedingRate: 1,
      compatibilityGating: { enabled: true, power: 0, maxDraws: 3 },
      seed: 13,
    });

    // Run repeatedly — every call must select the lowest-compat
    // candidate, exactly matching the prior behaviour.
    //
    // Issue #2614: createCompatibleFatherFromCreatures now applies
    // synthetic-UUID alignment when the real-UUID overlap is below
    // `syntheticAlignmentThreshold` (default 0.2). For the lowest-compat
    // candidate (3 hidden neurons, 0 shared UUIDs) this aligns father
    // neurons to mother UUIDs, so post-alignment compatibility is no
    // longer a stable proxy. We therefore identify the chosen candidate
    // by hidden-neuron count (lowestMatch has 3; others have 2).
    const lowestMatchHiddenCount = 3;
    for (let i = 0; i < 25; i++) {
      const dad = findFather(mother, genus, config);
      assert(dad, "Father should be found");
      const hiddenCount = dad.neurons.filter((n) => n.type === "hidden").length;
      assertEquals(
        hiddenCount,
        lowestMatchHiddenCount,
        `Iteration ${i}: power 0 must pick lowestMatch (hidden=${hiddenCount})`,
      );
    }
  },
);

Deno.test(
  "compatibilityGating - enabled: false also restores prior lowest-compat behaviour",
  () => {
    const motherHidden = [crypto.randomUUID(), crypto.randomUUID()];
    const mother = createCreatureWithHidden(0.95, motherHidden);

    const fullMatch = createCreatureWithHidden(0.9, [...motherHidden]);
    const lowestMatch = createCreatureWithHidden(0.4, [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ]);

    const genus = createGenus([mother, fullMatch, lowestMatch]);
    const config = createNeatConfig({
      selection: Selection.POWER,
      globalBreedingRate: 1,
      diversityBreedingRate: 1,
      compatibilityGating: { enabled: false, power: 1.5, maxDraws: 3 },
      seed: 21,
    });

    // Issue #2614: see note on the previous test — identify the chosen
    // candidate by hidden-neuron count rather than post-alignment compat.
    const lowestMatchHiddenCount = 3;
    for (let i = 0; i < 20; i++) {
      const dad = findFather(mother, genus, config);
      assert(dad, "Father should be found");
      const hiddenCount = dad.neurons.filter((n) => n.type === "hidden").length;
      assertEquals(
        hiddenCount,
        lowestMatchHiddenCount,
        `Disabled gate must reproduce legacy lowest-compat pick`,
      );
    }
  },
);
