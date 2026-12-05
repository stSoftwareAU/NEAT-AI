import { assert } from "@std/assert";
import { Creature } from "@creature";
import { compactCreature } from "@compact/CompactCreature.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";

/**
 * Tests for parallel bridge neuron merging extended to COMPLEMENT squash
 * functions (issue #1948).
 *
 * Mathematical basis:
 *
 * IDENTITY: f(x) = x is linear, so f(a + b) = f(a) + f(b).
 * Parallel bridge neurons can be merged directly.
 *
 * COMPLEMENT: f(x) = 1 - x is affine. It can be algebraically converted
 * to IDENTITY by negating inbound weights and adjusting bias:
 *   1 - (w*x + b) = (-w)*x + (1 - b) = IDENTITY with w' = -w, b' = 1 - b.
 * After conversion, standard IDENTITY merging applies.
 *
 * Non-linear squashes (LOGISTIC, TANH, ReLU, ABSOLUTE, etc.) do NOT
 * satisfy f(a + b) = f(a) + f(b), so parallel merging is NOT safe.
 *
 * Aggregation squashes (MAXIMUM, MINIMUM, IF) are also excluded because
 * they process inputs non-additively.
 */

Deno.test("parallel bridge merge: COMPLEMENT merge preserves structure via compactCreature", () => {
  // End-to-end test: verify that compaction with COMPLEMENT bridge neurons
  // produces correct structural result.
  //
  // Setup: Two COMPLEMENT bridge neurons → IDENTITY output
  // h0: COMPLEMENT(0.4*x0 + 0.1) → w_out=1.0 → 1*(1 - 0.4*x0 - 0.1) = 0.9 - 0.4*x0
  // h1: COMPLEMENT(0.6*x1 + 0.2) → w_out=1.0 → 1*(1 - 0.6*x1 - 0.2) = 0.8 - 0.6*x1
  // Total to output: 1.7 - 0.4*x0 - 0.6*x1
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h0", squash: "COMPLEMENT", bias: 0.1 },
      { type: "hidden", uuid: "h1", squash: "COMPLEMENT", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h0", weight: 0.4 },
      { fromUUID: "h0", toUUID: "output-0", weight: 1.0 },
      { fromUUID: "input-1", toUUID: "h1", weight: 0.6 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
    ],
  };

  const original = Creature.fromJSON(json);
  const compacted = compactCreature(original, false);
  assert(compacted, "Expected compaction to occur");
  compacted.validate();

  const exported = compacted.exportJSON();

  // The COMPLEMENT bypass or parallel merge should have reduced the network.
  // Verify the structure is valid and has fewer hidden neurons.
  const hiddenNeurons = exported.neurons.filter((n) => n.type === "hidden");
  assert(
    hiddenNeurons.length < 2,
    `Expected fewer than 2 hidden neurons after compaction, got ${hiddenNeurons.length}`,
  );
});
