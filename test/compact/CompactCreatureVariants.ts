import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  compactCreature,
  compactCreatureVariants,
} from "@compact/CompactCreature.ts";
import { initWasmForTests } from "../_initWasm.ts";

// Issue #3037: compaction surfaces two candidates — a `safe` variant (all exact
// folds, score guaranteed ≥ original) and an `aggressive` variant (safe folds
// plus extra structural pruning). In this plumbing issue the aggressive pass is
// a no-op placeholder equal to the safe variant, so the two must dedupe via the
// existing UUID dedup rather than being scored twice.

const FIXTURE = "test/data/constant-fold-full-removal.json";

function loadFixture(path: string): CreatureExport {
  return JSON.parse(Deno.readTextFileSync(path)) as CreatureExport;
}

/** Build a tiny IDENTITY input→output creature with a given output bias. */
function tinyCreature(bias: number, score?: number): Creature {
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", bias, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    ],
  } as unknown as CreatureExport;
  const creature = Creature.fromJSON(json, false);
  if (score !== undefined) creature.score = score;
  return creature;
}

Deno.test(
  "compactCreatureVariants returns both a safe and an aggressive candidate",
  async () => {
    await initWasmForTests();

    const creature = Creature.fromJSON(loadFixture(FIXTURE), false);
    const variants = compactCreatureVariants(creature, false);

    assert(variants.safe !== undefined, "safe candidate should exist");
    assert(
      variants.aggressive !== undefined,
      "aggressive candidate should exist",
    );
  },
);

Deno.test(
  "compactCreature returns the safe variant for back-compat",
  async () => {
    await initWasmForTests();

    const safeOnly = compactCreature(
      Creature.fromJSON(loadFixture(FIXTURE), false),
      false,
    );
    const variants = compactCreatureVariants(
      Creature.fromJSON(loadFixture(FIXTURE), false),
      false,
    );

    assert(safeOnly !== undefined, "compactCreature should still compact");
    assertEquals(
      CreatureUtil.makeUUID(safeOnly!),
      CreatureUtil.makeUUID(variants.safe!),
      "compactCreature must return the safe variant",
    );
  },
);

Deno.test(
  "no-op aggressive pass dedupes to a single scored candidate via UUID",
  async () => {
    await initWasmForTests();

    const variants = compactCreatureVariants(
      Creature.fromJSON(loadFixture(FIXTURE), false),
      false,
    );

    // Identical variants share a UUID.
    assertEquals(
      CreatureUtil.makeUUID(variants.safe!),
      CreatureUtil.makeUUID(variants.aggressive!),
      "no-op aggressive variant must equal the safe variant",
    );

    // Mirror the call-site selection: offering both candidates to a
    // UUID-deduping set must collect exactly one unique candidate.
    const UUIDs = new Set<string>();
    for (const candidate of [variants.safe, variants.aggressive]) {
      if (candidate) UUIDs.add(CreatureUtil.makeUUID(candidate));
    }
    assertEquals(UUIDs.size, 1, "identical variants must dedupe to one");
  },
);

Deno.test(
  "compactCreatureVariants returns empty when nothing compacts",
  async () => {
    await initWasmForTests();

    // A bare input→output creature has nothing to fold.
    const variants = compactCreatureVariants(tinyCreature(0.1), false);

    assertEquals(variants.safe, undefined, "no safe candidate when no-op");
    assertEquals(
      variants.aggressive,
      undefined,
      "no aggressive candidate when no-op",
    );
  },
);
