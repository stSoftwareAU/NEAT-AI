import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  compactCreature,
  compactCreatureVariants,
} from "@compact/CompactCreature.ts";
import { selectCompactVariant } from "@compact/CompactVariants.ts";
import { initWasmForTests } from "../_initWasm.ts";

// Issue #3038: the aggressive compaction variant speculatively prunes
// low-impact structure (small-magnitude synapse weights) — including synapses
// feeding aggregate consumers (MAXIMUM/MINIMUM/HYPOT) that the exact/safe pass
// must leave untouched. It is judged purely structurally (no training data), is
// built on top of the safe floor, and is returned as a score-gated candidate.

// Primitive pruning contracts execute in core's compact_aggressive_prune.rs:
// aggressive_maximum, aggressive_frozen and aggressive_last_input captures.
// This suite retains the public variant selection and safe-floor contracts.
const TINY = 1e-6; // below the canonical default threshold (1e-3)

/**
 * A creature whose safe pass removes an unrelated orphan (so a safe variant
 * exists) while retaining a low-impact synapse feeding a MAXIMUM aggregate that
 * only the aggressive pass can prune.
 */
function aggressivelyPrunableCreature(): Creature {
  const json: CreatureExport = {
    input: 3,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "orphan", bias: 0, squash: "TANH" },
      { type: "output", uuid: "output-0", bias: 0, squash: "MAXIMUM" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 2.0 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0 }, // core #823 preserves the MAXIMUM zero term
      { fromUUID: "input-2", toUUID: "output-0", weight: TINY }, // aggressive prunes
    ],
  } as unknown as CreatureExport;
  return Creature.fromJSON(json, false);
}

Deno.test(
  "compactCreatureVariants: aggressive prunes a synapse the safe variant keeps",
  async () => {
    await initWasmForTests();

    const variants = compactCreatureVariants(
      aggressivelyPrunableCreature(),
      false,
    );

    assert(variants.safe !== undefined, "safe candidate should exist");
    assert(variants.aggressive !== undefined, "aggressive candidate exists");

    const safeSynapses = variants.safe!.exportJSON().synapses.length;
    const aggressiveSynapses =
      variants.aggressive!.exportJSON().synapses.length;

    assert(
      aggressiveSynapses < safeSynapses,
      `aggressive (${aggressiveSynapses}) should drop the low-impact synapse the safe variant keeps (${safeSynapses})`,
    );

    // Core #823: max(-2, 0, -TINY) is zero. Removing the zero term
    // would change the output to -TINY, so the safe variant must keep it.
    assertEquals(
      variants.safe!.activate(new Float32Array([-1, 1, -1]))[0],
      0,
      "safe compaction preserves the MAXIMUM zero contribution",
    );
    assert(
      variants.safe!.exportJSON().synapses.some((s) => s.weight === 0),
      "the aggregate's zero term remains in the safe floor",
    );

    // Distinct structure → distinct UUID so selection can score it.
    assert(
      CreatureUtil.makeUUID(variants.safe!) !==
        CreatureUtil.makeUUID(variants.aggressive!),
      "a real prune yields a distinct aggressive candidate",
    );
  },
);

Deno.test(
  "compactCreatureVariants: the safe variant is unchanged by the aggressive pass",
  async () => {
    await initWasmForTests();

    const safeOnly = compactCreature(aggressivelyPrunableCreature(), false);
    const variants = compactCreatureVariants(
      aggressivelyPrunableCreature(),
      false,
    );

    assert(safeOnly !== undefined, "safe-only compaction should occur");
    assertEquals(
      CreatureUtil.makeUUID(variants.safe!),
      CreatureUtil.makeUUID(safeOnly!),
      "the safe floor is identical with or without the aggressive pass",
    );
  },
);

Deno.test(
  "compactCreatureVariants: a harmful aggressive prune is rejected by selection",
  async () => {
    await initWasmForTests();

    const variants = compactCreatureVariants(
      aggressivelyPrunableCreature(),
      false,
    );

    // Construct the prune to hurt the score: the safe floor scores higher.
    variants.safe!.score = 10;
    variants.aggressive!.score = 5;

    assertEquals(
      selectCompactVariant(variants),
      variants.safe,
      "score-gated selection falls back to the safe floor",
    );
  },
);

Deno.test(
  "compactCreatureVariants: aggressive equals safe when nothing is low-impact",
  async () => {
    await initWasmForTests();

    // A creature that compacts safely but has no low-impact (tiny) weights.
    const json: CreatureExport = {
      input: 2,
      output: 1,
      neurons: [
        { type: "hidden", uuid: "orphan", bias: 0, squash: "TANH" },
        { type: "output", uuid: "output-0", bias: 0, squash: "MAXIMUM" },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "output-0", weight: 2.0 },
        { fromUUID: "input-1", toUUID: "output-0", weight: 1.0 }, // no speculative low-impact edge
      ],
    } as unknown as CreatureExport;

    const variants = compactCreatureVariants(
      Creature.fromJSON(json, false),
      false,
    );

    assert(variants.safe !== undefined, "safe candidate should exist");
    assertEquals(
      CreatureUtil.makeUUID(variants.safe!),
      CreatureUtil.makeUUID(variants.aggressive!),
      "with no low-impact structure the variants dedupe to one",
    );
  },
);
