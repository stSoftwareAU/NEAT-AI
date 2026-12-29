/**
 * Tests for `buildCohortStdContext` (Issue #2527): how far a genus's scores
 * spread, over everyone and within each species. The advantage map built on
 * the scores is NEAT-AI-core's to test (`neat-core/tests/parent_choice.rs`).
 */

import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature, type CreatureExport, CreatureUtil } from "../../mod.ts";
import { Genus } from "@neat/Genus.ts";
import { buildCohortStdContext } from "@breed/ParentSelection.ts";

function makeCreature(
  hiddenUuid: string,
  score: number,
  squash: "LOGISTIC" | "TANH" | "RELU",
): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: hiddenUuid, squash, bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: hiddenUuid, weight: 0.5 },
      { fromUUID: "input-1", toUUID: hiddenUuid, weight: 0.5 },
      { fromUUID: hiddenUuid, toUUID: "output-0", weight: 0.5 },
    ],
  };
  const creature = Creature.fromJSON(json);
  CreatureUtil.makeUUID(creature);
  creature.score = score;
  addTag(creature, "score", score.toString());
  return creature;
}

Deno.test(
  "buildCohortStdContext: returns finite fallback std and per-species std",
  () => {
    // One species of size 5 — has a per-species std entry — and three
    // singletons that fall back to the generation std.
    const creatures = [
      makeCreature("hd-1", 0.1, "LOGISTIC"),
      makeCreature("hd-2", 0.3, "LOGISTIC"),
      makeCreature("hd-3", 0.5, "LOGISTIC"),
      makeCreature("hd-4", 0.7, "LOGISTIC"),
      makeCreature("hd-5", 0.9, "LOGISTIC"),
      makeCreature("h-a", 5.0, "TANH"),
      makeCreature("h-b", 6.0, "RELU"),
    ];
    const genus = new Genus();
    for (const c of creatures) genus.addCreature(c);

    const ctx = buildCohortStdContext(genus, 4);
    assert(Number.isFinite(ctx.fallbackStd));
    assert(ctx.fallbackStd > 0, "generation std should be > 0");

    // The five LOGISTIC creatures share a species → their UUIDs map to
    // a per-species std (>0). The two singletons should not be in the
    // map (they fall back to generation std).
    for (let i = 0; i < 5; i++) {
      const std = ctx.stdByUuid.get(creatures[i].uuid!);
      assert(std !== undefined && std > 0);
    }
    assert(!ctx.stdByUuid.has(creatures[5].uuid!));
    assert(!ctx.stdByUuid.has(creatures[6].uuid!));
  },
);

Deno.test(
  "buildCohortStdContext: zero-variance population yields zero fallback std",
  () => {
    const creatures = [
      makeCreature("h-1", 0.5, "LOGISTIC"),
      makeCreature("h-2", 0.5, "TANH"),
      makeCreature("h-3", 0.5, "RELU"),
    ];
    const genus = new Genus();
    for (const c of creatures) genus.addCreature(c);

    const ctx = buildCohortStdContext(genus, 4);
    assertEquals(ctx.fallbackStd, 0);
    // No species qualifies, so no entries.
    assertEquals(ctx.stdByUuid.size, 0);
  },
);
